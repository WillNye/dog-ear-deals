import type { ProviderCode } from "../../core";
import type { ProviderTokens } from "../../db";
import type { SignInError, SignInResult } from "../api";
import { EngineError, type ServiceEnv } from "../env";
import type { OpName } from "../ops/catalog";
import type { OpCall, OpErrorCode, OpOutcome } from "../ops/types";
import { connectionView } from "./connections";

/** The only text a sign-in failure shows. Fixed strings: never built from input, tokens or proxy messages. */
export const SIGN_IN_MESSAGE: Readonly<Record<SignInError, string>> = {
  bad_credentials: "Those sign-in details didn't work. Check them and try again.",
  wrong_url: "That isn't the page we need. Copy the address of the “Page not found” page and try again.",
  expired: "This sign-in took too long. Start again.",
  timeout: "The code expired before it was used. Get a new code.",
  unavailable: "The store didn't answer. Try again in a minute.",
  disabled: "Checks are paused right now, so connecting is paused too.",
  verification_failed: "The quick browser check didn't finish, so nothing was sent. Try again, and if a content blocker is on, let the check through.",
  cancelled: "Sign-in cancelled.",
};

/** Maps an op failure to what the sign-in UI shows, per flow. */
export function signInError(code: OpErrorCode, flow: "amazon" | "password" | "kobo"): SignInError {
  switch (code) {
    case "auth_expired":
      return flow === "amazon" ? "expired" : "bad_credentials";
    case "bad_request":
      return flow === "amazon" ? "wrong_url" : flow === "kobo" ? "unavailable" : "bad_credentials";
    case "disabled":
      return "disabled";
    case "challenge_failed":
      return "verification_failed";
    default:
      return "unavailable";
  }
}

export function failure(error: SignInError): { ok: false; error: SignInError; message: string } {
  return { ok: false, error, message: SIGN_IN_MESSAGE[error] };
}

/** Emits `signin` `failed` with the fixed message and returns the matching failure. */
export function signInFailed(env: ServiceEnv, provider: ProviderCode, error: SignInError): { ok: false; error: SignInError; message: string } {
  const result = failure(error);
  env.events.emit({ type: "signin", provider, state: "failed", message: result.message });
  return result;
}

/** Emits `data("connections")` and `signin` `connected`, and returns the provider's fresh view. */
export async function signInConnected(env: ServiceEnv, provider: ProviderCode): Promise<SignInResult> {
  env.events.data("connections");
  env.events.emit({ type: "signin", provider, state: "connected", message: null });
  return { ok: true, connection: await connectionView(env.db(), provider, env.now()) };
}

/**
 * Thrown when tokens the store issued could not be saved locally. It is an `EngineError("unavailable")` with no
 * detail, so no storage message (which could quote a value) crosses RPC; the `signin failed` event has already fired.
 */
export class TokenSaveFailed extends EngineError {
  constructor() {
    super("unavailable");
  }
}

/**
 * Runs one sign-in op (never retried: sign-in ops are `idempotent: false`). Tokens for `provider` that pass
 * `validTokens` go to `save`; tokens for another provider, or malformed ones, are dropped. A runOp that throws
 * becomes a non-retryable `upstream_error`, except an EngineError, which propagates.
 *
 * `o.epoch` is the data epoch (`db.epoch`) read when the sign-in started. Tokens that arrive after "Delete all data"
 * or a restore moved it on belong to data that is gone: they are never saved, `o.onStale` runs with them (best
 * effort), and the result says `stale`. `save` gets `current()` to check again after any await of its own, right
 * before it writes, and returns whether it stored the tokens: `current()` again once its write is done, since a
 * replacement that lands while the write is queued (or the bundle encrypted) drops it.
 *
 * A failed `save` is a local storage failure, not the store's: it emits `signin failed` (`unavailable`), runs
 * `o.onSaveFailed` with the bundle still in memory (best effort: its failures are ignored), and throws
 * TokenSaveFailed. The storage error itself is dropped.
 */
export async function runSignInOp<P extends ProviderCode>(
  env: ServiceEnv,
  call: OpCall,
  provider: P,
  save: (tokens: ProviderTokens[P], current: () => boolean) => Promise<boolean>,
  o: {
    epoch: number;
    item?: (data: Record<string, unknown>) => void;
    onSaveFailed?: (tokens: ProviderTokens[P]) => Promise<void> | void;
    onStale?: (tokens: ProviderTokens[P]) => Promise<void> | void;
  },
): Promise<{ outcome: OpOutcome; saved: boolean; stale: boolean }> {
  const store: { saved: boolean; failed: ProviderTokens[P] | null; stale: ProviderTokens[P] | null } = { saved: false, failed: null, stale: null };
  const current = () => env.db().epoch === o.epoch;
  let outcome: OpOutcome;
  try {
    outcome = await env.runOp(call, {
      item: o.item,
      tokens: async (p, t) => {
        if (p !== provider || !validTokens(provider, t)) return;
        if (!current()) {
          store.stale = t;
          return;
        }
        let stored: boolean;
        try {
          stored = await save(t, current);
        } catch {
          store.failed = t;
          throw new TokenSaveFailed();
        }
        if (stored) store.saved = true;
        else if (!current()) store.stale = t;
      },
    });
  } catch (e) {
    if (!store.failed && e instanceof EngineError) throw e;
    outcome = { ok: false, code: "upstream_error", retryable: false, cursor: null, items: 0, warnings: [] };
  }
  if (store.failed) {
    signInFailed(env, provider, "unavailable");
    try {
      await o.onSaveFailed?.(store.failed);
    } catch {
      // best effort
    }
    throw new TokenSaveFailed();
  }
  if (store.stale && !store.saved) {
    try {
      await o.onStale?.(store.stale);
    } catch {
      // best effort
    }
    return { outcome, saved: false, stale: true };
  }
  return { outcome, saved: store.saved, stale: false };
}

/** A sign-in whose data was replaced while it ran: emits `signin` `cancelled` and returns the `cancelled` failure. */
export function signInStale(env: ServiceEnv, provider: ProviderCode): { ok: false; error: SignInError; message: string } {
  const result = failure("cancelled");
  env.events.emit({ type: "signin", provider, state: "cancelled", message: result.message });
  return result;
}

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v !== "";

/** A light shape check before a token bundle is stored: the strings each provider's ops cannot work without. */
export function validTokens<P extends ProviderCode>(p: P, t: Record<string, unknown>): t is Record<string, unknown> & ProviderTokens[P] {
  switch (p) {
    case "amazon":
      return nonEmpty(t.accessToken) && nonEmpty(t.refreshToken) && nonEmpty(t.adpToken) && nonEmpty(t.devicePrivateKey)
        && nonEmpty(t.deviceSerial) && nonEmpty(t.locale);
    case "chirp":
      return nonEmpty(t.token);
    case "librofm":
      return nonEmpty(t.accessToken);
    case "kobo":
      return nonEmpty(t.accessToken) && nonEmpty(t.deviceId) && nonEmpty(t.serialNumber) && nonEmpty(t.userId) && nonEmpty(t.userKey);
    default:
      return false;
  }
}

/**
 * The Chirp and Libro.fm flow. `args` carries the password: it goes into the one op call and nowhere else (no
 * retry, no resume: the op is `idempotent: false`), and nothing here keeps a reference to it after the call.
 */
export async function passwordSignIn(
  env: ServiceEnv,
  provider: "chirp" | "librofm",
  op: Extract<OpName, "chirp.signIn" | "librofm.signIn">,
  args: () => Record<string, string>,
  label: string,
): Promise<SignInResult> {
  const db = env.db();
  const { outcome, saved, stale } = await runSignInOp(env, { op, retailer: null, args: args() }, provider,
    async (t, current) => {
      await db.connections.saveTokens(provider, t, { label });
      return current(); // replaced while saving: the repo dropped the write
    },
    { epoch: db.epoch });
  if (stale) return signInStale(env, provider);
  if (!outcome.ok) return signInFailed(env, provider, signInError(outcome.code, "password"));
  if (!saved) return signInFailed(env, provider, "unavailable");
  return signInConnected(env, provider);
}
