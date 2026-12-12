import type { BookKey, DealCard, ProviderCode, RetailerCode } from "../../core";
import type { Database } from "../../db";
import { aParsedExport } from "../../db/testing/builders";
import type { DataTopic, EngineEvent, RetailerProgress } from "../api";
import type { EventSink, ServiceEnv } from "../env";
import type { OpName } from "../ops/catalog";
import type { OpCall, OpErrorCode, OpHandlers, OpOutcome, OpWarning, RunOp } from "../ops/types";
import { newRunState, type ProgressSink, type RunContext } from "../pipeline/context";
import { RunLedger } from "../pipeline/ledger";

/** 2026-12-11T12:00:00Z */
export const T0 = 1_796_990_400_000;

export function fixedClock(start: number = T0): { now(): number; advance(ms: number): void } {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

export type ScriptedOp = {
  items?: Record<string, unknown>[]; tokens?: [ProviderCode, Record<string, unknown>][];
  checkpoints?: string[]; outcome?: Partial<OpOutcome>;
  /** States of `done` + `more` lines the transport continued past, played through h.continuation after the items. */
  continuations?: Record<string, unknown>[];
} | ((call: OpCall) => ScriptedOp);

type ScriptedStep = Exclude<ScriptedOp, (call: OpCall) => ScriptedOp>;

function unscripted(): OpOutcome {
  return { ok: false, code: "unknown_op", retryable: false, cursor: null, items: 0, warnings: [] };
}

/**
 * A RunOp that plays a script instead of a transport. One entry per op, or an array consumed per call (the last entry
 * repeats); a function entry is called with the call. Unscripted op → `{ ok: false, code: "unknown_op" }`.
 * Plays tokens via h.tokens, then each item via h.item (awaited) with h.progress(i + 1, null), then checkpoints, then
 * continuations via h.continuation, then returns `{ ok: true, cursor: last checkpoint ?? null, items, warnings: [] }` merged
 * with `outcome`. `calls` records every call (the call object itself, not a copy), in order. Like the proxy's `done`
 * line, a success carries `state` and `retryAfterMs` only when scripted: unscripted, each is absent, not null.
 *
 * Items are fed to `h.item` as given, so script them in the wire shape decode.ts reads (Plan 2's contracts).
 *
 * Outcome merging: `ok: false`, or a `code` without `ok`, makes a failure; its `code` defaults to "upstream_error" and
 * `retryable` to false. Only the fields of the chosen variant are kept, so a failure never carries `state`.
 *
 * Limits, on purpose:
 * - **It ignores `call.signal`.** Production's runOp returns `{ ok: false, code: "aborted" }` for an aborted call;
 *   this one plays the script anyway. A cancellation test either checks that the step stops on `ctx.signal` itself,
 *   or scripts `outcome: { ok: false, code: "aborted", retryable: false }`.
 * - **Checkpoints play after all items,** not interleaved. To test "items after the last checkpoint" (the ones a
 *   resume redelivers), use a function entry that returns different items per `call.cursor`.
 */
export function scriptedRunOp(script: Partial<Record<OpName, ScriptedOp | ScriptedOp[]>>): RunOp & { calls: OpCall[] } {
  const calls: OpCall[] = [];
  const counts = new Map<OpName, number>();
  const run = async (call: OpCall, h: OpHandlers = {}): Promise<OpOutcome> => {
    calls.push(call);
    const index = counts.get(call.op) ?? 0;
    counts.set(call.op, index + 1);
    const entry = script[call.op];
    let step: ScriptedOp | undefined = Array.isArray(entry) ? entry[Math.min(index, entry.length - 1)] : entry;
    while (typeof step === "function") step = step(call);
    if (!step) return unscripted();
    return play(step, h);
  };
  return Object.assign(run, { calls });
}

async function play(s: ScriptedStep, h: OpHandlers): Promise<OpOutcome> {
  for (const [provider, tokens] of s.tokens ?? []) await h.tokens?.(provider, tokens);
  const items = s.items ?? [];
  for (let i = 0; i < items.length; i++) {
    await h.item?.(items[i]);
    h.progress?.(i + 1, null);
  }
  const checkpoints = s.checkpoints ?? [];
  for (const c of checkpoints) h.checkpoint?.(c);
  for (const state of s.continuations ?? []) h.continuation?.(state);
  const out: Partial<OpOutcome> = s.outcome ?? {};
  const o = out as Partial<{ code: OpErrorCode; retryable: boolean; state: Record<string, unknown> | null;
    retryAfterMs: number | null; cursor: string | null; items: number; warnings: OpWarning[] }>;
  const base = {
    cursor: o.cursor !== undefined ? o.cursor : checkpoints.at(-1) ?? null,
    items: o.items ?? items.length,
    warnings: o.warnings ?? [],
  };
  if (out.ok === false || (out.ok === undefined && o.code !== undefined)) {
    return { ok: false, code: o.code ?? "upstream_error", retryable: o.retryable ?? false, ...base };
  }
  return {
    ok: true, ...(o.state !== undefined ? { state: o.state } : {}), ...(o.retryAfterMs !== undefined ? { retryAfterMs: o.retryAfterMs } : {}),
    ...base,
  };
}

/**
 * A ProgressSink that collects deal cards and keeps, per retailer, **only the merged result** of its patches (later
 * fields win). It doesn't keep the sequence, so it can't show the per-book `done`/`total` stream of decision 4: a
 * test that needs the sequence passes its own ProgressSink.
 */
export function recordingProgress(): ProgressSink & { byRetailer: Map<RetailerCode, Partial<RetailerProgress>>; deals: DealCard[] } {
  const byRetailer = new Map<RetailerCode, Partial<RetailerProgress>>();
  const deals: DealCard[] = [];
  return {
    byRetailer,
    deals,
    retailer(r, patch) { byRetailer.set(r, { ...byRetailer.get(r), ...patch }); },
    deal(card) { deals.push(card); },
  };
}

/**
 * An EventSink that records every event, in order. **`data(...topics)` also records a `{ type: "data", topics }`
 * event**, so a test that compares the whole `events` list must include those (or filter them out). `topics()` lists
 * the topics passed to `data()` so far, **each once**, in first-seen order: it can't show that a topic was sent twice.
 */
export function recordingEvents(): EventSink & { events: EngineEvent[]; topics(): DataTopic[] } {
  const events: EngineEvent[] = [];
  const seen: DataTopic[] = [];
  return {
    events,
    emit(e) { events.push(e); },
    data(...topics) {
      events.push({ type: "data", topics });
      for (const t of topics) if (!seen.includes(t)) seen.push(t);
    },
    topics: () => [...seen],
  };
}

/**
 * A RunContext over a real Database. Like production, `runOp` is counted: it is `ledger.counting(o.runOp ??
 * scriptedRunOp({}))`, so `ledger.summary()` shows proxy calls and steps must never wrap it again. The wrapper keeps
 * the inner runOp's `calls`, so `(ctx.runOp as ReturnType<typeof scriptedRunOp>).calls` still works (or keep your
 * own reference to the scriptedRunOp). Other defaults: the T0 clock (`now` is fixed), a fresh signal, `settings` read
 * from the db, recordingProgress(), a RunLedger on `now`, state newRunState("job-1", []), a no-op persist, runId null.
 */
export function makeRunContext(db: Database, o: Partial<RunContext> = {}): RunContext {
  const now = o.now ?? (() => T0);
  const ledger = o.ledger ?? new RunLedger({ now });
  const inner = o.runOp ?? scriptedRunOp({});
  const calls = (inner as Partial<{ calls: OpCall[] }>).calls;
  const runOp = calls ? Object.assign(ledger.counting(inner), { calls }) : ledger.counting(inner);
  return {
    db,
    runOp,
    now,
    signal: o.signal ?? new AbortController().signal,
    settings: o.settings ?? db.settings.get(),
    progress: o.progress ?? recordingProgress(),
    ledger,
    state: o.state ?? newRunState("job-1", []),
    persist: o.persist ?? (() => {}),
    runId: o.runId ?? null,
  };
}

/**
 * A ServiceEnv over a real Database. `events` is always a recordingEvents(); a passed-in sink also receives every
 * event. Other defaults: scriptedRunOp({}), jobs that are never busy, and a clock that starts at T0 and that the
 * default `sleep` moves on: `sleep(ms)` advances it by `ms` (unless the signal has aborted) and resolves on the next
 * microtask. So deadline loops (Kobo polling, retries) end instead of spinning forever. Pass `now` and `sleep`
 * together (for example from one fixedClock) to control time yourself: a custom `now` isn't moved by the default
 * `sleep`.
 */
export function makeServiceEnv(db: Database, o: Partial<ServiceEnv> = {}): ServiceEnv & { events: ReturnType<typeof recordingEvents> } {
  const events = recordingEvents();
  const forward = o.events;
  if (forward) {
    const { emit, data } = events;
    events.emit = (e) => { emit(e); forward.emit(e); };
    events.data = (...topics) => { data(...topics); forward.data(...topics); };
  }
  const clock = fixedClock();
  return {
    db: o.db ?? (() => db),
    events,
    now: o.now ?? clock.now,
    sleep: o.sleep ?? (async (ms: number, signal?: AbortSignal) => {
      if (!signal?.aborted) clock.advance(ms);
      await Promise.resolve();
    }),
    runOp: o.runOp ?? scriptedRunOp({}),
    jobs: o.jobs ?? { busy: () => false, cancel: async () => {} },
  };
}

/** Adds one StoryGraph export with these books as to-read rows and rebuilds the TBR at `now`. */
export function seedTbr(db: Database, books: readonly BookKey[], now: number = T0): void {
  db.exports.add(aParsedExport({ kind: "storygraph", toRead: books.map((b) => ({ title: b.title, authors: b.authors })) }),
    { filename: "seed.csv", displayName: "StoryGraph" }, now);
  db.maintenance.rebuildTbr(now);
}
