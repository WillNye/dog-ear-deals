import {
  AMAZON_LOCALES, buildDeviceSerial, buildOAuthUrl, createCodeVerifier, extractAuthCode, isAmazonLocale, type AmazonLocale,
} from "../../amazon/oauth";
import { AMAZON_PENDING_TTL_MS } from "../../core";
import type { AmazonTokens } from "../../schema/generated";
import type { SignInResult } from "../api";
import { EngineError, type ServiceEnv } from "../env";
import { removeConnection } from "./connections";
import { failure, runSignInOp, signInConnected, signInError, signInFailed, signInStale } from "./common";

/** Shared text longer than this is not a return address (a maplanding URL is a few hundred characters). */
const MAX_SHARED_CHARS = 16_384;
/** Amazon authorization codes are short opaque tokens; anything outside this alphabet is not one. */
const AUTH_CODE = /^[A-Za-z0-9_-]{1,512}$/;
/** Characters that wrap a URL in shared or pasted text (brackets, quotes, sentence punctuation), never part of it. */
const TRAILING = /[)\]}>"'.,;:!?]+$/;

/**
 * The authorization code from shared or pasted text, or null. Amazon returns to exactly the `openid.return_to` that
 * buildOAuthUrl set: `https://www.amazon.<domain>/ap/maplanding` for the pending sign-in's locale. So each URL in the
 * text (with wrapping punctuation trimmed) is validated before its code is read: https, no credentials or port, the
 * pending locale's Amazon host, the exact `/ap/maplanding` path, and exactly one code that matches AUTH_CODE. Only
 * that one validated URL is handed to `extractAuthCode`, so a look-alike earlier in the text can never supply the
 * code.
 */
export function amazonAuthCode(shared: unknown, locale: AmazonLocale): string | null {
  if (typeof shared !== "string" || shared.length > MAX_SHARED_CHARS) return null;
  const { domain } = AMAZON_LOCALES[locale];
  const hosts = [`www.amazon.${domain}`, `amazon.${domain}`];
  for (const match of shared.match(/https?:\/\/\S+/gi) ?? []) {
    let url: URL;
    try {
      url = new URL(match.replace(TRAILING, ""));
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || url.username || url.password || url.port) continue;
    if (!hosts.includes(url.hostname) || url.pathname !== "/ap/maplanding") continue;
    if (url.searchParams.getAll("openid.oa2.authorization_code").length !== 1) continue;
    const code = extractAuthCode(url.href);
    if (code !== null && AUTH_CODE.test(code)) return code;
  }
  return null;
}

/** Starts a sign-in: a fresh PKCE verifier and device serial, kept (encrypted) as the pending sign-in for 15 min. */
export async function amazonBegin(env: ServiceEnv): Promise<{ url: string; expiresAt: number }> {
  const db = env.db();
  const { region } = db.settings.get();
  if (!isAmazonLocale(region)) throw new EngineError("unavailable");
  const now = env.now();
  const codeVerifier = createCodeVerifier();
  const serial = buildDeviceSerial();
  const url = await buildOAuthUrl({ locale: region, codeVerifier, serial });
  const expiresAt = now + AMAZON_PENDING_TTL_MS;
  await db.connections.setPending("amazon", { provider: "amazon", codeVerifier, serial, locale: region, createdAt: now, expiresAt });
  env.events.data("connections");
  env.events.emit({ type: "signin", provider: "amazon", state: "waiting", message: null });
  return { url, expiresAt };
}

/** One completion at a time per engine: a second tap while `amazon.register` runs must not submit the code again. */
const completing = new WeakMap<ServiceEnv, Promise<SignInResult>>();

/** Finishes a sign-in from the shared, copied or pasted "Page not found" address. */
export function amazonComplete(env: ServiceEnv, sharedOrPasted: string): Promise<SignInResult> {
  const inFlight = completing.get(env);
  if (inFlight) return inFlight;
  const run = complete(env, sharedOrPasted).finally(() => completing.delete(env));
  completing.set(env, run);
  return run;
}

async function complete(env: ServiceEnv, sharedOrPasted: string): Promise<SignInResult> {
  const db = env.db();
  const epoch = db.epoch;
  const pending = await db.connections.getPending("amazon", env.now());
  if (pending?.provider !== "amazon" || !isAmazonLocale(pending.locale)) {
    // A pending sign-in this flow can't finish (a locale Amazon doesn't serve) is cleared now, not left to its TTL.
    if (pending !== null) {
      await db.connections.setPending("amazon", null);
      env.events.data("connections");
    }
    return signInFailed(env, "amazon", "expired");
  }
  const { codeVerifier, serial, locale } = pending;
  const code = amazonAuthCode(sharedOrPasted, locale);
  // Not terminal: the pending sign-in is kept so the user can paste again, so no `failed` event; the result says why.
  if (code === null) return failure("wrong_url");

  const clearPending = async () => {
    await db.connections.setPending("amazon", null);
    env.events.data("connections");
  };
  /** Set once a reconnect has deregistered the previous device: its stored tokens no longer work. */
  let previousDeregistered = false;
  const { outcome, saved, stale } = await runSignInOp(
    env,
    { op: "amazon.register", retailer: null, args: { code, codeVerifier, serial }, locale },
    "amazon",
    async (tokens, current) => {
      // A reconnect over an existing connection: deregister the previous device (spec §7.1, §10 #13), best effort.
      let previous: AmazonTokens | null = null;
      try {
        previous = await db.connections.getTokens("amazon");
      } catch {
        // unreadable: nothing to deregister
      }
      // The data was replaced while the tokens were read: nothing of it may be touched (onStale drops the device).
      if (!current()) return false;
      if (previous && previous.deviceSerial !== tokens.deviceSerial) {
        deregisterAmazon(env, previous);
        previousDeregistered = true;
      }
      await db.connections.saveTokens("amazon", tokens, { label: null, locale });
      return current(); // replaced while saving: the write was dropped, and onStale drops the device
    },
    {
      epoch,
      // "Delete all data" or a restore ran while the device registered: it belongs to no connection, so drop it.
      onStale: (tokens) => deregisterAmazon(env, tokens),
      // The device is registered at Amazon and the code is spent: don't leave an orphan device or a dead pending.
      // A reconnect's previous device is gone too, so the stored connection is marked expired: reconnect again.
      onSaveFailed: async (tokens) => {
        deregisterAmazon(env, tokens);
        try {
          if (previousDeregistered) db.connections.setState("amazon", "expired");
        } finally {
          await clearPending(); // whatever else failed: the code is spent
        }
      },
    },
  );
  if (stale) return signInStale(env, "amazon");
  if (outcome.ok && saved) {
    await db.connections.setPending("amazon", null);
    return signInConnected(env, "amazon");
  }
  if (outcome.ok) {
    // Registered, but the bundle was missing or malformed: the code is spent, so the pending sign-in can't be reused.
    await clearPending();
    return signInFailed(env, "amazon", "unavailable");
  }
  const error = signInError(outcome.code, "amazon");
  if (error !== "unavailable") await clearPending();
  return signInFailed(env, "amazon", error);
}

/**
 * Best-effort device deregistration. Fire and forget: never throws or rejects, and its outcome is ignored. Tokens the
 * call sends back are dropped: they belong to the device being removed, and must never be merged into a connection
 * (one removed, or a new device's).
 */
export function deregisterAmazon(env: ServiceEnv, tokens: AmazonTokens): void {
  try {
    env.runOp(
      { op: "amazon.deregister", retailer: null, args: {}, locale: tokens.locale, tokens: { amazon: { ...tokens } } },
      { tokens: async () => {} },
    ).catch(() => {});
  } catch {
    // best effort
  }
}

/** Removes the connection locally first (so it is gone even offline), then deregisters the device best effort. */
export async function disconnectAmazon(env: ServiceEnv): Promise<void> {
  let tokens: AmazonTokens | null = null;
  try {
    tokens = await env.db().connections.getTokens("amazon");
  } catch {
    // unreadable tokens can't be deregistered; the local removal still happens
  }
  removeConnection(env, "amazon");
  if (tokens) deregisterAmazon(env, tokens);
}
