// Generated from schemas/proxy.schema.json. Do not edit.

/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "StreamLine".
 */
export type StreamLine =
  ItemLine | ProgressLine | TokensLine | WarningLine | CheckpointLine | HeartbeatLine | DoneLine | ErrorLine;

export interface ProxySchema {
  [k: string]: unknown;
}
/**
 * Amazon device registration, as the browser stores it. `access_token_expires_ms` is epoch milliseconds.
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "AmazonTokens".
 */
export interface AmazonTokens {
  accessToken: string;
  accessTokenExpiresMs: number;
  adpToken: string;
  deviceName: string | null;
  devicePrivateKey: string;
  deviceSerial: string;
  locale: "us" | "ca" | "uk" | "au" | "fr" | "de" | "it" | "es" | "jp" | "in" | "br";
  refreshToken: string;
  storeAuthenticationCookie: {
    [k: string]: unknown;
  } | null;
  websiteCookies: {
    [k: string]: string;
  };
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "CheckpointLine".
 */
export interface CheckpointLine {
  cursor: string;
  type: "checkpoint";
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "ChirpSignInArgs".
 */
export interface ChirpSignInArgs {
  email: string;
  password: string;
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "ChirpTokens".
 */
export interface ChirpTokens {
  token: string;
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "DeregisterArgs".
 */
export type DeregisterArgs = Record<string, never>;
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "DoneLine".
 */
export interface DoneLine {
  retryAfterMs: number | null;
  state: {
    [k: string]: unknown;
  } | null;
  type: "done";
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "ErrorLine".
 */
export interface ErrorLine {
  code:
    | "auth_expired"
    | "throttled"
    | "upstream_error"
    | "bad_request"
    | "unknown_op"
    | "session_invalid"
    | "disabled"
    | "rate_limited";
  message: string;
  retryable: boolean;
  type: "error";
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "FxResponse".
 */
export interface FxResponse {
  date: string;
  /**
   * Units of each currency per 1 EUR
   */
  perEur: {
    [k: string]: number;
  };
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "HeartbeatLine".
 */
export interface HeartbeatLine {
  type: "heartbeat";
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "ItemLine".
 */
export interface ItemLine {
  data: {
    [k: string]: unknown;
  };
  type: "item";
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "KoboActivatePollArgs".
 */
export interface KoboActivatePollArgs {
  deviceId: string;
  pollUrl: string;
  serialNumber: string;
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "KoboActivateStartArgs".
 */
export interface KoboActivateStartArgs {
  deviceId?: string | null;
  serialNumber?: string | null;
}
/**
 * Kobo device pairing, as the browser stores it (the source's persisted keys, minus `created_at`).
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "KoboTokens".
 */
export interface KoboTokens {
  accessToken: string;
  deviceId: string;
  refreshToken: string | null;
  serialNumber: string;
  userEmail: string | null;
  userId: string;
  userKey: string;
}
/**
 * Library ops take no args (Plan 1 has no incremental `since`).
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "LibraryArgs".
 */
export type LibraryArgs = Record<string, never>;
/**
 * One owned book from a library op. `title` and `authors` are raw (normalization is the site's job);
 * `authors` is comma-joined like the source app's `Book.authors`. ISBNs are digits only.
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "LibraryItem".
 */
export interface LibraryItem {
  audiobookIsbn: string | null;
  authors: string;
  ebookAsin: string | null;
  format: "audiobook" | "ebook";
  imageUrl: string | null;
  retailer: "audible" | "kindle" | "chirp" | "librofm" | "kobo_ebook" | "kobo_audiobook";
  title: string;
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "LibroSignInArgs".
 */
export interface LibroSignInArgs {
  password: string;
  username: string;
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "LibroTokens".
 */
export interface LibroTokens {
  accessToken: string;
}
/**
 * The `/v1/op` envelope. It is not versioned (only each op's `v` is), and the site and proxy deploy in
 * either order, so unknown top-level fields are ignored. Op args, by contrast, forbid unknown keys.
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "OpRequest".
 */
export interface OpRequest {
  args?: {
    [k: string]: unknown;
  };
  cursor?: string | null;
  locale: "us" | "ca" | "uk" | "au" | "fr" | "de" | "it" | "es" | "jp" | "in" | "br";
  op: string;
  tokens?: {
    [k: string]: {
      [k: string]: unknown;
    };
  };
  v: number;
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "ProgressLine".
 */
export interface ProgressLine {
  done: number;
  total: number | null;
  type: "progress";
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "RegisterArgs".
 */
export interface RegisterArgs {
  code: string;
  codeVerifier: string;
  serial: string;
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "SessionRequest".
 */
export interface SessionRequest {
  turnstileToken: string;
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "SessionResponse".
 */
export interface SessionResponse {
  expiresAt: number;
  session: string;
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "TokensLine".
 */
export interface TokensLine {
  provider: "amazon" | "chirp" | "librofm" | "kobo";
  tokens: {
    [k: string]: unknown;
  };
  type: "tokens";
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "WarningLine".
 */
export interface WarningLine {
  code: string;
  message: string;
  type: "warning";
}
