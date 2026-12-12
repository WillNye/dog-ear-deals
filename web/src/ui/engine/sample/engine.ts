/**
 * SampleEngine: an in-memory EngineApi with realistic sample data, so every screen is clickable before the real
 * engine worker exists. Timings scale with `speed`; state persists to `storage` under STORAGE_KEY.
 */
import {
  AMAZON_PENDING_TTL_MS, ANONYMOUS_PRICING, KOBO_POLL_TIMEOUT_MS, PROVIDER_LABEL, PROVIDER_RETAILERS, REGION_CURRENCY,
  REGION_LABEL, RESUME_WINDOW_MS, RETAILERS, RETAILER_FORMAT, RETAILER_LABEL, RETAILER_PROVIDER, RETAILER_REGIONS,
  RUN_COOLDOWN_MS, hasWishlist,
} from "../../../core";
import type {
  AboutInfo, BackupError, BackupPreview, BackupTable, ConnectionState, ConnectionView, DataTopic, EngineApi,
  EngineEvent, EngineListener, EngineStatus, ExportPreview, ExportView, ImportChoice, ImportFile, ImportResult,
  JobSnapshot, ParsedExport, ParseExportError, ProviderCode, RetailerCode, RetailerProgress, RetailerReadiness,
  RetailerRunSummary, Run, RunGate, Settings, SignInError, SignInResult, SkipReason, StartResult,
  StorageInfo, StructuralChangePreview, StructuralSettingsPatch, TbrTotals,
} from "../../../engine/api";
import { engineError } from "../errors";
import { defaultExportName, diffExports, parseExport } from "./csv";
import { rebaseCriteria, validateCriteria } from "./money";
import { initialPrice, lastPoint, newSeries, nextPrice, observe, pointAt, pointCount, profileFor } from "./prices";
import { rngFor } from "./random";
import {
  freshState, loadState, onboardedState, PROVIDERS, saveState, STORAGE_KEY,
  type Preset, type SampleState, type StoredExport, type StoredItem, type TbrRow,
} from "./state";
import { exactKey, matchKey } from "./text";
import * as V from "./views";
import { CURATED, worldFor } from "./world";

export type RunOutcome = "ok" | "warning" | "failed";
export type SignInOutcome = "ok" | "timeout" | "unavailable";

export interface SampleEngineOptions {
  /** Seed for every generated book, price and code. Default 1211. */
  seed?: number;
  /** Where state persists (key `dogear.sample.v1`). Default: `localStorage` when present. `null`: memory only. */
  storage?: Storage | null;
  /** Time multiplier for runs and sign-ins. 1 = a check takes about 20 s; 10 = about 2 s. Default 1. */
  speed?: number;
  /** Starting point when storage holds nothing (or `reset` is set). Default "fresh" (first-run onboarding). */
  preset?: Preset;
  /** Ignore anything in storage and start from `preset`. */
  reset?: boolean;
  /** Start with checks paused (the kill switch). */
  paused?: boolean;
  /** What the next checks do: "warning" adds "Kobo didn't answer" and a busy Kindle; "failed" fails the run. */
  runOutcome?: RunOutcome;
  /** Report the 8 h cooldown after a successful check. Default true. */
  cooldown?: boolean;
  /** Make init() fail with this message (and emit a "fatal" event). */
  initError?: string | null;
  /** Storage driver reported by status() and storageInfo(). Default "opfs". */
  driver?: "opfs" | "memory";
  /** Clock, for tests. */
  now?: () => number;
}

/** Sample-only controls for the gallery, dev menus and tests. Not part of EngineApi. */
export interface SampleControls {
  readonly storageKey: string;
  setPaused(paused: boolean): void;
  setRunOutcome(outcome: RunOutcome): void;
  setSignInOutcome(provider: ProviderCode, outcome: SignInOutcome): void;
  setCooldown(enabled: boolean): void;
  setConnectionState(provider: ProviderCode, state: ConnectionState): void;
  reset(preset: Preset): void;
  /** Stops every timer (tests, hot reload). */
  dispose(): void;
}
export interface SampleEngine extends EngineApi { readonly sample: SampleControls }

export function isSampleEngine(e: EngineApi): e is SampleEngine {
  return typeof (e as Partial<SampleEngine>).sample === "object";
}

const ALL_TOPICS: DataTopic[] = ["settings", "exports", "wishlist", "tbr", "library", "prices", "runs", "connections", "prefs", "fx"];
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** Script durations in seconds at speed 1. */
const LANE_TIMES: Record<RetailerCode, { start: number; lib: number; wl: number; match: number; prices: number }> = {
  audible: { start: 0, lib: 3, wl: 1, match: 1, prices: 6 },
  kindle: { start: 0.5, lib: 2.5, wl: 0, match: 1, prices: 15 },
  chirp: { start: 0.5, lib: 2, wl: 1, match: 1, prices: 6.5 },
  librofm: { start: 1, lib: 2, wl: 1, match: 1, prices: 7 },
  kobo_ebook: { start: 2, lib: 4, wl: 1, match: 1, prices: 7 },
  kobo_audiobook: { start: 2, lib: 1, wl: 0, match: 1, prices: 3 },
};
const TICK_S = 0.25;

interface Lane {
  retailer: RetailerCode;
  progress: RetailerProgress;
  summary: RetailerRunSummary;
  t: { start: number; libEnd: number; wlEnd: number; matchEnd: number; end: number } | null;
  libCount: number;
  wlCount: number;
  books: TbrRow[] | null;
  processed: number;
  shortBy: number;
  failAt: number | null;
  libDone: boolean;
  wlDone: boolean;
  ended: boolean;
}
interface Job {
  snap: JobSnapshot;
  lanes: Lane[];
  elapsed: number;
  outcome: RunOutcome;
  seen: Set<string>;
  cancelAt: number | null;
  deepChance: number;
  wrote: boolean;
  ticks: number;
}

/** `localStorage`, or null when there is none or the browser blocks it (a throwing getter, e.g. storage disabled). */
function defaultStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function createSampleEngine(opts: SampleEngineOptions = {}): SampleEngine {
  const seed = opts.seed ?? 1211;
  const speed = opts.speed && opts.speed > 0 ? opts.speed : 1;
  const now = opts.now ?? (() => Date.now());
  const storage: Storage | null = opts.storage !== undefined ? opts.storage : defaultStorage();
  const driver = opts.driver ?? "opfs";

  const build = (preset: Preset) => (preset === "onboarded" ? onboardedState(seed, now()) : freshState(seed, now()));
  let state: SampleState = (!opts.reset && loadState(storage)) || build(opts.preset ?? "fresh");
  if (opts.paused !== undefined) state.proxyDisabled = opts.paused;
  let runOutcome: RunOutcome = opts.runOutcome ?? "ok";
  let cooldown = opts.cooldown ?? true;
  const signInOutcome: Partial<Record<ProviderCode, SignInOutcome>> = {};
  let ready = false;
  let visible = true;
  let active: Job | null = null;
  let lastJob: JobSnapshot | null = null;
  let koboTimer: ReturnType<typeof setTimeout> | null = null;
  let jobTimer: ReturnType<typeof setTimeout> | null = null;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const previews = new Map<string, { parsed: ParsedExport; filename: string; expiresAt: number }>();
  let previewSeq = 0;

  // ---- state plumbing --------------------------------------------------------------------------------------------
  let rev = 0;
  let cache: { rev: number; d: V.Derived } | null = null;
  const d = (): V.Derived => (cache && cache.rev === rev ? cache.d : (cache = { rev, d: V.derive(state) }).d);
  let seriesIndex: { state: SampleState; size: number; map: Map<string, number> } | null = null;
  const seriesKey = (title: string, authors: string, r: RetailerCode) => `${exactKey({ title, authors })}\u001f${r}`;
  const indexOfSeries = (title: string, authors: string, r: RetailerCode): number | undefined => {
    if (!seriesIndex || seriesIndex.state !== state || seriesIndex.size !== state.series.length) {
      const map = new Map<string, number>();
      state.series.forEach((s, i) => map.set(seriesKey(s.t, s.a, s.r), i));
      seriesIndex = { state, size: state.series.length, map };
    }
    return seriesIndex.map.get(seriesKey(title, authors, r));
  };

  const listeners = new Map<number, EngineListener>();
  let nextListener = 1;
  const emit = (e: EngineEvent) => {
    for (const l of [...listeners.values()]) {
      try {
        l(e);
      } catch {
        // A broken listener must not stop the engine.
      }
    }
  };
  const persist = () => {
    saveState(storage, state);
  };
  /**
   * While a job tick runs, events are queued so each tick goes out as: the job snapshot, then the deals it counts,
   * then one merged data event.
   */
  let queue: { deals: EngineEvent[]; topics: Set<DataTopic>; dirty: boolean } | null = null;
  const changed = (topics: DataTopic[]) => {
    rev++;
    if (queue) {
      queue.dirty = true;
      for (const t of topics) queue.topics.add(t);
      return;
    }
    persist();
    emit({ type: "data", topics });
  };
  const later = (ms: number, fn: () => void) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms / speed);
    timers.add(t);
    return t;
  };
  const wait = (ms: number) => new Promise<void>((resolve) => later(ms, resolve));

  // ---- readiness and gate ------------------------------------------------------------------------------------------
  const readiness = (): RetailerReadiness[] =>
    RETAILERS.map((retailer) => {
      const provider = RETAILER_PROVIDER[retailer];
      const tracked = state.settings.trackedRetailers.includes(retailer);
      const conn = state.connections[provider].state;
      let status: RetailerReadiness["status"];
      if (!RETAILER_REGIONS[retailer].includes(state.settings.region)) status = "unavailable_in_region";
      else if (conn === "connected") status = "ready";
      else if (conn === "expired") status = "expired";
      else if (ANONYMOUS_PRICING.includes(retailer)) status = "anonymous";
      else status = "not_connected";
      return { retailer, provider, tracked, status };
    });

  const gate = (skip: readonly RetailerCode[] = []): RunGate => {
    const retailers = readiness();
    const last = V.lastSucceeded(state);
    const base = { lastSucceededAt: last?.startedAt ?? null, retailers };
    if (state.proxyDisabled) return { state: "paused", nextCheckAt: null, ...base };
    if (active) return { state: "busy", nextCheckAt: null, ...base };
    if (cooldown && last && now() < last.startedAt + RUN_COOLDOWN_MS) {
      return { state: "cooldown", nextCheckAt: last.startedAt + RUN_COOLDOWN_MS, ...base };
    }
    const checkable = retailers.filter((r) => r.tracked && !skip.includes(r.retailer) && (r.status === "ready" || r.status === "anonymous"));
    // As the real gate: an empty TBR is nothing to check unless a tracked, connected store has a wishlist to sync.
    const canSync = retailers.some((r) => r.tracked && r.status === "ready" && hasWishlist(r.retailer));
    if (checkable.length === 0) return { state: "nothing_to_check", nothingToCheck: "no_store", nextCheckAt: null, ...base };
    if (d().rows.length === 0 && !canSync) return { state: "nothing_to_check", nothingToCheck: "no_books", nextCheckAt: null, ...base };
    return { state: "ready", nextCheckAt: null, ...base };
  };

  /** True when the stores a check with `skip` would price all failed in the last successful check. */
  const retriesFailedOnly = (g: RunGate, skip: readonly RetailerCode[]): boolean => {
    const last = V.lastSucceeded(state)?.summary;
    if (!last || !skip.length) return false;
    const priced = g.retailers.filter((r) => r.tracked && !skip.includes(r.retailer) && (r.status === "ready" || r.status === "anonymous"));
    return priced.length > 0 && priced.every((r) => last.retailers[r.retailer]?.status === "failed");
  };

  const connectionView = (p: ProviderCode): ConnectionView => {
    const c = state.connections[p];
    const t = now();
    let pending: ConnectionView["pending"] = null;
    if (p === "amazon" && state.pending.amazon && state.pending.amazon.expiresAt > t) {
      pending = { kind: "amazon", expiresAt: state.pending.amazon.expiresAt };
    }
    if (p === "kobo" && state.pending.kobo && state.pending.kobo.expiresAt > t) {
      const k = state.pending.kobo;
      pending = { kind: "kobo", code: k.code, activationUrl: k.activationUrl, expiresAt: k.expiresAt };
    }
    return { provider: p, retailers: [...PROVIDER_RETAILERS[p]], state: c.state, label: c.label, pending };
  };

  const status = (): EngineStatus => ({
    ready, driver, schemaVersion: 1, proxyDisabled: state.proxyDisabled, job: active ? clone(active.snap) : lastJob,
    error: opts.initError ?? null,
  });

  // ---- exports -------------------------------------------------------------------------------------------------------
  const readText = async (f: ImportFile): Promise<{ name: string; text: string }> => {
    if ("text" in f && typeof f.text === "string") return { name: f.name, text: f.text };
    const file = f as File;
    if (typeof file.text === "function") return { name: file.name, text: await file.text() };
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(file);
    });
    return { name: file.name, text };
  };
  const exportView = (id: number): ExportView => V.exportViews(state, d()).find((e) => e.id === id)!;
  const totals = (): TbrTotals => V.tbrTotals(state, d());
  const items = (parsed: ParsedExport, t: number, keep: Map<string, number> = new Map()): StoredItem[] =>
    parsed.toRead.map((b) => ({ ...b, firstSeen: keep.get(matchKey(b)) ?? t }));

  const addExport = (parsed: ParsedExport, filename: string): StoredExport => {
    const t = now();
    const taken = state.exports.map((e) => e.displayName);
    const sameKind = state.exports.filter((e) => e.kind === parsed.kind).length;
    const e: StoredExport = {
      id: state.nextExportId++, kind: parsed.kind, displayName: defaultExportName(parsed.kind, taken, sameKind), filename,
      importedAt: t, totalRows: parsed.totalRows, toReadRows: parsed.toRead.length, items: items(parsed, t),
    };
    state.exports.push(e);
    return e;
  };
  const replaceExport = (e: StoredExport, parsed: ParsedExport, filename: string) => {
    const diff = diffExports(e.items, parsed);
    const t = now();
    const keep = new Map(e.items.map((i) => [matchKey(i), i.firstSeen]));
    Object.assign(e, { filename, importedAt: t, totalRows: parsed.totalRows, toReadRows: parsed.toRead.length, items: items(parsed, t, keep) });
    return diff;
  };

  // ---- sign-in helpers -------------------------------------------------------------------------------------------------
  const signinFail = (provider: ProviderCode, error: SignInError, message: string): SignInResult => {
    emit({ type: "signin", provider, state: error === "cancelled" ? "cancelled" : error === "expired" ? "expired" : "failed", message });
    return { ok: false, error, message };
  };
  const connect = (provider: ProviderCode, label: string | null): SignInResult => {
    state.connections[provider] = { state: "connected", label, updatedAt: now() };
    if (provider === "amazon") state.pending.amazon = null;
    if (provider === "kobo") state.pending.kobo = null;
    changed(["connections"]);
    emit({ type: "signin", provider, state: "connected", message: null });
    return { ok: true, connection: connectionView(provider) };
  };
  const regionBlock = (provider: ProviderCode): string | null => {
    const sells = PROVIDER_RETAILERS[provider].some((r) => RETAILER_REGIONS[r].includes(state.settings.region));
    return sells ? null : `${PROVIDER_LABEL[provider]} isn't available in ${REGION_LABEL[state.settings.region]}.`;
  };
  const passwordSignIn = async (provider: "librofm" | "chirp", user: string, password: string): Promise<SignInResult> => {
    if (state.proxyDisabled) return signinFail(provider, "disabled", "Sign-in is paused for now. Try again later.");
    const blocked = regionBlock(provider);
    if (blocked) return signinFail(provider, "unavailable", blocked);
    emit({ type: "signin", provider, state: "waiting", message: null });
    await wait(1200);
    const outcome = signInOutcome[provider] ?? "ok";
    if (outcome === "unavailable") return signinFail(provider, "unavailable", `${PROVIDER_LABEL[provider]} isn't answering right now. Try again in a minute.`);
    if (outcome === "timeout") return signinFail(provider, "timeout", `${PROVIDER_LABEL[provider]} took too long to answer. Try again.`);
    if (!user.trim() || !password || password === "wrong") {
      return signinFail(provider, "bad_credentials", `${PROVIDER_LABEL[provider]} didn't recognise that email and password.`);
    }
    return connect(provider, user.trim());
  };
  const startKoboPoll = () => {
    if (koboTimer) clearTimeout(koboTimer);
    const code = state.pending.kobo?.code;
    koboTimer = later(8000, () => {
      koboTimer = null;
      const pending = state.pending.kobo;
      if (!pending || pending.code !== code) return;
      if ((signInOutcome.kobo ?? "ok") === "timeout" || pending.expiresAt < now()) {
        state.pending.kobo = null;
        changed(["connections"]);
        emit({ type: "signin", provider: "kobo", state: "expired", message: "That code expired before Kobo heard back." });
        return;
      }
      connect("kobo", "Kobo account");
    });
  };

  // ---- jobs ----------------------------------------------------------------------------------------------------------
  const emptySummary = (): RetailerRunSummary => ({
    status: "ok", skipReason: null, library: null, wishlist: null, priced: 0, unknown: 0, skipped: 0, deals: 0, proxyCalls: 0, error: null,
  });
  const warn = (job: Job, code: string, message: string, retailer: RetailerCode | null) => {
    job.snap.warnings.push({ code, message, retailer, at: now() });
  };

  const createJob = (kind: "check" | "sync", runId: number | null, skip: readonly RetailerCode[], resuming: boolean): Job => {
    const world = worldFor(state.seed);
    const job: Job = {
      snap: {
        id: `job-${now().toString(36)}-${(rngFor(seed, "job", now())() * 1e6) | 0}`, kind, runId, startedAt: now(),
        status: resuming ? "resuming" : "running", retailers: [], warnings: [], dealsFound: 0, summary: null,
      },
      lanes: [], elapsed: 0, outcome: kind === "check" ? runOutcome : "ok", seen: new Set(), cancelAt: null, deepChance: 0.012,
      wrote: false, ticks: 0,
    };
    const ready = readiness();
    let koboEnd: number | null = null;
    let planned = 0;
    const rows = d().rows;
    for (const rd of ready) {
      if (!rd.tracked) continue;
      const r = rd.retailer;
      const lane: Lane = {
        retailer: r, progress: { retailer: r, phase: "waiting", done: 0, total: null, deals: 0, note: null }, summary: emptySummary(),
        t: null, libCount: 0, wlCount: 0, books: null, processed: 0, shortBy: 0, failAt: null, libDone: false, wlDone: false, ended: false,
      };
      job.lanes.push(lane);
      let skipReason: SkipReason | null = null;
      if (skip.includes(r)) skipReason = "user_skipped";
      else if (rd.status === "unavailable_in_region") skipReason = "unavailable_in_region";
      else if (rd.status === "expired") skipReason = "expired";
      else if (rd.status === "not_connected" || (kind === "sync" && rd.status === "anonymous")) skipReason = "not_connected";
      if (skipReason) {
        const label = RETAILER_LABEL[r];
        const note = {
          user_skipped: "Skipped this time",
          unavailable_in_region: `${label} doesn't sell in ${REGION_LABEL[state.settings.region]}`,
          expired: "Sign-in expired",
          not_connected: "Not connected",
          throttled: "Busy", disabled: "Paused",
        }[skipReason];
        Object.assign(lane.progress, { phase: "skipped", note });
        Object.assign(lane.summary, { status: "skipped", skipReason });
        lane.ended = true;
        if (kind === "check" && skipReason === "expired" && !(r === "kobo_audiobook" && job.lanes.some((l) => l.retailer === "kobo_ebook" && l.summary.skipReason === "expired"))) {
          warn(job, "expired", `Sign-in expired, so ${PROVIDER_LABEL[rd.provider]} was skipped.`, r);
        }
        if (kind === "check" && skipReason === "not_connected") warn(job, "not_connected", `${label} isn't connected, so it was skipped.`, r);
        continue;
      }
      const times = LANE_TIMES[r];
      const anonymous = rd.status === "anonymous";
      const lib = anonymous ? 0 : times.lib;
      const wl = anonymous || !V.WISHLIST_RETAILERS.includes(r) ? 0 : times.wl;
      const match = kind === "sync" ? 0 : times.match;
      const prices = kind === "sync" ? 0 : times.prices;
      let start = kind === "sync" ? times.start * 0.5 : times.start;
      if (r === "kobo_audiobook" && koboEnd !== null) start = koboEnd;
      const libEnd = start + lib;
      const wlEnd = libEnd + wl;
      const matchEnd = wlEnd + match;
      let end = matchEnd + prices;
      if (job.outcome === "warning" && kind === "check" && RETAILER_PROVIDER[r] === "kobo") {
        lane.failAt = r === "kobo_ebook" ? start + 1.5 : start;
        end = lane.failAt;
      }
      if (job.outcome === "warning" && kind === "check" && r === "kindle") lane.shortBy = 18;
      if (r === "kobo_ebook") koboEnd = end;
      lane.t = { start, libEnd, wlEnd, matchEnd, end };
      lane.libCount = lib ? (world.libraries[r]?.length ?? 0) : 0;
      lane.wlCount = wl ? (world.wishlists[r]?.length ?? 0) : 0;
      if (anonymous && kind === "check") warn(job, "chirp_anonymous", "Ownership from Chirp unknown; deals may include books you own there", r);
      planned += rows.filter((x) => x.format === "any" || x.format === RETAILER_FORMAT[r]).length * 0.8;
    }
    job.deepChance = Math.min(0.08, Math.max(0.012, 8 / Math.max(1, planned)));
    job.snap.retailers = job.lanes.map((l) => l.progress);
    return job;
  };

  const syncLibrary = (lane: Lane) => {
    const r = lane.retailer;
    const t = now();
    state.libraries[r] = { count: lane.libCount, firstSeen: state.libraries[r]?.firstSeen ?? t, lastSeen: t };
    const prev = state.librarySync[r];
    state.librarySync[r] = { retailer: r, lastOkAt: t, lastFullOkAt: prev?.lastFullOkAt ?? t, lastAttemptAt: t, lastAttemptOk: true, details: null };
    lane.summary.library = { count: lane.libCount, source: prev ? "incremental" : "full" };
    changed(["library", "tbr", "wishlist"]);
  };
  const syncWishlist = (lane: Lane) => {
    const r = lane.retailer;
    const t = now();
    const prior = new Map((state.wishlists[r] ?? []).map((i) => [matchKey(i), i.firstSeen]));
    state.wishlists[r] = (worldFor(state.seed).wishlists[r] ?? []).map((b) => ({ ...b, firstSeen: prior.get(matchKey(b)) ?? t }));
    const prev = state.wishlistSync[r];
    state.wishlistSync[r] = { retailer: r, lastOkAt: t, lastFullOkAt: t, lastAttemptAt: t, lastAttemptOk: true, details: null };
    lane.summary.wishlist = { count: lane.wlCount, reused: false };
    void prev;
    changed(["wishlist", "tbr"]);
  };

  const priceBook = (job: Job, lane: Lane, row: TbrRow) => {
    const r = lane.retailer;
    let idx = indexOfSeries(row.title, row.authors, r);
    const profile = profileFor(state.seed, row, r, REGION_CURRENCY[state.settings.region]);
    if (idx === undefined) {
      if (!profile.available) {
        lane.summary.unknown++;
        return;
      }
      state.series.push(newSeries(row, r, profile));
      idx = state.series.length - 1;
    }
    const s = state.series[idx];
    const prev = lastPoint(s, state.epoch);
    const price = prev
      ? nextPrice(state.seed, s, CURATED.has(row.mk), job.snap.runId ?? 0, prev.price)
      : initialPrice(state.seed, s, profile, job.deepChance);
    const written = observe(s, state.epoch, now(), price, job.snap.runId ?? 0);
    lane.summary.priced++;
    if (written) job.wrote = true;
    const offer = V.offerOf(state, s, idx, V.ratesDateOf(state));
    if (!offer?.qualifies) return;
    lane.progress.deals++;
    lane.summary.deals++;
    job.seen.add(`${row.ek}\u001f${s.f}`);
    if (written === "new") {
      rev++;
      const card = V.cardFor(d(), row.ek, s.f);
      if (card) {
        const event: EngineEvent = { type: "deal", jobId: job.snap.id, deal: card };
        if (queue) queue.deals.push(event);
        else emit(event);
      }
    }
  };

  const stepLane = (job: Job, lane: Lane) => {
    if (lane.ended || !lane.t) return;
    const t = job.elapsed;
    const { start, libEnd, wlEnd, matchEnd, end } = lane.t;
    const frac = (a: number, b: number) => (b <= a ? 1 : Math.min(1, Math.max(0, (t - a) / (b - a))));
    const p = lane.progress;
    if (lane.failAt !== null && t >= lane.failAt) {
      Object.assign(p, { phase: "failed", note: "Kobo didn't answer this time." });
      Object.assign(lane.summary, { status: "failed", error: { code: "timeout", message: "Kobo didn't answer this time." } });
      if (state.libraries[lane.retailer]) lane.summary.library = { count: state.libraries[lane.retailer]!.count, source: "stored_copy" };
      if (lane.retailer === "kobo_ebook") warn(job, "kobo_timeout", "Kobo didn't answer this time. We'll retry Kobo on the next run.", lane.retailer);
      lane.ended = true;
      return;
    }
    if (t < start) return;
    if (libEnd > start && t < libEnd) {
      Object.assign(p, { phase: "library", done: Math.floor(frac(start, libEnd) * lane.libCount), total: null });
      return;
    }
    if (libEnd > start && !lane.libDone) {
      lane.libDone = true;
      syncLibrary(lane);
    }
    if (wlEnd > libEnd && t < wlEnd) {
      Object.assign(p, { phase: "wishlist", done: Math.floor(frac(libEnd, wlEnd) * lane.wlCount), total: null });
      return;
    }
    if (wlEnd > libEnd && !lane.wlDone) {
      lane.wlDone = true;
      syncWishlist(lane);
    }
    if (job.snap.kind === "sync") {
      Object.assign(p, { phase: "done", done: lane.libCount, total: lane.libCount, note: null });
      lane.ended = true;
      return;
    }
    if (!lane.books) {
      const muted = new Set(state.muted);
      const f = RETAILER_FORMAT[lane.retailer];
      lane.books = d().rows.filter((x) => (x.format === "any" || x.format === f) && !muted.has(x.ek));
      lane.shortBy = Math.min(lane.shortBy, lane.books.length);
    }
    const total = lane.books.length;
    if (t < matchEnd) {
      Object.assign(p, { phase: "match", done: Math.floor(frac(wlEnd, matchEnd) * total), total });
      return;
    }
    const checkable = total - lane.shortBy;
    const target = Math.floor(frac(matchEnd, end) * checkable);
    for (; lane.processed < target; lane.processed++) priceBook(job, lane, lane.books[lane.processed]);
    const busy = lane.shortBy > 0 && frac(matchEnd, end) > 0.4;
    if (t < end) {
      Object.assign(p, { phase: "prices", done: lane.processed, total, note: busy ? "Kindle is busy, so we're going slower to avoid errors." : null });
      return;
    }
    lane.ended = true;
    lane.summary.proxyCalls = Math.ceil(lane.libCount / 200) + Math.ceil(total / 50) + (lane.wlCount ? 1 : 0) + 1;
    if (lane.shortBy > 0) {
      Object.assign(p, { phase: "done", done: lane.processed, total, note: `${RETAILER_LABEL[lane.retailer]} was busy; ${lane.shortBy} books not checked` });
      Object.assign(lane.summary, { status: "partial", skipped: lane.shortBy });
      warn(job, "kindle_busy", `${lane.shortBy} books weren't checked because ${RETAILER_LABEL[lane.retailer]} was busy. We'll try them next time.`, lane.retailer);
    } else {
      Object.assign(p, { phase: "done", done: lane.processed, total, note: null });
    }
  };

  const finish = (job: Job, final: "succeeded" | "failed" | "cancelled", error: string | null) => {
    if (jobTimer) clearTimeout(jobTimer);
    jobTimer = null;
    const t = now();
    for (const lane of job.lanes) {
      if (lane.ended) continue;
      lane.ended = true;
      lane.progress.phase = final === "failed" ? "failed" : "skipped";
      lane.progress.note = final === "cancelled" ? "Cancelled" : null;
      lane.summary.status = final === "failed" ? "failed" : "partial";
    }
    const retailers: Partial<Record<RetailerCode, RetailerRunSummary>> = {};
    for (const lane of job.lanes) retailers[lane.retailer] = lane.summary;
    job.snap.dealsFound = job.seen.size;
    job.snap.summary = {
      retailers, warnings: job.snap.warnings, durationMs: t - job.snap.startedAt,
      proxyCalls: job.lanes.reduce((n, l) => n + l.summary.proxyCalls, 0), dealsFound: job.seen.size, tbrCount: d().rows.length,
    };
    job.snap.status = final;
    const run = state.runs.find((r) => r.id === job.snap.runId);
    if (run) Object.assign(run, { status: final, error, finishedAt: t, updatedAt: t, summary: job.snap.summary });
    active = null;
    lastJob = clone(job.snap);
    changed(job.snap.kind === "check" ? ["runs", "prices", "wishlist", "tbr"] : ["library", "wishlist", "tbr"]);
  };

  /** Advances the job by one step. Returns true when the job has finished. */
  const advance = (job: Job): boolean => {
    if (job.snap.status === "resuming") job.snap.status = "running";
    if (visible) job.elapsed += TICK_S;
    job.ticks++;
    if (job.cancelAt !== null && job.elapsed >= job.cancelAt) {
      finish(job, "cancelled", null);
      return true;
    }
    if (state.proxyDisabled) {
      warn(job, "paused", "Checks are paused for now. Your list is saved.", null);
      finish(job, "failed", "Checks are paused for now. Your list is saved.");
      return true;
    }
    if (job.outcome === "failed" && job.elapsed >= 2) {
      warn(job, "network", "Couldn't reach the relay", null);
      finish(job, "failed", "Couldn't reach the relay");
      return true;
    }
    if (job.cancelAt === null && visible) for (const lane of job.lanes) stepLane(job, lane);
    job.snap.dealsFound = job.seen.size;
    if (job.lanes.every((l) => l.ended) && job.cancelAt === null) {
      finish(job, "succeeded", null);
      return true;
    }
    const run = state.runs.find((r) => r.id === job.snap.runId);
    if (run) run.updatedAt = now();
    if (job.wrote && job.ticks % 4 === 0) {
      job.wrote = false;
      changed(["prices"]);
    } else if (job.ticks % 8 === 0) persist();
    return false;
  };

  const tick = () => {
    jobTimer = null;
    const job = active;
    if (!job) return;
    const q: NonNullable<typeof queue> = { deals: [], topics: new Set(), dirty: false };
    queue = q;
    let done: boolean;
    try {
      done = advance(job);
    } finally {
      queue = null;
    }
    if (q.dirty) persist();
    emit({ type: "job", job: clone(job.snap) });
    for (const event of q.deals) emit(event);
    if (q.topics.size) emit({ type: "data", topics: [...q.topics] });
    if (!done && active === job) schedule();
  };
  const schedule = () => {
    jobTimer = setTimeout(tick, (TICK_S * 1000) / speed);
  };
  const begin = (job: Job) => {
    active = job;
    emit({ type: "job", job: clone(job.snap) });
    schedule();
  };
  const stopAll = () => {
    for (const t of timers) clearTimeout(t);
    timers.clear();
    if (jobTimer) clearTimeout(jobTimer);
    if (koboTimer) clearTimeout(koboTimer);
    jobTimer = koboTimer = null;
    active = null;
  };

  // ---- backup ----------------------------------------------------------------------------------------------------------
  const backupTables = (): Record<BackupTable, { columns: string[]; rows: unknown[][] }> => {
    const dd = d();
    const t = (columns: string[], rows: unknown[][]) => ({ columns, rows });
    const syncRows = (m: SampleState["librarySync"]) =>
      Object.values(m).map((x) => [x!.retailer, x!.lastOkAt, x!.lastFullOkAt, x!.lastAttemptAt, x!.lastAttemptOk, x!.details]);
    const obs: unknown[][] = [];
    for (const s of state.series) {
      for (let i = 0; i < pointCount(s); i++) {
        const p = pointAt(s, i, state.epoch);
        obs.push([s.t, s.a, s.r, s.f, s.c, s.l, p.price, p.at, p.runId, p.hb]);
      }
    }
    const syncCols = ["retailer", "last_ok_at", "last_full_ok_at", "last_attempt_at", "last_attempt_ok", "details"];
    return {
      settings: t(["key", "value"], [["settings", JSON.stringify(state.settings)]]),
      library_export: t(["id", "kind", "display_name", "filename", "imported_at", "total_rows", "to_read_rows"],
        state.exports.map((e) => [e.id, e.kind, e.displayName, e.filename, e.importedAt, e.totalRows, e.toReadRows])),
      wishlist_item: t(["title", "authors", "format", "origin", "first_seen"], [
        ...state.exports.flatMap((e) => e.items.map((i) => [i.title, i.authors, "any", `export:${e.id}`, i.firstSeen])),
        ...Object.entries(state.wishlists).flatMap(([r, xs]) => (xs ?? []).map((i) => [i.title, i.authors, RETAILER_FORMAT[r as RetailerCode], `retailer:${r}`, i.firstSeen])),
      ]),
      wishlist_sync: t(syncCols, syncRows(state.wishlistSync)),
      tbr_book: t(["title", "authors", "format", "is_internal"], dd.rows.map((r) => [r.title, r.authors, r.format, false])),
      book_pref: t(["key", "muted"], state.muted.map((k) => [k, true])),
      price_observation: t(["title", "authors", "retailer", "format", "currency", "list_price", "current_price", "observed_at", "run_id", "is_heartbeat"], obs),
      fx_rate: t(["date", "per_eur"], [[V.ratesDateOf(state), "{}"]]),
      run: t(["id", "started_at", "finished_at", "status", "error", "summary"],
        state.runs.map((r) => [r.id, r.startedAt, r.finishedAt, r.status, r.error, JSON.stringify(r.summary)])),
      unknown_book: t(["title", "authors", "retailer", "format", "marked_at"], []),
      owned_book: t(["title", "authors", "retailer", "format", "first_seen", "last_seen"],
        dd.owned.map((o) => [o.title, o.authors, o.retailer, o.format, o.firstSeen, o.lastSeen])),
      library_sync: t(syncCols, syncRows(state.librarySync)),
    };
  };
  const readBackup = async (file: File): Promise<{ ok: true; json: Record<string, unknown> } | BackupError> => {
    let json: unknown;
    try {
      json = JSON.parse((await readText(file)).text);
    } catch {
      return { ok: false, error: "not_backup" };
    }
    if (!json || typeof json !== "object" || (json as { format?: unknown }).format !== "dog-ear-deals-backup") return { ok: false, error: "not_backup" };
    const o = json as Record<string, unknown>;
    if (typeof o.version !== "number" || o.version > 1) return { ok: false, error: "newer_version" };
    if (!o.tables || typeof o.tables !== "object") return { ok: false, error: "corrupt" };
    return { ok: true, json: o };
  };

  const disconnectAll = (s: SampleState) => {
    for (const p of PROVIDERS) s.connections[p] = { state: "disconnected", label: null, updatedAt: now() };
    s.pending = { amazon: null, kobo: null };
  };

  // ---- the API ---------------------------------------------------------------------------------------------------------
  const api: SampleEngine = {
    async init() {
      if (opts.initError) {
        emit({ type: "fatal", message: opts.initError });
        return status();
      }
      ready = true;
      const running = state.runs.find((r) => r.status === "running");
      if (running && !active) {
        if (now() - running.updatedAt <= RESUME_WINDOW_MS) {
          begin(createJob("check", running.id, [], true));
        } else {
          Object.assign(running, { status: "cancelled", error: "interrupted", finishedAt: running.updatedAt });
          changed(["runs"]);
        }
      }
      if (state.pending.kobo && state.pending.kobo.expiresAt > now() && !koboTimer) startKoboPoll();
      return status();
    },
    async status() {
      return status();
    },
    async subscribe(listener) {
      const id = nextListener++;
      listeners.set(id, listener);
      return id;
    },
    async unsubscribe(id) {
      listeners.delete(id);
    },
    async setVisible(v) {
      visible = v;
    },
    async storageInfo(): Promise<StorageInfo> {
      return { driver, usageBytes: 1_400_000 + JSON.stringify(state).length * 2, quotaBytes: 2 * 1024 ** 3 };
    },
    async about(): Promise<AboutInfo> {
      return { siteVersion: "1.0.3", proxyApiVersion: 1, ratesDate: V.ratesDateOf(state) };
    },

    // settings and onboarding
    async getSettings() {
      return clone(state.settings);
    },
    async updateSettings(patch): Promise<Settings> {
      if (patch.criteria) {
        const errors = validateCriteria(patch.criteria, state.settings.region);
        if (errors.length) throw engineError("invalid_criteria", errors.map((e) => e.message).join("; "));
        state.settings.criteria = clone(patch.criteria);
      }
      if (patch.memberships) state.settings.memberships = { ...state.settings.memberships, ...patch.memberships };
      if (patch.onboarding) state.settings.onboarding = { ...state.settings.onboarding, ...patch.onboarding, updatedAt: now() };
      changed(patch.criteria || patch.memberships ? ["settings", "prices"] : ["settings"]);
      return clone(state.settings);
    },
    async previewStructuralChange(patch): Promise<StructuralChangePreview> {
      const region = patch.region ?? state.settings.region;
      const tracked = patch.trackedRetailers ?? state.settings.trackedRetailers;
      const regionChanged = region !== state.settings.region;
      return {
        untracked: tracked.filter((r) => !RETAILER_REGIONS[r].includes(region)),
        amazonReconnect: regionChanged && state.connections.amazon.state !== "disconnected",
        criteria: regionChanged ? rebaseCriteria(state.settings.criteria, region) : clone(state.settings.criteria),
      };
    },
    async saveStructuralSettings(patch: StructuralSettingsPatch): Promise<Settings> {
      const preview = await api.previewStructuralChange(patch);
      const region = patch.region ?? state.settings.region;
      const tracked = (patch.trackedRetailers ?? state.settings.trackedRetailers).filter((r) => !preview.untracked.includes(r));
      state.settings = { ...state.settings, region, trackedRetailers: RETAILERS.filter((r) => tracked.includes(r)).sort((a, b) => tracked.indexOf(a) - tracked.indexOf(b)), criteria: preview.criteria };
      if (preview.amazonReconnect) {
        state.connections.amazon = { state: "disconnected", label: null, updatedAt: now() };
        state.pending.amazon = null;
      }
      changed(["settings", "connections", "tbr", "wishlist", "prices", "library"]);
      return clone(state.settings);
    },

    // library exports
    async listExports() {
      return V.exportViews(state, d());
    },
    async previewExport(file): Promise<ExportPreview> {
      const { name, text } = await readText(file);
      const result = parseExport(text);
      if (!result.ok) return result.missingColumns ? { ok: false, error: result.error, missingColumns: result.missingColumns } : { ok: false, error: result.error };
      const parsed = result.parsed;
      const previewId = `preview-${++previewSeq}`;
      previews.set(previewId, { parsed, filename: name, expiresAt: now() + 10 * 60_000 });
      const taken = state.exports.map((e) => e.displayName);
      const sameKindIds = new Set(state.exports.filter((e) => e.kind === parsed.kind).map((e) => e.id));
      return {
        ok: true, previewId, kind: parsed.kind, filename: name,
        suggestedName: defaultExportName(parsed.kind, taken, sameKindIds.size),
        totalRows: parsed.totalRows, toReadRows: parsed.toRead.length, sample: parsed.toRead.slice(0, 5),
        sameKind: V.exportViews(state, d()).filter((e) => sameKindIds.has(e.id)),
      };
    },
    /** Adds a new export, even when one of the same kind exists. `replace` swaps that export's books instead. */
    async commitExport(previewId, choice?: ImportChoice): Promise<ImportResult> {
      const p = previews.get(previewId);
      if (!p || p.expiresAt < now()) {
        previews.delete(previewId);
        return { ok: false, error: "preview_expired" };
      }
      let id: number;
      let diff = null;
      if (choice?.mode === "replace") {
        const e = state.exports.find((x) => x.id === choice.exportId);
        if (!e) return { ok: false, error: "not_found" };
        diff = replaceExport(e, p.parsed, p.filename);
        id = e.id;
      } else {
        id = addExport(p.parsed, p.filename).id;
      }
      previews.delete(previewId);
      changed(["exports", "wishlist", "tbr"]);
      return { ok: true, export: exportView(id), diff, totals: totals() };
    },
    async updateExport(exportId, file) {
      const e = state.exports.find((x) => x.id === exportId);
      if (!e) return { ok: false, error: "not_found" } as const;
      const { name, text } = await readText(file);
      const result = parseExport(text);
      if (!result.ok) return { ok: false, error: result.error as ParseExportError };
      if (result.parsed.kind !== e.kind) return { ok: false, error: "kind_mismatch" } as const;
      const diff = replaceExport(e, result.parsed, name);
      changed(["exports", "wishlist", "tbr"]);
      return { ok: true, export: exportView(e.id), diff, totals: totals() };
    },
    async renameExport(exportId, displayName) {
      const e = state.exports.find((x) => x.id === exportId);
      if (!e) throw engineError("not_found");
      const name = displayName.trim();
      if (name.length < 1 || name.length > 60) throw engineError("invalid_name", "A list name needs 1 to 60 characters.");
      e.displayName = name;
      changed(["exports", "wishlist"]);
      return exportView(e.id);
    },
    async previewRemoveExport(exportId) {
      const e = state.exports.find((x) => x.id === exportId);
      return V.removalPreview(d(), exportId, e?.items ?? []);
    },
    async removeExport(exportId) {
      state.exports = state.exports.filter((e) => e.id !== exportId);
      changed(["exports", "wishlist", "tbr"]);
      return totals();
    },

    // connections and sign-in
    async listConnections() {
      return PROVIDERS.map(connectionView);
    },
    async amazonBegin() {
      const t = now();
      const expiresAt = t + AMAZON_PENDING_TTL_MS;
      state.pending.amazon = { createdAt: t, expiresAt };
      const serial = (rngFor(seed, "serial", t)() * 2 ** 48).toString(16).toUpperCase().padStart(12, "0");
      changed(["connections"]);
      emit({ type: "signin", provider: "amazon", state: "waiting", message: null });
      const url = "https://www.amazon.com/ap/signin?openid.return_to=https%3A%2F%2Fwww.amazon.com%2Fap%2Fmaplanding" +
        "&openid.oa2.response_type=code&openid.oa2.code_challenge_method=S256" +
        `&openid.oa2.client_id=device%3A${serial}&openid.assoc_handle=amzn_audible_ios_us&pageId=amzn_audible_ios`;
      return { url, expiresAt };
    },
    async amazonComplete(text) {
      if (state.proxyDisabled) return signinFail("amazon", "disabled", "Sign-in is paused for now. Try again later.");
      const pending = state.pending.amazon;
      if (!pending || pending.expiresAt < now()) {
        state.pending.amazon = null;
        return signinFail("amazon", "expired", "That sign-in timed out. Start again; it takes about a minute.");
      }
      if (!text.includes("openid.oa2.authorization_code")) {
        return { ok: false, error: "wrong_url", message: "That's not the 'Page not found' address yet. Copy that page's address, then tap Continue again." };
      }
      await wait(1500);
      if ((signInOutcome.amazon ?? "ok") !== "ok") return signinFail("amazon", "unavailable", "Amazon isn't answering right now. Try again in a minute.");
      return connect("amazon", "Amazon account");
    },
    async signInChirp(c) {
      return passwordSignIn("chirp", c.email, c.password);
    },
    async signInLibro(c) {
      return passwordSignIn("librofm", c.username, c.password);
    },
    async koboBegin() {
      if (state.proxyDisabled) return { ok: false, error: "disabled", message: "Sign-in is paused for now. Try again later." } as const;
      if ((signInOutcome.kobo ?? "ok") === "unavailable") {
        return { ok: false, error: "unavailable", message: "Kobo isn't answering right now. Try later from Settings." } as const;
      }
      const t = now();
      const r = rngFor(seed, "kobo", t);
      const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      const code = Array.from({ length: 6 }, () => alphabet[Math.floor(r() * alphabet.length)]).join("");
      const pending = { code, activationUrl: "https://www.kobo.com/activate", createdAt: t, expiresAt: t + KOBO_POLL_TIMEOUT_MS };
      state.pending.kobo = pending;
      changed(["connections"]);
      emit({ type: "signin", provider: "kobo", state: "waiting", message: null });
      startKoboPoll();
      return { ok: true, code, activationUrl: pending.activationUrl, expiresAt: pending.expiresAt } as const;
    },
    async cancelSignIn(provider) {
      if (provider === "kobo") {
        if (koboTimer) clearTimeout(koboTimer);
        koboTimer = null;
      }
      state.pending[provider] = null;
      changed(["connections"]);
      emit({ type: "signin", provider, state: "cancelled", message: null });
    },
    async disconnect(provider) {
      state.connections[provider] = { state: "disconnected", label: null, updatedAt: now() };
      if (provider === "amazon" || provider === "kobo") state.pending[provider] = null;
      changed(["connections"]);
    },

    // jobs
    async getRunGate() {
      return gate();
    },
    async startCheck(o): Promise<StartResult> {
      const g = gate(o.skip);
      // Like the real engine: a retry of only the stores that failed in the last check may run during the cooldown.
      if (g.state === "nothing_to_check") return { ok: false, reason: g.state, nothingToCheck: g.nothingToCheck ?? "no_store" };
      if (g.state !== "ready" && !(g.state === "cooldown" && retriesFailedOnly(g, o.skip))) return { ok: false, reason: g.state };
      const t = now();
      const run: Run = { id: state.nextRunId++, startedAt: t, updatedAt: t, finishedAt: null, status: "running", error: null, summary: null, resume: null };
      state.runs.push(run);
      const job = createJob("check", run.id, o.skip, false);
      changed(["runs"]);
      begin(job);
      return { ok: true, jobId: job.snap.id };
    },
    async syncNow(): Promise<StartResult> {
      if (state.proxyDisabled) return { ok: false, reason: "paused" };
      if (active) return { ok: false, reason: "busy" };
      if (!readiness().some((r) => r.tracked && r.status === "ready")) return { ok: false, reason: "nothing_to_check", nothingToCheck: "no_store" };
      const job = createJob("sync", null, [], false);
      begin(job);
      return { ok: true, jobId: job.snap.id };
    },
    async cancelJob() {
      if (!active || active.cancelAt !== null) return;
      active.snap.status = "cancelling";
      active.cancelAt = active.elapsed + 0.75;
      emit({ type: "job", job: clone(active.snap) });
    },
    async getJob() {
      return active ? clone(active.snap) : lastJob;
    },

    // queries
    async deals(q) {
      return V.deals(d(), q);
    },
    async wishlist(q) {
      return V.wishlist(state, d(), q);
    },
    async tbrTotals() {
      return totals();
    },
    async library(q) {
      return V.library(d(), q);
    },
    async librarySummary() {
      return V.librarySummary(state, d());
    },
    async wishlistSyncStatus() {
      return V.wishlistSyncStatus(state);
    },
    async book(key, o) {
      return V.book(state, d(), key, o, now());
    },
    async setMuted(key, muted) {
      const k = exactKey(key);
      state.muted = state.muted.filter((x) => x !== k);
      if (muted) state.muted.push(k);
      changed(["prefs", "wishlist", "tbr"]);
    },
    async runs(w) {
      const sorted = state.runs.slice().sort((a, b) => b.startedAt - a.startedAt).map(({ resume: _r, ...run }) => (void _r, run));
      return { items: clone(sorted.slice(w.offset, w.offset + Math.min(500, w.limit))), total: sorted.length, offset: w.offset };
    },
    async run(id) {
      const r = state.runs.find((x) => x.id === id);
      if (!r) return null;
      const { resume: _r, ...run } = r;
      void _r;
      return clone(run);
    },

    // backup and data
    async exportBackup() {
      const t = now();
      const snapshot = clone(state);
      disconnectAll(snapshot);
      const file = { format: "dog-ear-deals-backup", version: 1, schemaVersion: 1, exportedAt: t, tables: backupTables(), sample: snapshot };
      state.lastBackupAt = t;
      persist();
      return { filename: `dog-ear-deals-backup-${new Date(t).toISOString().slice(0, 10)}.json`, blob: new Blob([JSON.stringify(file)], { type: "application/json" }) };
    },
    async previewBackup(file): Promise<BackupPreview | BackupError> {
      const read = await readBackup(file);
      if (!read.ok) return read;
      const tables = read.json.tables as Record<string, { rows?: unknown[] }>;
      const names: BackupTable[] = ["settings", "library_export", "wishlist_item", "wishlist_sync", "tbr_book", "book_pref",
        "price_observation", "fx_rate", "run", "unknown_book", "owned_book", "library_sync"];
      if (names.some((n) => !Array.isArray(tables[n]?.rows))) return { ok: false, error: "corrupt" };
      const counts = Object.fromEntries(names.map((n) => [n, tables[n].rows!.length])) as Record<BackupTable, number>;
      return { ok: true, exportedAt: Number(read.json.exportedAt) || 0, counts };
    },
    async restoreBackup(file) {
      const read = await readBackup(file);
      if (!read.ok) throw engineError(read.error === "not_backup" || read.error === "newer_version" ? read.error : "corrupt");
      const sample = read.json.sample as SampleState | undefined;
      if (!sample || sample.v !== 1 || !Array.isArray(sample.series)) throw engineError("corrupt", "not a sample-app backup");
      stopAll();
      state = clone(sample);
      disconnectAll(state);
      for (const r of state.runs) if (r.status === "running") Object.assign(r, { status: "cancelled", error: "interrupted", finishedAt: r.updatedAt });
      previews.clear();
      changed(ALL_TOPICS);
    },
    async deleteAllData() {
      stopAll();
      state = freshState(seed, now());
      lastJob = null;
      previews.clear();
      changed(ALL_TOPICS);
    },

    sample: {
      storageKey: STORAGE_KEY,
      setPaused(paused) {
        state.proxyDisabled = paused;
        persist();
        emit({ type: "proxy", disabled: paused });
      },
      setRunOutcome(outcome) {
        runOutcome = outcome;
      },
      setSignInOutcome(provider, outcome) {
        signInOutcome[provider] = outcome;
      },
      setCooldown(enabled) {
        cooldown = enabled;
        emit({ type: "data", topics: ["runs"] });
      },
      setConnectionState(provider, s) {
        state.connections[provider] = { ...state.connections[provider], state: s, updatedAt: now() };
        changed(["connections"]);
      },
      reset(preset) {
        stopAll();
        const wasPaused = state.proxyDisabled;
        state = build(preset);
        lastJob = null;
        previews.clear();
        changed(ALL_TOPICS);
        if (wasPaused) emit({ type: "proxy", disabled: false });
      },
      dispose() {
        stopAll();
        listeners.clear();
      },
    },
  };
  return api;
}
