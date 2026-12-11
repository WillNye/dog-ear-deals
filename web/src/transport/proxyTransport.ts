import type { ErrorLine, OpRequest, StreamLine } from "../schema/generated";
import { sha256Hex } from "./contentHash";
import { parseNdjson } from "./ndjson";
import { SessionError, type SessionManager } from "./session";

/** Things the transport handles internally, reported for diagnostics (the lab's tallies). */
export type TransportEvent = { type: "heartbeat" } | { type: "resume"; attempt: number };

export interface OpOptions {
  signal?: AbortSignal;
  /** Called for each heartbeat line (which is not yielded) and before each resume attempt. */
  onEvent?: (e: TransportEvent) => void;
}

export interface Transport {
  op(req: OpRequest, opts?: OpOptions): AsyncIterable<StreamLine>;
}

export interface ProxyTransportOptions {
  proxyUrl: string;
  sessions: SessionManager;
  fetch?: typeof fetch;
  maxResumes?: number;
  /** Delay before resume attempt n is `backoffMs * n`. Default 500. */
  backoffMs?: number;
  /** Injectable for tests. Must resolve early if `signal` aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

function dropBody(res: Response): void {
  res.body?.cancel().catch(() => undefined);
}

function sessionFailureLine(e: unknown): ErrorLine | null {
  if (e instanceof SessionError && e.code === "disabled") return errorLine("disabled", false);
  if (e instanceof SessionError && e.code === "session_invalid") return errorLine("session_invalid", false);
  return null; // unavailable or unexpected: transient, resume-eligible
}

function errorLine(code: ErrorLine["code"], retryable: boolean): ErrorLine {
  return { type: "error", code, message: code, retryable };
}

export class ProxyTransport implements Transport {
  private readonly opts: ProxyTransportOptions;

  constructor(opts: ProxyTransportOptions) {
    this.opts = opts;
  }

  /**
   * Runs an op and yields its stream lines in order (heartbeats are consumed
   * internally). Dropped streams, network failures and transient session
   * failures are resumed with a fresh POST whose `cursor` is the last
   * checkpoint, up to `maxResumes` (default 3) consecutive failures without
   * progress (a new checkpoint resets the budget), with a short backoff between
   * attempts. Then an `upstream_error` line is yielded. Items after the last
   * checkpoint may therefore be delivered more than once; consumers must be
   * idempotent. If a `tokens` line arrived, resumes send the updated tokens.
   *
   * Abort: when `signal` aborts, iteration ends quietly (no error line, no
   * throw, no resume). `onEvent` sees the swallowed heartbeats and each
   * resume attempt.
   */
  async *op(req: OpRequest, opts?: OpOptions): AsyncIterable<StreamLine> {
    const signal = opts?.signal;
    const onEvent = opts?.onEvent;
    const doFetch = this.opts.fetch ?? fetch;
    const sleep = this.opts.sleep ?? defaultSleep;
    const backoffMs = this.opts.backoffMs ?? 500;
    const maxResumes = this.opts.maxResumes ?? 3;
    let cursor = req.cursor;
    let tokens = req.tokens;
    let resumes = 0;
    let renewed = false;

    while (!signal?.aborted) {
      try {
        const session = await this.opts.sessions.getSession();
        const body = JSON.stringify({
          ...req,
          ...(cursor !== undefined ? { cursor } : {}),
          ...(tokens !== undefined ? { tokens } : {}),
        });
        const res = await doFetch(`${this.opts.proxyUrl}/v1/op`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-dogear-session": session,
            "x-amz-content-sha256": await sha256Hex(body),
          },
          body,
          signal,
        });
        if (res.status === 401) {
          dropBody(res);
          if (renewed) {
            yield errorLine("session_invalid", false);
            return;
          }
          await this.opts.sessions.getSession({ forceRenew: true });
          renewed = true; // only once the renewal succeeded
          continue;
        }
        if (res.status === 503) {
          dropBody(res);
          yield errorLine("disabled", false);
          return;
        }
        if (res.status === 400 || res.status === 413) {
          dropBody(res);
          yield errorLine("bad_request", false);
          return;
        }
        if (res.ok && res.body) {
          for await (const raw of parseNdjson(res.body, signal)) {
            const line = raw as StreamLine;
            if (line.type === "heartbeat") {
              onEvent?.({ type: "heartbeat" });
              continue;
            }
            if (line.type === "checkpoint") {
              cursor = line.cursor;
              resumes = 0; // progress earns a fresh resume budget
            }
            if (line.type === "tokens") tokens = { ...tokens, [line.provider]: line.tokens };
            yield line;
            if (line.type === "done" || line.type === "error") return;
          }
          // stream ended without done/error: fall through to resume
        } else {
          dropBody(res); // other non-OK status (e.g. 429/502): resume-eligible
        }
      } catch (e) {
        if (signal?.aborted) return;
        const fatal = sessionFailureLine(e);
        if (fatal) {
          yield fatal;
          return;
        }
        // Network error, transient session failure, or a malformed stream
        // line (JSON.parse / bad shape throws): all treated as a dropped
        // stream and resumed.
      }
      if (signal?.aborted) return;
      // Every path that reaches here is a failed attempt (success returns above).
      if (resumes >= maxResumes) {
        yield errorLine("upstream_error", true);
        return;
      }
      resumes += 1;
      onEvent?.({ type: "resume", attempt: resumes });
      await sleep(backoffMs * resumes, signal);
    }
  }
}
