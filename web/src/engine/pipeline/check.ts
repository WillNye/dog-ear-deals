import { exactKey, observationKey, planObservationWrites, postProcess, RETAILER_PROVIDER, RETAILERS, toOffer } from "../../core";
import type {
  ActivePrice, DealCard, ObservationKey, Offer, PriceCandidate, RetailerCode, RunStatus, RunSummary,
} from "../../core";
import { DatabaseReplacedError } from "../../db";
import type { Database } from "../../db";
import type { FxResponse } from "../../schema/generated";
import { EngineError, type EventSink } from "../env";
import { refreshFx } from "../fx";
import type { JobHandle } from "../jobs";
import { isFatal, type FatalCode, type RunOp } from "../ops/types";
import type { CheckPhase, RunContext, RunStateV1 } from "./context";
import { finishRun, writeResults } from "./finish";
import { jobDatabase } from "./jobDb";
import { RunLedger } from "./ledger";
import { runLibraries, tokenSaveWarnings, WARNING_TEXT } from "./libraries";
import { pricingRetailers, readiness, skippedRetailers, warnChirpOwnership } from "./preflight";
import { runPrices } from "./prices";
import { guardRelay } from "./relay";
import { createResumeStore } from "./resume";
import { runEnrichment } from "./enrich";
import { planLibraries, planWishlists } from "./windows";
import { runWishlists } from "./wishlists";

export interface CheckEnv {
  db: Database;
  runOp: RunOp;                      // unscheduled op runner
  schedule(r: RunOp): RunOp;         // a new scheduler per job
  now(): number;
  /** The day's rates; `signal` is the job's (cancel). */
  fetchFx(signal?: AbortSignal): Promise<FxResponse>;
  job: JobHandle;
  resumeSaveMs?: number;
  /** `data` events as phases change what screens show. Default: none. */
  events?: EventSink;
  /** The data epoch the job started in (Plan 4 R1/R2). Default: `db.epoch` when runCheck is called. */
  epoch?: number;
  /** Whether the browser says it has a network, read when the relay can't be reached (relay.ts). Default: true. */
  online?(): boolean;
  /** Whether the relay answers at all (any HTTP status), asked once when an op can't reach it. Default: it doesn't. */
  probeRelay?(signal: AbortSignal): Promise<boolean>;
}

/**
 * A job error that ends a check or sync at once (an op's throwIfFatal): the kill switch, a session that can't be
 * renewed, a relay that can't be reached, or Turnstile failing twice. Warned for the job's own screens: `paused` for
 * the kill switch, `network` when the relay can't be reached, `relay_refused` when it turned the requests away, `verification_failed` for Turnstile.
 */
export function jobStopped(e: unknown, ledger: RunLedger): FatalCode | null {
  if (!(e instanceof EngineError) || !isFatal(e.code)) return null;
  if (e.code === "disabled") ledger.warn("paused", WARNING_TEXT.paused(), null);
  if (e.code === "relay_unreachable" || e.code === "offline") ledger.warn("network", WARNING_TEXT.network(), null);
  if (e.code === "relay_refused") ledger.warn("relay_refused", WARNING_TEXT.relay_refused(), null);
  if (e.code === "verification_failed") ledger.warn("verification_failed", WARNING_TEXT.verification_failed(), null);
  return e.code;
}

/**
 * Calls `touch` as an op starts, as each of its items and progress lines arrives, and as it ends: a run whose library,
 * wishlist or matching op runs for minutes still counts as alive (its `updatedAt`, which the resume window after a
 * reload counts from, keeps moving).
 */
function alive(inner: RunOp, touch: () => void): RunOp {
  return async (call, h = {}) => {
    touch();
    const { item, progress } = h;
    const out = await inner(call, {
      ...h,
      ...(item ? { item: (data: Record<string, unknown>) => { touch(); return item(data); } } : {}),
      ...(progress ? { progress: (done: number, total: number | null) => { touch(); progress(done, total); } } : {}),
    });
    touch();
    return out;
  };
}

export const FX_WARNING_TEXT = {
  stale: (date: string) => `Exchange rates couldn't be updated; using rates from ${date}`,
  none: () => "Exchange rates couldn't be updated; prices in other currencies aren't converted",
} as const;

/** Thrown between phases once the job's signal has aborted. */
class Aborted extends Error {}

const NO_EVENTS: EventSink = { emit: () => {}, data: () => {} };

/**
 * Spec §9: one check, phase by phase, resuming at the phase level (phases in `state.phasesDone` are skipped). Every
 * write goes through the epoch the job started in. Never throws: every exit finishes the run row (unless the data was
 * replaced under it) and the job tracker, and returns the run's status.
 *
 * - The signal aborting → `cancelled`, with error "interrupted" when that was the reason; no observations are written
 *   (decision 7).
 * - EngineError `disabled` / `session_invalid` / `relay_unreachable` / `relay_refused` / `offline` / `verification_failed` → `failed`
 *   with that error.
 * - The data replaced since the job started (Delete all, restore) → `cancelled`, with nothing written.
 * - Anything else → `failed` with "pipeline_error", logged as `{ op, code }` only.
 */
export async function runCheck(env: CheckEnv, o: { runId: number; state: RunStateV1; startedAt: number }): Promise<RunStatus> {
  const { job, now } = env;
  const tracker = job.tracker;
  const events = env.events ?? NO_EVENTS;
  const db = jobDatabase(env.db, env.epoch ?? env.db.epoch);
  const state = o.state;
  const settings = db.settings.get();
  const initial = db.runs.get(o.runId)?.summary ?? null;
  for (const w of initial?.warnings ?? []) tracker.warn(w);
  const ledger = new RunLedger({ now, onWarn: (w) => tracker.warn(w), initial });
  let tbrCount = initial?.tbrCount ?? 0;
  let deals: DealCard[] = [];
  const summary = (): RunSummary => ledger.summary({ durationMs: now() - o.startedAt, tbrCount, dealsFound: deals.length });
  const resume = createResumeStore({ db, runId: o.runId, state: () => state, summary, now, saveMs: env.resumeSaveMs });
  const guarded = guardRelay(env.schedule(env.runOp), { online: env.online ?? (() => true), probe: env.probeRelay });
  const runOp = alive(tokenSaveWarnings(guarded, ledger), () => resume.touch());
  const ctx: RunContext = {
    db, runOp: ledger.counting(runOp), now, signal: job.signal, settings, progress: tracker, ledger,
    state, persist: () => resume.persist(), runId: o.runId,
  };
  let pricing: RetailerCode[] = [];

  const checkAborted = () => {
    if (job.signal.aborted) throw new Aborted();
  };
  const phase = async (name: CheckPhase, body: () => void | Promise<void>) => {
    checkAborted();
    if (!state.phasesDone.includes(name)) {
      await body();
      checkAborted();
      state.phasesDone.push(name);
      resume.flush();
    }
  };
  const failed = (r: RetailerCode) => ledger.retailer(r).status === "failed";

  let logged = false;
  const logPipelineError = () => {
    if (logged) return;
    logged = true;
    console.error({ op: "check", code: "pipeline_error" });
  };

  /**
   * Every exit. The job's deals become what was written: the final set after a write, none otherwise (decision 7:
   * a cancelled or failed check writes nothing, so the cards sent per store are withdrawn from the count), and the
   * terminal snapshot follows at once (Lane E ruling).
   */
  const finish = (f: { cancelled?: boolean; error?: string | null }): RunStatus => {
    resume.dispose();
    tracker.settleDeals(deals);
    try {
      const run = finishRun(ctx, { pricing, startedAt: o.startedAt, tbrCount, dealsFound: deals.length, ...f });
      tracker.finish(run.status === "running" ? "failed" : run.status, run.summary);
      events.data("runs", "prices", "tbr", "wishlist", "library", "connections");
      return run.status;
    } catch (e) {
      // The data was replaced under the job: there is no run row left to finish.
      if (e instanceof DatabaseReplacedError) {
        tracker.finish("cancelled", summary());
        return "cancelled";
      }
      // finishRun failed (housekeeping or the run write): still close the run row, so it is never left running.
      logPipelineError();
      try {
        db.runs.finish(o.runId, { status: "failed", error: "pipeline_error", summary: summary() }, now());
      } catch {
        // replaced or gone: nothing left to close
      }
      tracker.finish("failed", summary());
      events.data("runs");
      return "failed";
    }
  };

  try {
    // FX: always refreshed when stale, even on resume; cheap and needed by every later step.
    const fx = await refreshFx({ db, fetchFx: env.fetchFx, now: now(), signal: job.signal });
    if (fx.error) ledger.warn("fx_unavailable", fx.ratesDate ? FX_WARNING_TEXT.stale(fx.ratesDate) : FX_WARNING_TEXT.none(), null);
    if (fx.refreshed) events.data("fx");
    checkAborted();

    // Readiness: what this check prices, and what it skips.
    const connections = db.connections.list();
    const ready = readiness(settings, connections);
    pricing = pricingRetailers(ready, state.skip);
    for (const { retailer, reason } of skippedRetailers(ready, state.skip)) {
      ledger.skip(retailer, reason);
      tracker.retailer(retailer, { phase: "skipped" });
    }
    const connected = pricing.filter((r) => ready.find((x) => x.retailer === r)?.status === "ready");
    // Chirp prices without a sign-in, but its library (what you own there) needs one.
    warnChirpOwnership(ledger, ready, connections, state.skip);

    await phase("libraries", async () => {
      await runLibraries(ctx, planLibraries({
        retailers: connected, connections, status: db.owned.syncStatus(), hasStoredCopy: (r) => db.owned.hasStoredCopy(r),
        now: now(), inRun: true,
      }));
      events.data("library", "connections");
    });
    await phase("wishlists", async () => {
      // A sign-in the library step found expired (Chirp isn't failed for it) isn't sent again.
      const stillConnected = (r: RetailerCode) => db.connections.get(RETAILER_PROVIDER[r])?.state === "connected";
      const retailers = connected.filter((r) => !failed(r) && stillConnected(r));
      const plan = planWishlists({ retailers, status: db.wishlist.syncStatus(), now: now() });
      await runWishlists(ctx, plan.tasks, plan.reused);
      events.data("wishlist");
    });
    await phase("tbr", () => {
      tbrCount = db.maintenance.rebuildTbr(now()).tbrCount;
      for (const r of pricing) if (!failed(r)) tracker.retailer(r, { phase: "match" });
      events.data("tbr", "wishlist");
    });
    await phase("enrich", async () => {
      await runEnrichment(ctx, pricing.filter((r) => !failed(r)));
      events.data("tbr", "wishlist");
    });
    await phase("prices", async () => {
      const feed = provisionalDeals(ctx);
      await runPrices(ctx, pricing.filter((r) => !failed(r)), (r) => {
        if (!failed(r)) tracker.retailer(r, { phase: "done" });
        for (const card of feed(r)) tracker.deal(card);
      });
    });
    // A run resumed after its write (and before its finish) reads the deals it wrote.
    if (state.phasesDone.includes("write")) deals = db.views.offersForRun(o.runId);
    await phase("write", () => {
      deals = writeResults(ctx).deals;
    });

    // Decision 4 / I8: the written deals replace the provisional ones (in finish), and the job ends right after them.
    for (const r of pricing) if (!failed(r)) tracker.retailer(r, { phase: "done" });
    return finish({});
  } catch (e) {
    if (e instanceof Aborted || job.signal.aborted) {
      return finish({ cancelled: true, error: job.signal.reason === "interrupted" ? "interrupted" : null });
    }
    const stopped = jobStopped(e, ledger);
    if (stopped) return finish({ error: stopped });
    if (e instanceof DatabaseReplacedError) return finish({ cancelled: true });
    logPipelineError();
    return finish({ error: "pipeline_error" });
  }
}

/**
 * Deal cards found so far, before anything is written (UI ruling I8): after each retailer's pricing, every
 * candidate priced so far is post-processed and planned against the active prices as writeResults will, and the
 * qualifying new (non-heartbeat, non-internal) rows of the retailers done so far become cards. Returns the cards that
 * include retailer `r`. The written set (views.offersForRun) replaces these at the end; post-processing with every
 * retailer can still change a few.
 */
function provisionalDeals(ctx: RunContext): (r: RetailerCode) => DealCard[] {
  const { db, settings } = ctx;
  const runId = ctx.runId ?? 0;
  const active = new Map<ObservationKey, ActivePrice>();
  for (const [k, p] of db.prices.active({ includeInternal: true })) {
    active.set(k, { observedAt: p.observedAt, currency: p.currency, currentPrice: p.currentPrice, listPrice: p.listPrice,
      productUrl: p.productUrl, customDeal: p.customDeal });
  }
  const covers = new Map<string, string>();
  for (const b of db.tbr.list()) if (b.imageUrl !== null) covers.set(exactKey(b), b.imageUrl);
  const done = new Set<RetailerCode>();
  return (r) => {
    done.add(r);
    const byKey = new Map<ObservationKey, PriceCandidate>();
    for (const c of ctx.state.candidates) byKey.set(observationKey(c), c);
    const rates = db.fx.latest();
    const processed = postProcess([...byKey.values()], {
      region: settings.region, trackedRetailers: settings.trackedRetailers, memberships: settings.memberships,
      criteria: settings.criteria, rates, ownedKindle: db.owned.listFor(["kindle"]),
    });
    const now = ctx.now();
    const images = new Map<string, string>();
    for (const c of processed) if (c.imageUrl !== null && !images.has(exactKey(c))) images.set(exactKey(c), c.imageUrl);
    const groups = new Map<string, Offer[]>();
    for (const row of planObservationWrites(active, processed, { runId, now })) {
      if (row.isHeartbeat || row.isInternal || !done.has(row.retailer)) continue;
      const offer = toOffer({ ...row, id: 0 }, now, settings.region, rates, settings.criteria);
      if (!offer.qualifies) continue;
      const key = JSON.stringify([row.title, row.authors, row.format]);
      groups.set(key, [...(groups.get(key) ?? []), offer]);
    }
    const cards: DealCard[] = [];
    for (const offers of groups.values()) {
      if (!offers.some((x) => x.observation.retailer === r)) continue;
      const [best, ...others] = offers.sort(compareOffers);
      const o = best.observation;
      cards.push({ title: o.title, authors: o.authors, format: o.format,
        imageUrl: covers.get(exactKey(o)) ?? images.get(exactKey(o)) ?? null, best, others });
    }
    return cards;
  };
}

/** As the Deals views order offers: display amount ascending, unconvertible last, discount desc, retailer order. */
function compareOffers(a: Offer, b: Offer): number {
  if (a.price.unconvertible !== b.price.unconvertible) return a.price.unconvertible ? 1 : -1;
  const ca = a.price.display.currency;
  const cb = b.price.display.currency;
  if (ca !== cb) return ca < cb ? -1 : 1;
  return a.price.display.amount - b.price.display.amount || b.discountPct - a.discountPct
    || RETAILERS.indexOf(a.observation.retailer) - RETAILERS.indexOf(b.observation.retailer);
}
