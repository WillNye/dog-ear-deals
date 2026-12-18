import { RETAILER_PROVIDER } from "../../core";
import type { RetailerCode, RunSummary, Settings } from "../../core";
import { DatabaseReplacedError } from "../../db";
import type { Connection } from "../../db";
import type { RunGate, StartResult } from "../api";
import { ALL_TOPICS, type EventSink } from "../env";
import { refreshFx } from "../fx";
import type { RunOp } from "../ops/types";
import { FX_WARNING_TEXT, jobStopped, type CheckEnv } from "./check";
import { newRunState, type RunContext } from "./context";
import { runEnrichment } from "./enrich";
import { jobDatabase } from "./jobDb";
import { RunLedger } from "./ledger";
import { runLibraries, tokenSaveWarnings } from "./libraries";
import { readiness, warnChirpOwnership } from "./preflight";
import { guardRelay } from "./relay";
import { planLibraries, planWishlists } from "./windows";
import { runWishlists } from "./wishlists";

export type SyncEnv = Omit<CheckEnv, "resumeSaveMs">;
export type SyncResult = "succeeded" | "failed" | "cancelled";

/** Thrown between steps once the job's signal has aborted. */
class Aborted extends Error {}

const NO_EVENTS: EventSink = { emit: () => {}, data: () => {} };

/** What a sync changes for the screens: everything but settings. */
const SYNC_TOPICS = ALL_TOPICS.filter((t) => t !== "settings");

/**
 * The retailers a Sync now works on: tracked, with readiness `ready` (an anonymous Chirp has no wishlist or library).
 * The other tracked ones are recorded as skipped, so the sync job's `retailers` should list every tracked retailer.
 */
export function syncRetailers(settings: Settings, connections: readonly Connection[]): RetailerCode[] {
  return readiness(settings, connections).filter((x) => x.tracked && x.status === "ready").map((x) => x.retailer);
}

/** Spec §9.1: Sync now is held back only by a running job and the kill switch, never by the check cooldown. */
export function syncBlock(gate: RunGate): Extract<StartResult, { ok: false }> | null {
  if (gate.state === "busy" || gate.state === "paused") return { ok: false, reason: gate.state };
  return null;
}

/**
 * Spec §9.1 Sync now: FX, then the libraries and wishlists past their refresh windows, the local TBR rebuild,
 * enrichment and housekeeping. No prices and no `run` row (contract decision 8). Every write goes through the epoch the
 * job started in. Never throws.
 *
 * - `failed` when at least one op ran and every op failed, on a job-ending error (`disabled`, `session_invalid`, a
 *   relay that can't be reached: see jobStopped), or a pipeline error
 *   (logged as `{ op, code }` only).
 * - `cancelled` when the signal aborted, or the data was replaced under the sync (Delete all, restore).
 * - `succeeded` otherwise, including when nothing was due.
 */
export async function runSync(env: SyncEnv): Promise<SyncResult> {
  const { job, now } = env;
  const tracker = job.tracker;
  const events = env.events ?? NO_EVENTS;
  const db = jobDatabase(env.db, env.epoch ?? env.db.epoch);
  const startedAt = now();
  const ledger = new RunLedger({ now, onWarn: (w) => tracker.warn(w) });
  let tbrCount = db.tbr.list().length;
  const summary = (): RunSummary => ledger.summary({ durationMs: now() - startedAt, tbrCount, dealsFound: 0 });

  // An op that ran: counted when its outcome comes back. A rejected call counts as failed.
  const ops = { ran: 0, ok: 0 };
  const tally = (inner: RunOp): RunOp => async (call, h) => {
    ops.ran += 1;
    const o = await inner(call, h);
    if (o.ok) ops.ok += 1;
    return o;
  };

  const guarded = guardRelay(env.schedule(env.runOp), { online: env.online ?? (() => true), probe: env.probeRelay });
  const ctx: RunContext = {
    db, runOp: ledger.counting(tally(tokenSaveWarnings(guarded, ledger))), now, signal: job.signal, settings: db.settings.get(),
    progress: tracker, ledger, state: newRunState(job.id, []), persist: () => {}, runId: null,
  };
  const checkAborted = () => {
    if (job.signal.aborted) throw new Aborted();
  };
  const failed = (r: RetailerCode) => ledger.retailer(r).status === "failed";

  const finish = (status: SyncResult): SyncResult => {
    tracker.finish(status, summary());
    events.data(...SYNC_TOPICS);
    return status;
  };

  try {
    const fx = await refreshFx({ db, fetchFx: env.fetchFx, now: now(), signal: job.signal });
    if (fx.error) ledger.warn("fx_unavailable", fx.ratesDate ? FX_WARNING_TEXT.stale(fx.ratesDate) : FX_WARNING_TEXT.none(), null);
    checkAborted();

    // Readiness, as a check reads it: the stores this sync works on, and the tracked ones it skips.
    const connections = db.connections.list();
    const ready = readiness(ctx.settings, connections);
    const retailers = syncRetailers(ctx.settings, connections);
    for (const x of ready) {
      if (!x.tracked || x.status === "ready") continue;
      ledger.skip(x.retailer, x.status === "anonymous" ? "not_connected" : x.status);
      tracker.retailer(x.retailer, { phase: "skipped" });
    }
    warnChirpOwnership(ledger, ready, connections);

    await runLibraries(ctx, planLibraries({
      retailers, connections, status: db.owned.syncStatus(), hasStoredCopy: (r) => db.owned.hasStoredCopy(r), now: now(),
      inRun: false,
    }));
    checkAborted();

    // A sign-in the library step found expired isn't sent again.
    const stillConnected = (r: RetailerCode) => db.connections.get(RETAILER_PROVIDER[r])?.state === "connected";
    const wishlists = planWishlists({ retailers: retailers.filter((r) => !failed(r) && stillConnected(r)), status: db.wishlist.syncStatus(), now: now() });
    await runWishlists(ctx, wishlists.tasks, wishlists.reused);
    checkAborted();

    tbrCount = db.maintenance.rebuildTbr(now()).tbrCount;
    checkAborted();

    await runEnrichment(ctx, retailers.filter((r) => !failed(r)));
    checkAborted();

    db.maintenance.housekeeping(now());
    for (const r of retailers) tracker.retailer(r, { phase: failed(r) ? "failed" : "done" });
    return finish(ops.ran > 0 && ops.ok === 0 ? "failed" : "succeeded");
  } catch (e) {
    if (e instanceof Aborted || job.signal.aborted || e instanceof DatabaseReplacedError) return finish("cancelled");
    if (jobStopped(e, ledger)) return finish("failed");
    console.error({ op: "sync", code: "pipeline_error" });
    return finish("failed");
  }
}
