import {
  convert, exactKey, MAX_OPS_PER_RETAILER, observationKey, RETAILER_FORMAT, RETAILER_PROVIDER,
} from "../../core";
import type {
  FxRateSet, Minor, ObservationKey, PriceCandidate, ProviderCode, RetailerBookKey, RetailerCode, TbrBook,
} from "../../core";
import { bookBatches, PRICE_OP, priceArgs, priceKey, searchable } from "../ops/catalog";
import { decodePriceOutcome, fallbackCurrency, type OutcomeReason, type PriceOutcome } from "../ops/decode";
import { throwIfFatal, type OpWarning } from "../ops/types";
import type { RunContext } from "./context";
import {
  handleAuthExpired, kindleGaveUp, settleAll, warnAuthExpired, WARNING_TEXT, type SkipCause,
} from "./libraries";

/** 32-bit FNV-1a over the UTF-8 bytes of `s`. */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(s)) {
    h ^= byte;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A price batch's resume key: `${retailer}:${fnv1a(refs.join("\n")).toString(16)}`. */
export function batchKey(retailer: RetailerCode, refs: readonly string[]): string {
  return `${retailer}:${fnv1a(refs.join("\n")).toString(16)}`;
}

/**
 * Batches of one retailer in flight from this step. The scheduler (Lane D) is the authority on concurrency
 * (MAX_OPS_PER_RETAILER per retailer, one Kobo op provider-wide); this only keeps the pipeline from queuing more than
 * it would run, so a stop flag (auth_expired, Kindle give-up) takes effect before the next batch starts.
 */
const lanesFor = (r: RetailerCode) => (r === "kobo_ebook" || r === "kobo_audiobook" ? 1 : MAX_OPS_PER_RETAILER);

/** PriceCandidate has no null list price: core encodes "none reported" as 0, and postProcess fills it from the group. */
const NO_LIST_PRICE: Minor = 0;

interface Batch { key: string; refs: string[] }
interface Shared {
  rates: FxRateSet | null;
  /** Where each key's candidate sits in `state.candidates`, so a replay replaces it (last wins). */
  candidateAt: Map<ObservationKey, number>;
  /** Keys in `state.unknowns`, so a replay doesn't add one twice. */
  unknownKeys: Set<ObservationKey>;
  /** Set when an op fails fatally: no batch of any retailer starts after it. */
  halted: boolean;
  /** Providers whose sign-in expired in this step: no batch of their retailers starts after it. */
  expired: Set<ProviderCode>;
}

/**
 * Spec §9 step 5: prices every TBR book at each retailer, in batches of at most BOOKS_PER_OP refs (KINDLE_PRICE_BATCH at
 * Kindle; bookBatches). Candidates and unknowns go to the run state; nothing is written here (decision 4). Batches resume from saved cursors, and finished ones are
 * skipped. All retailers run at once; the scheduler limits them.
 *
 * `onPriced(r)` runs as soon as retailer `r` is done (not on abort), while other retailers may still be pricing.
 *
 * The ledger's `priced`, `unknown` and `skipped` are set, not added to: they are tallied from the run state over the
 * books eligible this run, so a resumed run (which restores the ledger and re-runs this step) never counts twice.
 */
export async function runPrices(ctx: RunContext, retailers: readonly RetailerCode[], onPriced?: (r: RetailerCode) => void): Promise<void> {
  const now = ctx.now();
  const books = ctx.db.tbr.list({ includeInternal: true });
  const activeUnknowns = ctx.db.unknowns.activeKeys(now);
  const mutedCache = new Map<string, boolean>();
  const muted = (b: TbrBook) => {
    const k = exactKey(b);
    let m = mutedCache.get(k);
    if (m === undefined) {
      m = ctx.db.prefs.isMuted({ title: b.title, authors: b.authors });
      mutedCache.set(k, m);
    }
    return m;
  };
  const shared: Shared = {
    rates: ctx.db.fx.latest(), candidateAt: new Map(), unknownKeys: new Set(), halted: false, expired: new Set(),
  };
  ctx.state.candidates.forEach((c, i) => shared.candidateAt.set(observationKey(c), i));
  for (const u of ctx.state.unknowns) shared.unknownKeys.add(observationKey(u));

  await settleAll(retailers.map((r) => {
    const fmt = RETAILER_FORMAT[r];
    const eligible = books.filter((b) => (b.format === "any" || b.format === fmt) && (!b.isInternal || r === "kindle")
      && !muted(b) && !activeUnknowns.has(observationKey(keyAt(b, r))));
    // A retailer's pricing is over (UI ruling I8: its deals go out now, not at the end of the check).
    return priceRetailer(ctx, r, eligible, shared).then(() => {
      if (!ctx.signal.aborted) onPriced?.(r);
    });
  }));
}

const keyAt = (b: TbrBook, r: RetailerCode): RetailerBookKey =>
  ({ title: b.title, authors: b.authors, retailer: r, format: RETAILER_FORMAT[r] });

async function priceRetailer(ctx: RunContext, r: RetailerCode, eligible: readonly TbrBook[], shared: Shared): Promise<void> {
  const provider = RETAILER_PROVIDER[r];
  const summary = ctx.ledger.retailer(r);
  const eligibleKeys = new Set(eligible.map((b) => observationKey(keyAt(b, r))));
  const pricedKeys = new Set(ctx.state.candidates.filter((c) => c.retailer === r).map((c) => observationKey(c)));
  const unknownKeys = new Set(ctx.state.unknowns.filter((u) => u.retailer === r).map((u) => observationKey(u)));
  /** The ledger counts, from the run state: anything eligible that is neither priced nor unknown was skipped. */
  const tally = () => {
    summary.priced = pricedKeys.size;
    summary.unknown = unknownKeys.size;
    let skipped = 0;
    for (const k of eligibleKeys) if (!pricedKeys.has(k) && !unknownKeys.has(k)) skipped += 1;
    summary.skipped = skipped;
  };
  const addUnknown = (k: RetailerBookKey) => {
    const ok = observationKey(k);
    unknownKeys.add(ok);
    if (shared.unknownKeys.has(ok)) return;
    shared.unknownKeys.add(ok);
    ctx.state.unknowns.push(k);
  };

  const byRef = new Map<string, TbrBook[]>();
  /** Books not matched yet (no ASIN / ISBN, not enriched): their lookup failed or was skipped this run. */
  let unmatched = 0;
  for (const b of eligible) {
    const ref = priceKey(r, b);
    if (ref === null) {
      // Enriched without an id, or nothing to search by: the retailer doesn't have it. Not enriched yet: try again
      // next check.
      if (b.enrichedAt !== null || !searchable(b)) addUnknown(keyAt(b, r));
      else unmatched += 1;
      continue;
    }
    byRef.set(ref, [...(byRef.get(ref) ?? []), b]);
  }
  const refs = [...byRef.keys()].sort();
  const argsFor = (rs: readonly string[]) => priceArgs(r, rs.map((ref) => (byRef.get(ref) as TbrBook[])[0]));
  const batches: Batch[] = bookBatches(PRICE_OP[r], refs, argsFor, ctx.settings.region)
    .map((slice) => ({ key: batchKey(r, slice), refs: slice }));
  const booksIn = (rs: Iterable<string>) => {
    let n = 0;
    for (const ref of rs) n += byRef.get(ref)?.length ?? 0;
    return n;
  };

  // A ref already has an outcome when its batch finished, or (a batch resumed mid-way) one of its books has a result.
  const answered = new Set<string>();
  const pending: Batch[] = [];
  for (const b of batches) {
    if (ctx.state.batchesDone.includes(b.key)) {
      for (const ref of b.refs) answered.add(ref);
      continue;
    }
    pending.push(b);
    for (const ref of b.refs) {
      const has = (byRef.get(ref) ?? []).some((book) => {
        const k = observationKey(keyAt(book, r));
        return pricedKeys.has(k) || unknownKeys.has(k);
      });
      if (has) answered.add(ref);
    }
  }
  const total = booksIn(refs);
  const report = () => ctx.progress.retailer(r, { phase: "prices", done: booksIn(answered), total });
  tally();
  report();

  let succeeded = batches.length - pending.length;
  let started = 0;
  let stopped = false;
  let gaveUp = false;
  let failure: string | null = null;
  let malformed = 0;
  /** Refs answered only by `skip`, with the reason. A later priced or unknown outcome for the ref removes it. */
  const skips = new Map<string, OutcomeReason | null>();
  /** The op's own warning lines; shown only if this step says nothing more specific about the retailer. */
  const opWarnings: OpWarning[] = [];
  /** Whether this step warned about the retailer itself (then the op's own lines would only repeat it). */
  let warned = false;
  const warn = (code: string, message: string) => {
    warned = true;
    ctx.ledger.warn(code, message, r);
  };
  /** Some of this retailer's books were priced, by this run or before a resume. */
  const pricedAny = () => succeeded > 0 || pricedKeys.size > 0;

  const runBatch = async (batch: Batch) => {
    const sent = new Set(batch.refs);
    const outcome = await ctx.runOp({
      op: PRICE_OP[r], retailer: r, args: argsFor(batch.refs),
      cursor: ctx.state.cursors[batch.key] ?? null, signal: ctx.signal,
    }, {
      item(data) {
        const o = decodePriceOutcome(data);
        // The decoder checks an item on its own; the retailer and the key must also fit this batch.
        const bs = o && o.retailer === r && sent.has(o.ref) ? byRef.get(o.ref) : undefined;
        if (!o || !bs) {
          malformed += 1;
          return;
        }
        if (!answered.has(o.ref)) {
          answered.add(o.ref);
          report();
        }
        if (o.kind === "skip") {
          if (!bs.some((b) => pricedKeys.has(observationKey(keyAt(b, r))))) skips.set(o.ref, o.reason);
        } else {
          skips.delete(o.ref);
        }
        for (const b of bs) {
          const key = keyAt(b, r);
          if (o.kind === "unknown") addUnknown(key);
          else if (o.kind === "priced") {
            putCandidate(ctx, shared, candidate(ctx, r, b, o, shared.rates));
            pricedKeys.add(observationKey(key));
          }
        }
      },
      checkpoint(c) {
        if (ctx.state.cursors[batch.key] === c) return; // a resume can repeat the checkpoint it started from
        ctx.state.cursors[batch.key] = c;
        ctx.persist();
      },
    });
    try {
      throwIfFatal(outcome);
    } catch (e) {
      shared.halted = true;
      throw e;
    }
    for (const w of outcome.warnings) {
      // Chirp dropped a rejected sign-in and went on anonymously (Plan 2): mark it expired, so later batches go
      // anonymous from the start, and ask once for a reconnect instead of repeating the op's line.
      if (r === "chirp" && w.code === "auth_expired") handleAuthExpired(ctx, "chirp", ["chirp"]);
      else opWarnings.push(w);
    }
    if (outcome.ok) {
      ctx.state.batchesDone.push(batch.key);
      delete ctx.state.cursors[batch.key];
      ctx.persist();
      succeeded += 1;
      tally();
      return;
    }
    if (outcome.code === "aborted") return;
    failure ??= outcome.code;
    if (outcome.code === "auth_expired" && provider !== "chirp") {
      // No batch of this provider starts after an expired sign-in. Books already priced still count (partial).
      stopped = true;
      shared.expired.add(provider);
      warned = true;
      if (pricedAny()) {
        ctx.ledger.partial(r);
        warnAuthExpired(ctx, provider, r);
      } else {
        handleAuthExpired(ctx, provider, [r]);
      }
    } else if (r === "kindle" && outcome.code === "throttled" && !outcome.retryable) {
      // The scheduler gave up on Kindle's pacing: further batches would be throttled too.
      stopped = true;
      gaveUp = true;
      ctx.ledger.partial(r);
    } else {
      // Chirp's expired sign-in (ruling): marked expired, and pricing goes on anonymously.
      if (outcome.code === "auth_expired") handleAuthExpired(ctx, provider, [r]);
      ctx.ledger.partial(r);
      warn("price_failed", WARNING_TEXT.price_failed(r));
    }
    tally();
  };

  const lane = async () => {
    while (started < pending.length && !stopped && !shared.halted && !shared.expired.has(provider) && !ctx.signal.aborted) {
      await runBatch(pending[started++]);
    }
  };
  try {
    await settleAll(Array.from({ length: Math.min(lanesFor(r), pending.length) }, lane));
  } finally {
    if (malformed > 0) ctx.ledger.warn("malformed_item", WARNING_TEXT.malformed_item(r), r);
  }
  if (ctx.signal.aborted) return;
  tally();

  // A sibling retailer of the same provider hit auth_expired: this one's remaining batches never started.
  if (shared.expired.has(provider) && started < pending.length && summary.status !== "failed") {
    warned = true;
    if (pricedAny()) {
      ctx.ledger.partial(r);
      warnAuthExpired(ctx, provider, r);
    } else {
      handleAuthExpired(ctx, provider, [r]);
    }
  }
  // `no_offer` is a definite answer (matched, nothing on sale), like an unknown, and stays quiet.
  const skipped = [...skips].filter(([, reason]) => reason !== "no_offer");
  // Kindle's pacing gave up here or while matching: one warning that counts every Kindle book not checked.
  const kindleBusy = r === "kindle" && (gaveUp || kindleGaveUp(ctx));
  const notChecked = total - booksIn(answered) + booksIn(skipped.map(([ref]) => ref)) + unmatched;
  const kindleMessage = WARNING_TEXT.kindle_throttled(notChecked);
  if (kindleBusy) {
    ctx.ledger.partial(r);
    ctx.progress.retailer(r, { note: kindleMessage });
    warn("kindle_throttled", kindleMessage);
  }
  if (unmatched > 0) {
    ctx.ledger.partial(r);
    if (!kindleBusy) warn("match_failed", WARNING_TEXT.match_failed(r));
  }
  // Books the retailer skipped (busy, unreachable, refused): partial, with the most common reason. A failed batch
  // already said some prices couldn't be checked, so the skips add no second warning saying the same.
  if (skipped.length > 0) {
    ctx.ledger.partial(r);
    if (!kindleBusy && failure === null) {
      const all = booksIn(skipped.map(([ref]) => ref)) === eligible.length;
      warn("price_skipped", WARNING_TEXT.price_skipped(r, dominantCause(skipped, (ref) => booksIn([ref])), all));
    }
  }
  // Spec §9 step 5, failed only if nothing could be priced: no book priced, and every batch failed or no book reached
  // a batch because none was matched.
  const nothingPriced = pricedKeys.size === 0 && (batches.length > 0 ? succeeded === 0 : unmatched > 0);
  if (nothingPriced && summary.status !== "failed") {
    const message = kindleBusy ? kindleMessage
      : batches.length > 0 ? WARNING_TEXT.price_failed(r) : WARNING_TEXT.match_failed(r);
    ctx.ledger.fail(r, { code: failure ?? "match_failed", message });
    ctx.progress.retailer(r, { phase: "failed" });
  }
  if (!warned) for (const w of opWarnings) ctx.ledger.warn(w.code, WARNING_TEXT.op_warning(r), r);
}

/** The reason behind most skipped books; ties go to the first in throttled, unavailable, rejected, other. */
function dominantCause(skipped: readonly [string, OutcomeReason | null][], books: (ref: string) => number): SkipCause {
  const causes: SkipCause[] = ["throttled", "unavailable", "rejected", "other"];
  const counts = new Map<SkipCause, number>();
  for (const [ref, reason] of skipped) {
    const cause = causes.find((c) => c === reason) ?? "other";
    counts.set(cause, (counts.get(cause) ?? 0) + books(ref));
  }
  return causes.reduce((best, c) => ((counts.get(c) ?? 0) > (counts.get(best) ?? 0) ? c : best));
}

function putCandidate(ctx: RunContext, shared: Shared, cand: PriceCandidate): void {
  const k = observationKey(cand);
  const at = shared.candidateAt.get(k);
  if (at === undefined) shared.candidateAt.set(k, ctx.state.candidates.push(cand) - 1);
  else ctx.state.candidates[at] = cand;
}

function candidate(ctx: RunContext, r: RetailerCode, b: TbrBook, o: PriceOutcome, rates: FxRateSet | null): PriceCandidate {
  const currency = o.currency ?? fallbackCurrency(r, ctx.settings.region);
  return {
    ...keyAt(b, r), currency, listPrice: listPrice(r, b, o, currency, rates) ?? NO_LIST_PRICE,
    currentPrice: o.currentMinor ?? 0, altPrice: o.altMinor, audiblePlus: o.audiblePlus, productUrl: o.productUrl,
    imageUrl: o.imageUrl, isInternal: b.isInternal, customDeal: o.customDeal,
  };
}

/**
 * The reported list price, or null for none. Libro.fm reports none, so the Chirp list price found at enrichment
 * stands in, converted to the outcome's currency. When it can't be converted, there is no list price: never a
 * made-up 0 amount.
 */
function listPrice(r: RetailerCode, b: TbrBook, o: PriceOutcome, currency: PriceCandidate["currency"], rates: FxRateSet | null): Minor | null {
  if (o.listMinor !== null) return o.listMinor;
  const fallback = r === "librofm" ? b.audiobookListPrice : null;
  if (!fallback) return null;
  if (fallback.currency === currency) return fallback.amount;
  return rates ? convert(fallback, currency, rates)?.amount ?? null : null;
}
