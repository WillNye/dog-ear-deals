import type { OpCall, OpOutcome, RunOp } from "../ops/types";
import { anySignal } from "../signals";

/**
 * A job's guard against a relay it can't reach (an offline device, a blocked request, the kill switch's WAF block,
 * which the browser reports as a network error). Wraps the job's scheduled runOp.
 *
 * Until some op of the job reaches the relay, the first op that ends `unreachable` (its transport resumes and the
 * scheduler's retries all got no answer) stops the job: that op, every op still in flight (aborted) and every later
 * one end non-retryable with `relay_unreachable`, or `offline` when the browser says it has no network. A WAF block
 * (the kill switch, the per-IP rate limit) looks the same to fetch, because its response carries no CORS headers, so
 * when the browser is online the guard asks the relay once more with `probe` (a no-cors request, which resolves for
 * any HTTP answer): an answer means the relay turned us away (`relay_refused`), none means `relay_unreachable`. The
 * probe runs once however many ops fail together, is bounded by `probeTimeoutMs` and the caller's cancel, and a
 * probe that fails, times out or is missing counts as unreachable. All of these are FATAL_CODES, so each step's throwIfFatal ends the job with that error, as the kill switch does, instead of each
 * remaining op grinding through its own retries.
 *
 * An op reaches the relay when it succeeds or fails with any code the relay reported. Once one has, an `unreachable`
 * op is an ordinary failure of that op, handled like any other.
 *
 * Turnstile: an op whose session couldn't be had because no Turnstile token could (`challenge_failed`: a blocked
 * script, a dismissed challenge) fails on its own the first time; the job's CHALLENGE_ATTEMPTS-th such op stops the
 * job the same way, with `verification_failed`, so the challenge is not asked for again and again. Ops in flight
 * share one renewal, so the person is asked at most CHALLENGE_ATTEMPTS times per job.
 */
type StopCode = "relay_unreachable" | "relay_refused" | "offline" | "verification_failed";

/** How long the relay probe may take before the relay counts as unreachable. */
export const RELAY_PROBE_TIMEOUT_MS = 5_000;

/** Turnstile failures a job takes before it stops. */
export const CHALLENGE_ATTEMPTS = 2;

export interface RelayGuardOptions {
  online(): boolean;
  /** Resolves true when the relay answers at all, whatever the status; false or a rejection when nothing does. */
  probe?(signal: AbortSignal): Promise<boolean>;
  probeTimeoutMs?: number;
}

export function guardRelay(inner: RunOp, o: RelayGuardOptions): RunOp {
  const stop = new AbortController();
  let reached = false;
  let challengeFailures = 0;
  let stopped: StopCode | null = null;
  const halt = (code: StopCode): void => {
    stopped = code;
    stop.abort();
  };
  let probing: Promise<boolean | null> | null = null;
  /** Whether the relay answered the probe; null when the probe was cancelled (the job's stop or `signal`). */
  const probeRelay = (signal: AbortSignal | undefined): Promise<boolean | null> => {
    const cancel = new AbortController();
    const timer = setTimeout(() => cancel.abort(), o.probeTimeoutMs ?? RELAY_PROBE_TIMEOUT_MS);
    const guard = signal ? anySignal([signal, cancel.signal]) : cancel.signal;
    const ended = new Promise<false>((resolve) => guard.addEventListener("abort", () => resolve(false), { once: true }));
    const asked = (o.probe ? o.probe(guard) : Promise.resolve(false)).catch(() => false);
    return Promise.race([asked, ended]).finally(() => clearTimeout(timer)).then((answered) =>
      signal?.aborted ? null : answered);
  };
  const halted = (call: OpCall, code: StopCode): OpOutcome =>
    ({ ok: false, code, retryable: false, cursor: call.cursor ?? null, items: 0, warnings: [] });

  return async (call, h) => {
    if (stopped) return halted(call, stopped);
    const signal = call.signal ? anySignal([call.signal, stop.signal]) : stop.signal;
    const out = await inner({ ...call, signal }, h);
    // The caller's own cancel keeps its outcome; any other op that ended after the stop reports the stop.
    if (stopped) return call.signal?.aborted ? out : halted(call, stopped);
    if (out.ok) {
      reached = true;
      return out;
    }
    if (out.code === "challenge_failed") {
      if (++challengeFailures < CHALLENGE_ATTEMPTS) return out;
      halt("verification_failed");
      return halted(call, "verification_failed");
    }
    if (out.code === "unreachable") {
      if (reached) return out;
      let code: StopCode = "offline";
      if (o.online()) {
        // Ops failing together share one probe (the first one's cancel also cancels it; then the next one asks again).
        let answered: boolean | null = null;
        while (answered === null) {
          if (call.signal?.aborted) return out;
          const mine = (probing ??= probeRelay(call.signal).finally(() => { probing = null; }));
          answered = await mine;
          if (stopped) return call.signal?.aborted ? out : halted(call, stopped);
          if (reached) return out;
        }
        code = answered ? "relay_refused" : "relay_unreachable";
      }
      halt(code);
      return halted(call, code);
    }
    if (out.code !== "aborted" && out.code !== "not_connected") reached = true;
    return out;
  };
}
