import type { ErrorLine, OpRequest, StreamLine } from "../schema/generated";
import { MAX_REQUEST_BYTES, requestBytes } from "./batching";
import { sha256Hex } from "./contentHash";
import { parseNdjson } from "./ndjson";
import { SessionError, type SessionManager } from "./session";

/** Things the transport handles internally, reported for diagnostics (the lab's tallies). */
export type TransportEvent =
  | { type: "heartbeat" }
  | { type: "resume"; attempt: number }
  | { type: "continue"; count: number };

export interface OpOptions {
  signal?: AbortSignal;
  /** Called for each heartbeat line (which is not yielded), before each resume attempt and before each continuation. */
  onEvent?: (e: TransportEvent) => void;
  /**
   * Whether the op may safely be sent again (default true). When false (sign-ins, device registration, activation
   * codes), a dropped or failed request is never resumed or continued: a retryable `upstream_error` is yielded and
   * the user decides whether to try again.
   */
  idempotent?: boolean;
}

export interface Transport {
  op(req: OpRequest, opts?: OpOptions): AsyncIterable<StreamLine>;
}

export interface ProxyTransportOptions {
  proxyUrl: string;
  sessions: SessionManager;
  fetch?: typeof fetch;
  maxResumes?: number;
  /** Most `done` + `state.more` continuations per op before giving up with `upstream_error`. Default 200. */
  maxContinuations?: number;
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

/** An op that ran out of its time budget ends with `done` + `state.more` right after a checkpoint. */
function wantsContinuation(line: StreamLine): boolean {
  if (line.type !== "done") return false;
  const state = (line as { state?: unknown }).state;
  return typeof state === "object" && state !== null && (state as { more?: unknown }).more === true;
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
   * Continuation: an op that hits its server-side time budget ends with a
   * checkpoint and then `done` with `state.more === true`. That `done` is not
   * yielded; the op is sent again from the checkpoint (with the merged tokens)
   * until a final `done`, so callers only ever see the final one.
   * Continuations do not use the resume budget. After `maxContinuations`
   * (default 200), or on a `more` without a checkpoint in that response, a
   * retryable `upstream_error` is yielded instead.
   *
   * Non-idempotent ops (`idempotent: false`) are never sent twice once a
   * request has gone out: a drop, a failed request or a `more` yields a
   * retryable `upstream_error`. (A 401 is still renewed and retried, since the
   * proxy rejected the request before running the op.)
   *
   * A request whose body exceeds the proxy's limit in UTF-8 bytes (`MAX_REQUEST_BYTES`) is never sent: a
   * non-retryable `bad_request` is yielded at once. Size batches with `fitBatches` so that never happens.
   *
   * A 429 (reserved: the WAF now blocks with a plain 403 and the app sends no 429) yields a retryable `rate_limited` at once,
   * without resuming: resuming straight into a rate limit only extends it.
   *
   * Abort: when `signal` aborts, iteration ends quietly (no error line, no
   * throw, no resume). `onEvent` sees the swallowed heartbeats, each resume
   * attempt and each continuation.
   */
  async *op(req: OpRequest, opts?: OpOptions): AsyncIterable<StreamLine> {
    const signal = opts?.signal;
    const onEvent = opts?.onEvent;
    const doFetch = this.opts.fetch ?? fetch;
    const sleep = this.opts.sleep ?? defaultSleep;
    const backoffMs = this.opts.backoffMs ?? 500;
    const maxResumes = this.opts.maxResumes ?? 3;
    const maxContinuations = this.opts.maxContinuations ?? 200;
    const idempotent = opts?.idempotent ?? true;
    let cursor = req.cursor;
    let tokens = req.tokens;
    let resumes = 0;
    let continuations = 0;
    let renewed = false;
    let sent = false; // a request has gone out (and may have run) for this op

    while (!signal?.aborted) {
      let checkpointed = false; // a checkpoint arrived in this response
      let more = false; // this response ended with done + state.more
      try {
        const session = await this.opts.sessions.getSession();
        const body = JSON.stringify({
          ...req,
          ...(cursor !== undefined ? { cursor } : {}),
          ...(tokens !== undefined ? { tokens } : {}),
        });
        if (requestBytes(body) > MAX_REQUEST_BYTES) {
          // The proxy would answer 413 (it counts UTF-8 bytes): never send a request that can't succeed.
          yield errorLine("bad_request", false);
          return;
        }
        sent = true;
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
          sent = false; // the proxy rejected the request before running the op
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
        if (res.status === 429) {
          dropBody(res);
          yield errorLine("rate_limited", true);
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
              checkpointed = true;
              resumes = 0; // progress earns a fresh resume budget
            }
            if (line.type === "tokens") tokens = { ...tokens, [line.provider]: line.tokens };
            if (wantsContinuation(line)) {
              more = true;
              break;
            }
            yield line;
            if (line.type === "done" || line.type === "error") return;
          }
          // Reaching here: the stream ended without done/error (a drop), or a done asked for more.
        } else {
          dropBody(res); // other non-OK status (e.g. 403/502): resume-eligible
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
      if (more) {
        // Without a fresh checkpoint, sending again would redo the same work: treat it as a failure.
        if (!idempotent || !checkpointed || continuations >= maxContinuations) {
          yield errorLine("upstream_error", true);
          return;
        }
        continuations += 1;
        renewed = false; // a new request cycle may need its own session renewal
        onEvent?.({ type: "continue", count: continuations });
        continue;
      }
      // Every other path that reaches here is a failed attempt (success returns above).
      if (!idempotent && sent) {
        yield errorLine("upstream_error", true);
        return;
      }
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
