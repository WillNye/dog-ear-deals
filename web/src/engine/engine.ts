import { RESUME_WINDOW_MS, RETAILERS } from "../core";
import type { RetailerCode } from "../core";
import { DbOpenError, type Database } from "../db";
import type { FxResponse } from "../schema/generated";
import type { Transport } from "../transport/proxyTransport";
import type { EngineApi, EngineStatus, JobSnapshot, RunGate, StartResult } from "./api";
import { createDataService, type DataApi } from "./data";
import { EngineError, type JobControl, type ServiceEnv } from "./env";
import { createExportService, type ExportsApi } from "./exports";
import { recentRuns, cooldownAnchor, retryAllowed, type RecentRuns } from "./gate";
import { JobRunner, type JobHandle } from "./jobs";
import { PROXY_API_VERSION } from "./ops/catalog";
import { createOpRunner } from "./ops/consume";
import { createSignInGenerations } from "./ops/signInGenerations";
import type { RunOp } from "./ops/types";
import { runCheck } from "./pipeline/check";
import { newRunState, type RunStateV1 } from "./pipeline/context";
import { emptySummary } from "./pipeline/ledger";
import { jobDatabase } from "./pipeline/jobDb";
import { runGate, startBlock } from "./pipeline/preflight";
import { resumeOrCancel } from "./pipeline/resume";
import { runSync, syncBlock } from "./pipeline/sync";
import { createEventBus } from "./progress";
import { createScheduler, createVisibility } from "./scheduler";
import { createSettingsService, type SettingsApi } from "./settings";
import { createSignInService, type SignInApi } from "./signin";

export interface EngineTuning { resumeSaveMs?: number; jobEventMinMs?: number; proxyProbeMs?: number; proxyProbeTimeoutMs?: number }
export interface EngineDeps {
  openDb: () => Promise<Database>;
  transport: (getTurnstileToken: () => Promise<string>) => Transport;   // ProxyTransport, or FakeTransport
  fetchFx: (signal?: AbortSignal) => Promise<FxResponse>;
  now: () => number;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  siteVersion: string;
  tuning?: EngineTuning;
  /** Whether the browser says it has a network (navigator.onLine). Default: that, or true where there's none. */
  online?: () => boolean;
  /** Whether the relay answers at all, whatever the status (a no-cors request): tells a refusal from no network. */
  probeRelay?: (signal: AbortSignal) => Promise<boolean>;
}

/** While the kill switch is on, the gate checks the proxy again at most this often (decision 10). */
export const PROXY_PROBE_MS = 600_000;
/** A kill-switch probe that hasn't answered by then is given up: the proxy still counts as paused. */
export const PROXY_PROBE_TIMEOUT_MS = 5_000;

interface Ready {
  db: Database;
  transport: Transport;
  /** Unscheduled, over the root database: sign-ins, deregister and the kill-switch probe (never a job's ops). */
  runOp: RunOp;
  settings: SettingsApi;
  exports: ExportsApi;
  data: DataApi;
  signIns: SignInApi;
}

const ACTIVE: readonly JobSnapshot["status"][] = ["running", "resuming", "cancelling"];

/**
 * Why the engine couldn't start, as `status().error` and the `fatal` message. The UI words each one:
 * - `open_elsewhere`: another tab has the database open;
 * - `newer_schema`: the saved data comes from a newer version of the app (this page is out of date);
 * - `db_open_failed`: the saved database is there but unusable (damaged, or an upgrade failed on it), or not even
 *   the in-memory fallback opened;
 * - `init_failed`: the database opened, but setting up after it failed.
 */
export type StartError = "open_elsewhere" | "newer_schema" | "db_open_failed" | "init_failed";

function openFailure(e: unknown): StartError {
  if (!(e instanceof DbOpenError)) return "db_open_failed";
  if (e.code === "locked") return "open_elsewhere";
  if (e.code === "newer_schema") return "newer_schema";
  return "db_open_failed";
}

/**
 * The engine behind EngineApi (contract §4). Nothing happens until `init`: it opens the database, builds the op runner
 * and the services, and resumes or cancels a run a reload interrupted. It never starts a check by itself.
 *
 * - One network job at a time (JobRunner). A job's ops go through a scheduler of its own and an op runner bound to the
 *   data epoch read when its run row (check) or job (sync) was created: every write it makes goes through
 *   `db.forEpoch(epoch)` (jobDatabase), so a job still finishing after Delete all or a restore writes nothing back.
 * - Sign-in ops, deregister and the kill-switch probe use the unscheduled op runner: they never wait for a job's
 *   queue or the page to be visible.
 * - `getJob()` and `status().job` are the running job, else the last one that finished since `init` (UI ruling I7),
 *   until the next one starts or the data is replaced.
 */
export function createEngine(deps: EngineDeps): EngineApi {
  const { now } = deps;
  const online = deps.online ?? (() => globalThis.navigator?.onLine !== false);
  const tuning = deps.tuning ?? {};
  const proxyProbeMs = tuning.proxyProbeMs ?? PROXY_PROBE_MS;
  const proxyProbeTimeoutMs = tuning.proxyProbeTimeoutMs ?? PROXY_PROBE_TIMEOUT_MS;
  const bus = createEventBus({ minJobMs: tuning.jobEventMinMs });
  const jobs = new JobRunner({ bus });
  const visibility = createVisibility(now);
  /** Counts each provider's sign-ins, so a late refusal of an older sign-in never expires a newer one. */
  const signInCounts = createSignInGenerations();

  let ready: Ready | null = null;
  let starting: Promise<EngineStatus> | null = null;
  /** The database once opened: a retried init after a set-up failure reuses it (an OPFS open holds its handles). */
  let opened: Database | null = null;
  /** Delete all or a restore is replacing the data: checks and syncs are refused as busy meanwhile. */
  let replacing = 0;
  let error: string | null = null;
  let proxyDisabled = false;
  /** When the proxy was last seen disabled or probed: the gate probes again only `proxyProbeMs` after it. */
  let lastProbeAt = 0;
  let probing: Promise<void> | null = null;
  let lastJob: JobSnapshot | null = null;

  const need = (): Ready => {
    if (!ready) throw new EngineError("not_ready");
    return ready;
  };
  const jobControl: JobControl = { busy: () => jobs.busy(), cancel: (reason) => jobs.cancel(reason) };

  function setProxyDisabled(disabled: boolean): void {
    if (disabled) lastProbeAt = now();
    if (disabled === proxyDisabled) return;
    proxyDisabled = disabled;
    bus.emit({ type: "proxy", disabled });
  }

  function status(): EngineStatus {
    return {
      ready: ready !== null,
      driver: ready?.db.driver ?? "memory",
      schemaVersion: ready?.db.schemaVersion ?? 0,
      proxyDisabled,
      job: jobs.current()?.tracker.snapshot() ?? lastJob,
      error,
    };
  }

  /** The op runner a job uses: its reads go to the database, its writes (token-state changes) through its epoch. */
  function jobRunOp(r: Ready, epoch: number): RunOp {
    return createOpRunner({
      transport: r.transport,
      db: jobDatabase(r.db, epoch),
      locale: () => r.db.settings.get().region,
      onProxyState: setProxyDisabled,
      onAuthExpired: () => bus.data("connections"),
      signIns: signInCounts,
    });
  }

  /** A new scheduler per job. A resumed job reads "resuming" until its first op goes out. */
  function scheduleFor(h: JobHandle, resuming: boolean): (r: RunOp) => RunOp {
    return (inner) => {
      const scheduled = createScheduler(inner, { sleep: deps.sleep, now, visibility });
      let flip = resuming;
      return (call, handlers) => {
        if (flip) {
          flip = false;
          if (!h.signal.aborted) h.tracker.setStatus("running");
        }
        return scheduled(call, handlers);
      };
    };
  }

  /** Runs `body` as the job's work; whatever happens, the job ends finished and is remembered (I7). */
  async function asJob(h: JobHandle, body: () => Promise<unknown>): Promise<void> {
    try {
      await body();
    } catch {
      if (ACTIVE.includes(h.tracker.snapshot().status)) h.tracker.finish("failed", null);
    } finally {
      lastJob = h.tracker.snapshot();
    }
  }

  /** Every tracked store, in RETAILERS order: a job lists the ones it skips too. */
  const trackedRetailers = (db: Database): RetailerCode[] => {
    const tracked = db.settings.get().trackedRetailers;
    return RETAILERS.filter((r) => tracked.includes(r));
  };

  function startCheckJob(r: Ready, o: {
    runId: number; startedAt: number; epoch: number; status: "running" | "resuming";
    state: RunStateV1 | null; skip: readonly RetailerCode[];
  }): JobHandle | null {
    return jobs.start(
      { kind: "check", runId: o.runId, startedAt: o.startedAt, retailers: trackedRetailers(r.db), status: o.status },
      (h) => {
        h.tracker.setStatus(o.status); // the first snapshot goes out at once
        return asJob(h, () => runCheck({
          db: r.db, runOp: jobRunOp(r, o.epoch), schedule: scheduleFor(h, o.status === "resuming"), now,
          fetchFx: deps.fetchFx, job: h, resumeSaveMs: tuning.resumeSaveMs, events: bus, epoch: o.epoch, online, probeRelay: deps.probeRelay,
        }, { runId: o.runId, state: o.state ?? newRunState(h.id, o.skip), startedAt: o.startedAt }));
      },
    );
  }

  /** While paused, probe the proxy with `system.ping {count: 0}` once `proxyProbeMs` has passed (decision 10). */
  async function probeIfDue(r: Ready): Promise<void> {
    if (!proxyDisabled || now() - lastProbeAt < proxyProbeMs) return;
    probing ??= (async () => {
      lastProbeAt = now();
      const ac = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      // The whole probe races the timer, not only the ping's stream: a session renewal or Turnstile wait before the
      // request goes out may not watch the signal, and the gate must never wait on it.
      const timedOut = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          ac.abort("timeout");
          resolve();
        }, proxyProbeTimeoutMs);
      });
      const ping = r.runOp({ op: "system.ping", retailer: null, args: { count: 0 }, signal: ac.signal });
      ping.catch(() => {}); // a ping that settles after the timeout is ignored
      try {
        // A `done` clears the flag. No answer in time: the proxy still counts as paused.
        await Promise.race([ping, timedOut]);
      } catch {
        // still paused
      } finally {
        clearTimeout(timer);
      }
    })().finally(() => {
      probing = null;
    });
    await probing;
  }

  /** The gate as of now. The cooldown counts from the last full check (a retry doesn't move it). */
  function gateNow(db: Database, recent: RecentRuns): RunGate {
    const g = runGate({
      settings: db.settings.get(), connections: db.connections.list(), lastSucceeded: cooldownAnchor(recent.runs),
      busy: jobs.busy() || replacing > 0, proxyDisabled, tbrCount: db.tbr.list().length, now: now(),
    });
    return { ...g, lastSucceededAt: db.runs.lastSucceeded()?.startedAt ?? null };
  }

  /** Delete all and restore replace the data: the last job belonged to the old data. */
  async function replacingData(db: Database, fn: () => Promise<void>): Promise<void> {
    const epoch = db.epoch;
    replacing += 1;
    try {
      await fn();
    } finally {
      replacing -= 1;
      if (db.epoch !== epoch) lastJob = null;
    }
  }

  /** Opens the database (once) and sets up. A failure sets `error`, emits `fatal` and leaves the engine not ready. */
  async function init(getTurnstileToken: () => Promise<string>): Promise<EngineStatus> {
    try {
      opened ??= await deps.openDb();
    } catch (e) {
      return failed(openFailure(e));
    }
    try {
      await setUp(opened, getTurnstileToken);
      error = null;
    } catch {
      return failed("init_failed");
    }
    return status();
  }

  function failed(code: StartError): EngineStatus {
    error = code;
    bus.emit({ type: "fatal", message: code });
    return status();
  }

  async function setUp(db: Database, getTurnstileToken: () => Promise<string>): Promise<void> {
    const transport = deps.transport(getTurnstileToken);
    const runOp = createOpRunner({
      transport, db, locale: () => db.settings.get().region,
      onProxyState: setProxyDisabled,
      onAuthExpired: () => bus.data("connections"),
      signIns: signInCounts,
    });
    // The services' database counts every sign-in they save (signInGenerations.ts).
    const counted = signInCounts.track(db);
    const env: ServiceEnv = { db: () => counted, events: bus, now, sleep: deps.sleep, runOp, jobs: jobControl };
    const signIns = createSignInService(env);
    const r: Ready = {
      db, transport, runOp, signIns,
      settings: createSettingsService(env, { deregisterAmazon: signIns.deregisterAmazon }),
      exports: createExportService(env),
      data: createDataService(env, { deregisterAmazon: signIns.deregisterAmazon, cancelSignIns: signIns.cancelAll }),
    };

    // A run a reload interrupted: resumed inside the window, else closed as interrupted. Never a new check.
    const epoch = db.epoch;
    const interrupted = resumeOrCancel(jobDatabase(db, epoch), now());
    if (interrupted?.action === "resume") {
      const { run, state } = interrupted;
      startCheckJob(r, { runId: run.id, startedAt: run.startedAt, epoch, status: "resuming", state, skip: state.skip });
    } else if (interrupted?.action === "cancelled") {
      bus.data("runs");
    }
    ready = r;
    try {
      await signIns.resumePending();
    } catch {
      // a pending Kobo sign-in that can't be read is dropped by its own TTL
    }
  }

  return {
    // lifecycle and events
    init(o) {
      if (!starting) {
        const attempt = init(o.getTurnstileToken);
        starting = attempt;
        // A failed start may be retried by a later init.
        void attempt.then(() => {
          if (!ready && starting === attempt) starting = null;
        });
      }
      return starting.then(() => status());
    },
    async status() {
      return status();
    },
    async subscribe(listener) {
      return bus.subscribe(listener);
    },
    async unsubscribe(id) {
      bus.unsubscribe(id);
    },
    async setVisible(visible) {
      const since = visibility.hiddenSince;
      const hiddenFor = since === null ? 0 : now() - since;
      visibility.set(visible);
      if (visible && jobs.busy() && hiddenFor > RESUME_WINDOW_MS) void jobs.cancel("interrupted");
    },
    async storageInfo() {
      return need().data.storageInfo();
    },
    async about() {
      return { siteVersion: deps.siteVersion, proxyApiVersion: PROXY_API_VERSION, ratesDate: need().db.fx.latest()?.date ?? null };
    },

    // settings and onboarding
    async getSettings() { return need().settings.getSettings(); },
    async updateSettings(patch) { return need().settings.updateSettings(patch); },
    async previewStructuralChange(patch) { return need().settings.previewStructuralChange(patch); },
    async saveStructuralSettings(patch) { return need().settings.saveStructuralSettings(patch); },

    // library exports
    async listExports() { return need().exports.listExports(); },
    async previewExport(file) { return need().exports.previewExport(file); },
    async commitExport(previewId, choice) { return need().exports.commitExport(previewId, choice); },
    async updateExport(exportId, file) { return need().exports.updateExport(exportId, file); },
    async renameExport(exportId, displayName) { return need().exports.renameExport(exportId, displayName); },
    async previewRemoveExport(exportId) { return need().exports.previewRemoveExport(exportId); },
    async removeExport(exportId) { return need().exports.removeExport(exportId); },

    // connections and sign-in
    async listConnections() { return need().signIns.listConnections(); },
    async amazonBegin() { return need().signIns.amazonBegin(); },
    async amazonComplete(sharedOrPasted) { return need().signIns.amazonComplete(sharedOrPasted); },
    async signInChirp(c) { return need().signIns.signInChirp(c); },
    async signInLibro(c) { return need().signIns.signInLibro(c); },
    async koboBegin() { return need().signIns.koboBegin(); },
    async cancelSignIn(provider) { return need().signIns.cancelSignIn(provider); },
    async disconnect(provider) { return need().signIns.disconnect(provider); },

    // network jobs
    async getRunGate() {
      const r = need();
      await probeIfDue(r);
      return gateNow(r.db, recentRuns(r.db));
    },
    async startCheck(o): Promise<StartResult> {
      const r = need();
      const skip = RETAILERS.filter((x) => o.skip.includes(x));
      await probeIfDue(r);
      // From here to jobs.start nothing awaits, so no other job can start in between.
      const runs = recentRuns(r.db);
      const gate = gateNow(r.db, runs);
      const open = retryAllowed(gate, skip, runs) ? { ...gate, state: "ready" as const } : gate;
      const block = startBlock(open, skip); // busy while a job runs or the data is being replaced
      if (block) return block;
      const epoch = r.db.epoch;
      const w = r.db.forEpoch(epoch);
      const run = w.runs.start(now());
      const h = startCheckJob(r, { runId: run.id, startedAt: run.startedAt, epoch, status: "running", state: null, skip });
      if (!h) {
        // Never reached today (nothing awaits since the gate), but a run row is never left running.
        w.runs.finish(run.id, { status: "cancelled", error: null, summary: emptySummary() }, now());
        bus.data("runs");
        return { ok: false, reason: "busy" };
      }
      bus.data("runs");
      return { ok: true, jobId: h.id };
    },
    async syncNow(): Promise<StartResult> {
      const r = need();
      await probeIfDue(r);
      const block = syncBlock(gateNow(r.db, recentRuns(r.db)));
      if (block) return block;
      const epoch = r.db.epoch;
      const h = jobs.start({ kind: "sync", runId: null, startedAt: now(), retailers: trackedRetailers(r.db) }, (job) => {
        job.tracker.setStatus("running"); // the first snapshot goes out at once
        return asJob(job, () => runSync({
          db: r.db, runOp: jobRunOp(r, epoch), schedule: scheduleFor(job, false), now, fetchFx: deps.fetchFx, job,
          events: bus, epoch, online, probeRelay: deps.probeRelay,
        }));
      });
      if (!h) return { ok: false, reason: "busy" };
      return { ok: true, jobId: h.id };
    },
    async cancelJob() {
      need();
      await jobs.cancel();
    },
    async getJob() {
      need();
      return jobs.current()?.tracker.snapshot() ?? lastJob;
    },

    // queries
    async deals(q) { return need().data.deals(q); },
    async wishlist(q) { return need().data.wishlist(q); },
    async tbrTotals() { return need().data.tbrTotals(); },
    async library(q) { return need().data.library(q); },
    async librarySummary() { return need().data.librarySummary(); },
    async wishlistSyncStatus() { return need().data.wishlistSyncStatus(); },
    async book(key, o) { return need().data.book(key, o); },
    async setMuted(key, muted) { return need().data.setMuted(key, muted); },
    async runs(w) { return need().data.runs(w); },
    async run(id) { return need().data.run(id); },

    // backup and data
    async exportBackup() { return need().data.exportBackup(); },
    async previewBackup(file) { return need().data.previewBackup(file); },
    async restoreBackup(file) {
      const r = need();
      return replacingData(r.db, () => r.data.restoreBackup(file));
    },
    async deleteAllData() {
      const r = need();
      return replacingData(r.db, () => r.data.deleteAllData());
    },
  };
}
