import type { SessionRequest, SessionResponse } from "../schema/generated";
import { sha256Hex } from "./contentHash";

const RENEW_WITHIN_MS = 300_000;

export class SessionError extends Error {
  /**
   * session_invalid: the proxy rejected us (403 / other 4xx). disabled: kill switch (503).
   * unavailable: transient (network error, 429, other 5xx) and worth retrying.
   */
  readonly code: "session_invalid" | "disabled" | "unavailable";
  constructor(code: "session_invalid" | "disabled" | "unavailable") {
    super(code);
    this.name = "SessionError";
    this.code = code;
  }
}

export interface SessionManagerOptions {
  proxyUrl: string;
  getTurnstileToken: () => Promise<string>;
  fetch?: typeof fetch;
  now?: () => number;
}

export class SessionManager {
  private readonly opts: SessionManagerOptions;
  private current: { session: string; expiresAt: number } | null = null;
  private inflight: Promise<string> | null = null;

  constructor(opts: SessionManagerOptions) {
    this.opts = opts;
  }

  /**
   * Returns a valid session, renewing when under 5 minutes remain. A fresh
   * Turnstile token is requested for every renewal (they are single-use).
   * `forceRenew` discards the cached session (e.g. after a 401). Concurrent
   * callers share one in-flight renewal.
   */
  async getSession(opts?: { forceRenew?: boolean }): Promise<string> {
    const now = (this.opts.now ?? Date.now)();
    const forced = opts?.forceRenew === true;
    if (!forced && this.current && this.current.expiresAt - now >= RENEW_WITHIN_MS) {
      return this.current.session;
    }
    if (this.inflight) return this.inflight;
    // A forced renewal means the cached session was rejected: drop it. Otherwise
    // keep it until a renewal succeeds, so a failed renewal can fall back to it.
    if (forced) this.current = null;
    this.inflight = this.renew().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async renew(): Promise<string> {
    try {
      return await this.fetchSession();
    } catch (e) {
      const stillValid = this.current && this.current.expiresAt > (this.opts.now ?? Date.now)();
      if (stillValid && e instanceof SessionError && e.code === "unavailable") {
        return this.current!.session;
      }
      throw e;
    }
  }

  private async fetchSession(): Promise<string> {
    const doFetch = this.opts.fetch ?? fetch;
    const turnstileToken = await this.opts.getTurnstileToken();
    const body = JSON.stringify({ turnstileToken } satisfies SessionRequest);
    let res: Response;
    try {
      res = await doFetch(`${this.opts.proxyUrl}/v1/session`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-amz-content-sha256": await sha256Hex(body),
        },
        body,
      });
    } catch {
      throw new SessionError("unavailable");
    }
    if (res.status === 503) throw new SessionError("disabled");
    if (res.status === 429 || res.status >= 500) throw new SessionError("unavailable");
    if (!res.ok) throw new SessionError("session_invalid");
    let data: SessionResponse;
    try {
      data = (await res.json()) as SessionResponse;
    } catch {
      throw new SessionError("unavailable");
    }
    this.current = { session: data.session, expiresAt: data.expiresAt };
    return data.session;
  }
}
