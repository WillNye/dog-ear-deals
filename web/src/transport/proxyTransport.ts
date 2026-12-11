import type { ErrorLine, OpRequest, StreamLine } from "../schema/generated";
import { sha256Hex } from "./contentHash";
import { parseNdjson } from "./ndjson";
import { SessionError, type SessionManager } from "./session";

export interface Transport {
  op(req: OpRequest, opts?: { signal?: AbortSignal }): AsyncIterable<StreamLine>;
}

export interface ProxyTransportOptions {
  proxyUrl: string;
  sessions: SessionManager;
  fetch?: typeof fetch;
  maxResumes?: number;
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
   * internally). Dropped streams and network failures are resumed with a fresh
   * POST whose `cursor` is the last checkpoint, up to `maxResumes` (default 3),
   * then an `upstream_error` line is yielded. Items after the last checkpoint
   * may therefore be delivered more than once; consumers must be idempotent.
   * If a `tokens` line arrived, resumes send the updated tokens.
   *
   * Abort: when `signal` aborts, iteration ends quietly (no error line, no
   * throw, no resume).
   */
  async *op(req: OpRequest, opts?: { signal?: AbortSignal }): AsyncIterable<StreamLine> {
    const signal = opts?.signal;
    const doFetch = this.opts.fetch ?? fetch;
    const maxResumes = this.opts.maxResumes ?? 3;
    let cursor = req.cursor;
    let tokens = req.tokens;
    let resumes = 0;
    let renewed = false;

    while (!signal?.aborted) {
      let session: string;
      try {
        session = await this.opts.sessions.getSession();
      } catch (e) {
        if (signal?.aborted) return;
        yield errorLine(e instanceof SessionError && e.code === "disabled" ? "disabled" : "session_invalid", false);
        return;
      }
      const body = JSON.stringify({
        ...req,
        ...(cursor !== undefined ? { cursor } : {}),
        ...(tokens !== undefined ? { tokens } : {}),
      });

      try {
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
          if (renewed) {
            yield errorLine("session_invalid", false);
            return;
          }
          renewed = true;
          try {
            await this.opts.sessions.getSession({ forceRenew: true });
          } catch (e) {
            if (signal?.aborted) return;
            yield errorLine(e instanceof SessionError && e.code === "disabled" ? "disabled" : "session_invalid", false);
            return;
          }
          continue;
        }
        if (res.status === 503) {
          yield errorLine("disabled", false);
          return;
        }
        if (res.status === 400 || res.status === 413) {
          yield errorLine("bad_request", false);
          return;
        }
        if (res.ok && res.body) {
          for await (const raw of parseNdjson(res.body, signal)) {
            const line = raw as StreamLine;
            if (line.type === "heartbeat") continue;
            if (line.type === "checkpoint") cursor = line.cursor;
            if (line.type === "tokens") tokens = { ...tokens, [line.provider]: line.tokens };
            yield line;
            if (line.type === "done" || line.type === "error") return;
          }
          // stream ended without done/error: fall through to resume
        }
      } catch {
        if (signal?.aborted) return;
        // network failure: fall through to resume
      }
      if (signal?.aborted) return;
      // Every path that reaches here is a failed attempt (success returns above).
      if (resumes >= maxResumes) {
        yield errorLine("upstream_error", true);
        return;
      }
      resumes += 1;
    }
  }
}
