import type { SessionRequest, SessionResponse } from "../schema/generated";
import { sha256Hex } from "./contentHash";

const RENEW_WITHIN_MS = 300_000;
/**
 * How long a Turnstile token whose session request got no answer is kept for the next try. Turnstile tokens are
 * single-use and expire after 300 s; one the proxy never received is unspent, so a retry while the proxy can't be
 * reached reuses it instead of asking Turnstile again (which can mean a challenge, or a wait for the script).
 */
export const TURNSTILE_REUSE_MS = 240_000;

export type SessionErrorCode = "session_invalid" | "disabled" | "unavailable" | "challenge_failed";

export class SessionError extends Error {
  /**
   * session_invalid: the proxy rejected us (403 / other 4xx). disabled: kill switch (503).
   * unavailable: transient (network error, 429, other 5xx) and worth retrying.
   * challenge_failed: no Turnstile token could be had (a blocked script, a dismissed challenge); nothing was sent.
   */
  readonly code: SessionErrorCode;
  constructor(code: SessionErrorCode) {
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
  /** A token whose session request got no answer (so the proxy never spent it), and when it was issued. */
  private unspent: { token: string; at: number } | null = null;

  constructor(opts: SessionManagerOptions) {
    this.opts = opts;
  }

  /**
   * Returns a valid session, renewing when under 5 minutes remain. A fresh
   * Turnstile token is requested for every renewal (they are single-use),
   * except that a token whose request got no answer at all (a network error)
   * is kept and sent again, for up to TURNSTILE_REUSE_MS: the proxy never saw
   * it. If the proxy refuses a kept token (it may have been spent after all),
   * one fresh token is tried before the renewal fails `session_invalid`.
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
      if (stillValid && e instanceof SessionError && (e.code === "unavailable" || e.code === "challenge_failed")) {
        return this.current!.session;
      }
      throw e;
    }
  }

  private async fetchSession(): Promise<string> {
    const now = (this.opts.now ?? Date.now)();
    const kept = this.unspent !== null && now - this.unspent.at < TURNSTILE_REUSE_MS ? this.unspent : null;
    this.unspent = null;
    try {
      return await this.requestSession(kept ?? { token: await this.askTurnstile(), at: now });
    } catch (e) {
      // A kept token the proxy refused may have been spent by a request whose answer was lost: try a fresh one.
      if (kept && e instanceof SessionError && e.code === "session_invalid") {
        return this.requestSession({ token: await this.askTurnstile(), at: now });
      }
      throw e;
    }
  }

  /** A fresh Turnstile token; a rejection (whatever its reason) is `challenge_failed`. */
  private async askTurnstile(): Promise<string> {
    try {
      return await this.opts.getTurnstileToken();
    } catch {
      throw new SessionError("challenge_failed");
    }
  }

  private async requestSession(turnstile: { token: string; at: number }): Promise<string> {
    const doFetch = this.opts.fetch ?? fetch;
    const body = JSON.stringify({ turnstileToken: turnstile.token } satisfies SessionRequest);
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
      // No answer: the proxy never received the token, so the next try may send it again.
      this.unspent = turnstile;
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
