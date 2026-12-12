import { enrichmentNeeds, RETAILER_PROVIDER } from "../../core";
import type { Enrichment, EnrichmentNeeds, RetailerCode, TbrBook } from "../../core";
import { bookBatches, lookupArgs, priceArgs, queryKey, searchable, type OpName } from "../ops/catalog";
import { decodeLookupOutcome, decodePriceOutcome } from "../ops/decode";
import { throwIfFatal } from "../ops/types";
import type { RunContext } from "./context";
import { forwardWarnings, handleAuthExpired, markKindleGaveUp, settleAll, WARNING_TEXT } from "./libraries";

type Need = keyof EnrichmentNeeds;
interface Entry { book: TbrBook; needs: EnrichmentNeeds; satisfied: Set<Need> }
/** What an outcome does to the books under its key. `imageUrl` is the outcome's cover, used only by books without one. */
type Result =
  | { kind: "write"; patch: Omit<Enrichment, "enrichedAt" | "imageUrl">; imageUrl: string | null }
  | { kind: "satisfied" } | { kind: "unsatisfied" };

interface Lookup {
  need: Need; op: OpName; retailer: RetailerCode;
  /** null: anonymous, runs whatever `ready` holds. */
  requires: RetailerCode | null;
  args(books: readonly TbrBook[]): Record<string, unknown>;
  /** null: malformed (counted in one warning). */
  decode(data: unknown): { ref: string; result: Result } | null;
  /** A failed (non-fatal, non-aborted) batch: which retailer it marks `partial`, and the warning that says why. */
  failure: { retailer: RetailerCode; code: string; message: string };
}

function idLookup(need: "ebookAsin" | "audiobookIsbn", op: OpName, retailer: RetailerCode): Lookup {
  return {
    need, op, retailer, requires: retailer, args: lookupArgs,
    failure: { retailer, code: "match_failed", message: WARNING_TEXT.match_failed(retailer) },
    decode(data) {
      const o = decodeLookupOutcome(data);
      if (!o) return null;
      if (o.kind === "skip") return { ref: o.ref, result: { kind: "unsatisfied" } };
      if (o.kind === "unknown") return { ref: o.ref, result: { kind: "satisfied" } };
      const value = o[need];
      // "found" without the identifier this lookup is for reads as malformed; the book is retried next time.
      if (value === null) return null;
      return { ref: o.ref, result: { kind: "write", patch: { [need]: value }, imageUrl: o.imageUrl } };
    },
  };
}

const LOOKUPS: readonly Lookup[] = [
  idLookup("ebookAsin", "kindle.findAsins", "kindle"),
  idLookup("audiobookIsbn", "librofm.findIsbns", "librofm"),
  {
    // Libro.fm reports no list price; Chirp's anonymous search supplies one (core inventory §3.5 step 4).
    need: "audiobookListPrice", op: "chirp.search", retailer: "chirp", requires: null,
    args: (books) => priceArgs("chirp", books),
    // The search serves Libro.fm's list prices, so a failure is about reaching Chirp, and it's Libro.fm that's short.
    failure: { retailer: "librofm", code: "list_price_failed", message: WARNING_TEXT.list_price_failed() },
    decode(data) {
      const o = decodePriceOutcome(data);
      if (!o || o.retailer !== "chirp") return null;
      if (o.kind === "skip") return { ref: o.ref, result: { kind: "unsatisfied" } };
      if (o.kind === "unknown") return { ref: o.ref, result: { kind: "satisfied" } };
      const amount = o.listMinor ?? o.currentMinor;
      if (amount === null) return null;
      return { ref: o.ref, result: { kind: "write", patch: { audiobookListPrice: { amount, currency: o.currency ?? "USD" } }, imageUrl: null } };
    },
  },
];

const keyOf = (b: TbrBook) => ({ title: b.title, authors: b.authors, format: b.format });

/**
 * Spec §9 step 4: one-time lookups for TBR books that still need them. `ready`: retailers whose ops may run now
 * (readiness ready or anonymous, not skipped, not failed this run). A book's `enrichedAt` is set only when every
 * lookup it needs was satisfied; otherwise it is retried next time. A failed lookup for a ready retailer marks it
 * `partial` with a warning, so books left unmatched never pass silently.
 */
export async function runEnrichment(ctx: RunContext, ready: readonly RetailerCode[]): Promise<void> {
  const entries: Entry[] = ctx.db.tbr.needingEnrichment().map((book) => ({
    book, needs: enrichmentNeeds(book, ctx.settings.trackedRetailers), satisfied: new Set<Need>(),
  }));
  for (const r of ready) ctx.progress.retailer(r, { phase: "match", done: 0, total: null });

  const runs: Promise<void>[] = [];
  for (const lookup of LOOKUPS) {
    if (lookup.requires !== null && !ready.includes(lookup.requires)) continue;
    const byRef = new Map<string, Entry[]>();
    for (const e of entries) {
      if (!e.needs[lookup.need] || !searchable(e.book)) continue;
      const ref = queryKey(e.book);
      byRef.set(ref, [...(byRef.get(ref) ?? []), e]);
    }
    if (byRef.size === 0) continue;
    runs.push(runLookup(ctx, lookup, byRef, ready));
  }
  await settleAll(runs);

  const now = ctx.now();
  ctx.db.tx(() => {
    for (const e of entries) {
      // A book that can't be searched (no title) has nothing to look up: it completes with no ids.
      const complete = !searchable(e.book) || (Object.keys(e.needs) as Need[]).every((n) => !e.needs[n] || e.satisfied.has(n));
      if (complete) ctx.db.tbr.setEnrichment(keyOf(e.book), { enrichedAt: now });
    }
  });
}

async function runLookup(ctx: RunContext, lookup: Lookup, byRef: Map<string, Entry[]>, ready: readonly RetailerCode[]): Promise<void> {
  const r = lookup.retailer;
  const inReady = ready.includes(r);
  const refs = [...byRef.keys()];
  const total = [...byRef.values()].reduce((n, es) => n + es.length, 0);
  const answered = new Set<string>();
  let done = 0;
  let malformed = 0;
  let gaveUp = false;
  const report = () => {
    if (inReady) ctx.progress.retailer(r, { phase: "match", done, total });
  };
  report();

  const argsFor = (batch: readonly string[]) => lookup.args(batch.map((ref) => (byRef.get(ref) as Entry[])[0].book));
  const batches = bookBatches(lookup.op, refs, argsFor, ctx.settings.region);

  const runBatch = async (batch: string[]) => {
    const sent = new Set(batch);
    const outcome = await ctx.runOp({
      op: lookup.op, retailer: r, signal: ctx.signal, args: argsFor(batch),
    }, {
      item(data) {
        const decoded = lookup.decode(data);
        const es = decoded && sent.has(decoded.ref) ? byRef.get(decoded.ref) : undefined;
        if (!decoded || !es) {
          malformed += 1;
          return;
        }
        if (!answered.has(decoded.ref)) {
          answered.add(decoded.ref);
          done += es.length;
          report();
        }
        const result = decoded.result;
        if (result.kind === "unsatisfied") return;
        for (const e of es) {
          if (result.kind === "write") {
            const imageUrl = e.book.imageUrl === null ? result.imageUrl : null;
            ctx.db.tbr.setEnrichment(keyOf(e.book), { ...result.patch, ...(imageUrl ? { imageUrl } : {}), enrichedAt: null });
            if (imageUrl) e.book = { ...e.book, imageUrl };
          }
          e.satisfied.add(lookup.need);
        }
      },
    });
    throwIfFatal(outcome);
    forwardWarnings(ctx, outcome, r);
    if (outcome.ok || outcome.code === "aborted") return;
    if (outcome.code === "auth_expired" && inReady && handleAuthExpired(ctx, RETAILER_PROVIDER[r], [r])) return;
    if (r === "kindle" && outcome.code === "throttled" && !outcome.retryable) {
      gaveUp = true;
      if (inReady) ctx.ledger.partial(r);
      return;
    }
    const f = lookup.failure;
    // An id lookup for a retailer that isn't ready never ran; the list price search runs for Libro.fm regardless.
    if (f.retailer === r && !inReady) return;
    if (ready.includes(f.retailer)) ctx.ledger.partial(f.retailer);
    ctx.ledger.warn(f.code, f.message, f.retailer);
  };
  try {
    await settleAll(batches.map(runBatch));
  } finally {
    if (malformed > 0) ctx.ledger.warn("malformed_item", WARNING_TEXT.malformed_item(r), r);
  }
  if (gaveUp) {
    // Spec §5.6: the scheduler gave up on Kindle's pacing. The note shows it now; prices sends the run's one warning,
    // counting these unmatched books with any it can't price, so the warning never carries the smaller count.
    ctx.progress.retailer(r, { note: WARNING_TEXT.kindle_throttled(total - done) });
    markKindleGaveUp(ctx);
  }
}
