import { exactKey, observationKey, planObservationWrites, postProcess } from "../../core";
import type {
  ActivePrice, BookKey, DealCard, ObservationKey, PriceCandidate, RetailerBookKey, RetailerCode, Run, RunSummary,
} from "../../core";
import type { RunContext } from "./context";

function requireRunId(ctx: RunContext): number {
  if (ctx.runId === null) throw new Error("a check step ran without a run id");
  return ctx.runId;
}

/** Last wins, in first-seen order. */
function dedupe<T extends RetailerBookKey>(rows: readonly T[]): T[] {
  const byKey = new Map<ObservationKey, T>();
  for (const r of rows) byKey.set(observationKey(r), r);
  return [...byKey.values()];
}

/**
 * Spec §9 steps 6–7: post-processes every candidate of the run and writes observations, covers and unknowns in one
 * transaction (decision 4). Returns the run's qualifying deal cards (views.offersForRun) and counts them per retailer.
 */
export function writeResults(ctx: RunContext): { observations: number; deals: DealCard[] } {
  const runId = requireRunId(ctx);
  const { db, settings } = ctx;
  const now = ctx.now();
  const candidates: PriceCandidate[] = dedupe(ctx.state.candidates);
  const processed = postProcess(candidates, {
    region: settings.region, trackedRetailers: settings.trackedRetailers, memberships: settings.memberships,
    criteria: settings.criteria, rates: db.fx.latest(), ownedKindle: db.owned.listFor(["kindle"]),
  });

  const observations = db.tx(() => {
    const active = new Map<ObservationKey, ActivePrice>();
    for (const [k, o] of db.prices.active({ includeInternal: true })) {
      active.set(k, {
        observedAt: o.observedAt, currency: o.currency, currentPrice: o.currentPrice, listPrice: o.listPrice,
        productUrl: o.productUrl, customDeal: o.customDeal,
      });
    }
    const written = db.prices.insert(planObservationWrites(active, processed, { runId, now }));

    const covers = new Map<string, { key: BookKey; imageUrl: string }>();
    for (const c of candidates) {
      const k = exactKey(c);
      if (c.imageUrl !== null && !covers.has(k)) covers.set(k, { key: { title: c.title, authors: c.authors }, imageUrl: c.imageUrl });
    }
    if (covers.size > 0) db.tbr.fillCovers([...covers.values()]);

    const unknowns = dedupe(ctx.state.unknowns).map(({ title, authors, retailer, format }) => ({ title, authors, retailer, format }));
    if (unknowns.length > 0) db.unknowns.add(unknowns, now);
    return written;
  });

  const deals = db.views.offersForRun(runId);
  for (const card of deals) {
    for (const offer of [card.best, ...card.others]) ctx.ledger.retailer(offer.observation.retailer).deals += 1;
  }
  return { observations, deals };
}

/**
 * A check succeeds when some pricing retailer answered: it ended `ok` (every book priced, unknown or not on sale), or
 * `partial` with at least one book priced or found not sold there. A `partial` retailer with no definite answer
 * (every book skipped, failed or unmatched) doesn't count, so a run that checked nothing never reads as a success. A retailer with no ledger entry was never
 * priced.
 */
export function decideStatus(summary: RunSummary, pricing: readonly RetailerCode[]): { status: "succeeded" | "failed"; error: string | null } {
  const priced = pricing.some((r) => {
    const s = summary.retailers[r];
    // A partial store counts when it gave any definite answer: a price, or "not sold here" (unknown). A definite
    // answer isn't a failure (Lane C ruling); skips and unmatched books alone are no answer.
    return s?.status === "ok" || (s?.status === "partial" && (s.priced > 0 || s.unknown > 0));
  });
  return priced ? { status: "succeeded", error: null } : { status: "failed", error: "nothing_priced" };
}

/** Spec §9 steps 8–9: housekeeping, then the run's final status and summary. Cancelled wins over everything. */
export function finishRun(ctx: RunContext, o: { pricing: readonly RetailerCode[]; cancelled?: boolean; error?: string | null;
  startedAt: number; tbrCount: number; dealsFound: number }): Run {
  const runId = requireRunId(ctx);
  const now = ctx.now();
  ctx.db.maintenance.housekeeping(now);
  const summary = ctx.ledger.summary({ durationMs: now - o.startedAt, tbrCount: o.tbrCount, dealsFound: o.dealsFound });
  let result: { status: "succeeded" | "failed" | "cancelled"; error: string | null };
  if (o.cancelled) result = { status: "cancelled", error: o.error ?? null };
  else if (o.error) result = { status: "failed", error: o.error };
  else result = decideStatus(summary, o.pricing);
  return ctx.db.runs.finish(runId, { ...result, summary }, now);
}
