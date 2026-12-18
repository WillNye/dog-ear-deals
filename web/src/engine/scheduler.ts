import { KINDLE_PACING, MAX_OPS_IN_FLIGHT, MAX_OPS_PER_RETAILER } from "../core";
import type { RetailerCode } from "../core";
import { OPS } from "./ops/catalog";
import type { OpCall, OpHandlers, OpOutcome, RunOp } from "./ops/types";

export const MAX_OP_RETRIES = 2;
/** Lanes that keep an adaptive delay between attempts. */
export const PACED: readonly RetailerCode[] = ["kindle", "audible"];

export interface Visibility {
  readonly visible: boolean;
  readonly hiddenSince: number | null;
  set(visible: boolean): void;
  whenVisible(signal?: AbortSignal): Promise<void>;
}

export function createVisibility(now: () => number): Visibility {
  let visible = true;
  let hiddenSince: number | null = null;
  let waiters: (() => void)[] = [];
  return {
    get visible() { return visible; },
    get hiddenSince() { return hiddenSince; },
    set(v: boolean) {
      if (v === visible) return;
      visible = v;
      hiddenSince = v ? null : now();
      if (v) {
        const w = waiters;
        waiters = [];
        for (const f of w) f();
      }
    },
    whenVisible(signal?: AbortSignal): Promise<void> {
      if (visible || signal?.aborted) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const done = (): void => {
          signal?.removeEventListener("abort", done);
          waiters = waiters.filter((f) => f !== done);
          resolve();
        };
        waiters.push(done);
        signal?.addEventListener("abort", done, { once: true });
      });
    },
  };
}

interface Lane { delayMs: number; nextAt: number }
interface Waiter { call: OpCall; lane: string; kobo: boolean; start(): void }

const ABORTED: OpOutcome = { ok: false, code: "aborted", retryable: false, cursor: null, items: 0, warnings: [] };

/** One scheduler per job: pacing and give-up state are per instance. */
export function createScheduler(
  runOp: RunOp,
  o: { sleep(ms: number, signal?: AbortSignal): Promise<void>; now(): number; visibility: Visibility },
): RunOp {
  const lanes = new Map<string, Lane>();
  const inFlightByLane = new Map<string, number>();
  let inFlight = 0;
  let koboInFlight = 0;
  let kindleGaveUp = false;
  let queue: Waiter[] = [];

  const laneOf = (call: OpCall): string => call.retailer ?? call.op;
  const isKobo = (call: OpCall): boolean => OPS[call.op].provider === "kobo";
  const laneState = (key: string): Lane => {
    let l = lanes.get(key);
    if (!l) { l = { delayMs: KINDLE_PACING.startMs, nextAt: 0 }; lanes.set(key, l); }
    return l;
  };

  function pump(): void {
    // FIFO, but a waiter blocked by its own lane or the kobo rule doesn't block later ones.
    for (const w of [...queue]) {
      if (inFlight >= MAX_OPS_IN_FLIGHT) return;
      if ((inFlightByLane.get(w.lane) ?? 0) >= MAX_OPS_PER_RETAILER) continue;
      if (w.kobo && koboInFlight >= 1) continue;
      queue = queue.filter((x) => x !== w);
      inFlight++;
      inFlightByLane.set(w.lane, (inFlightByLane.get(w.lane) ?? 0) + 1);
      if (w.kobo) koboInFlight++;
      w.start();
    }
  }

  function release(w: Pick<Waiter, "lane" | "kobo">): void {
    inFlight--;
    inFlightByLane.set(w.lane, (inFlightByLane.get(w.lane) ?? 1) - 1);
    if (w.kobo) koboInFlight--;
    pump();
  }

  const gaveUpOutcome = (call: OpCall): OpOutcome =>
    ({ ok: false, code: "throttled", retryable: false, cursor: call.cursor ?? null, items: 0, warnings: [] });

  async function attempts(call: OpCall, h: OpHandlers | undefined): Promise<OpOutcome> {
    const { signal } = call;
    const key = laneOf(call);
    const paced = call.retailer !== null && PACED.includes(call.retailer);
    let cur = call;
    let throttledAttempts = 0;
    let retries = 0;
    for (;;) {
      await o.visibility.whenVisible(signal);
      if (signal?.aborted) return ABORTED;
      if (call.retailer === "kindle" && kindleGaveUp) return gaveUpOutcome(cur);
      let lane: Lane | null = null;
      if (paced) {
        lane = laneState(key);
        const wait = Math.max(0, lane.nextAt - o.now());
        if (wait > 0) await o.sleep(wait, signal);
        if (signal?.aborted) return ABORTED;
        lane.nextAt = o.now() + lane.delayMs;
      }
      const out = await runOp(cur, h);
      if (out.ok) {
        if (lane) {
          lane.delayMs = Math.max(KINDLE_PACING.startMs, Math.round(lane.delayMs * KINDLE_PACING.successFactor));
          // Only a real number moves the lane on: an absent or NaN value would make nextAt NaN and skip all pacing.
          const after = out.retryAfterMs;
          if (typeof after === "number" && Number.isFinite(after)) lane.nextAt = Math.max(lane.nextAt, o.now() + after);
        }
        return out;
      }
      if (out.code === "aborted" || out.code === "rate_limited" || !out.retryable) return out;
      cur = { ...cur, cursor: out.cursor ?? cur.cursor };
      if (out.code === "throttled" && lane) {
        lane.delayMs = Math.min(lane.delayMs * 2, KINDLE_PACING.maxMs);
        if (++throttledAttempts >= KINDLE_PACING.attempts) {
          if (call.retailer === "kindle") { kindleGaveUp = true; return { ...out, retryable: false }; }
          return out;
        }
        continue;
      }
      if (out.code === "throttled") return out;
      if (++retries > MAX_OP_RETRIES) return out;
      await o.sleep(1000 * retries, signal);
    }
  }

  return (call, h) => {
    if (call.signal?.aborted) return Promise.resolve(ABORTED);
    if (call.retailer === "kindle" && kindleGaveUp) return Promise.resolve(gaveUpOutcome(call));
    return new Promise<OpOutcome>((resolve, reject) => {
      const onAbort = (): void => {
        queue = queue.filter((x) => x !== w);
        resolve(ABORTED);
      };
      const w: Waiter = {
        call, lane: laneOf(call), kobo: isKobo(call),
        start() {
          call.signal?.removeEventListener("abort", onAbort);
          attempts(call, h)
            .then(resolve, (e: unknown) => (call.signal?.aborted ? resolve(ABORTED) : reject(e)))
            .finally(() => release(w));
        },
      };
      call.signal?.addEventListener("abort", onAbort, { once: true });
      queue.push(w);
      pump();
    });
  };
}
