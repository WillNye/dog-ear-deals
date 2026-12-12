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
 * `since`: epoch milliseconds of the newest purchase already stored, for an incremental read.
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "AudibleLibraryArgs".
 */
export interface AudibleLibraryArgs {
  since?: number | null;
}
/**
 * One book to look up. `title` and `authors` are as the site stores them (raw, comma-joined authors); the
 * proxy normalizes them the way the source app does before searching and matching.
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "BookQuery".
 */
export interface BookQuery {
  authors: string;
  key: string;
  title: string;
}
/**
 * A batch of books to search for. Keys are unique within the batch.
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "BooksArgs".
 */
export interface BooksArgs {
  /**
   * @minItems 1
   * @maxItems 50
   */
  books: [BookQuery, ...BookQuery[]];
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
 * `retryAfterMs` is sent only when throttling raised the pace, and `state` only by ops that report one. Unset,
 * each is left off the line, never sent as null.
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "DoneLine".
 */
export interface DoneLine {
  retryAfterMs?: number;
  state?: {
    [k: string]: unknown;
  };
  type: "done";
}
/**
 * `done.state` of the paged and batch ops (`done.retryAfterMs` sits beside it on the line). Absent fields are
 * unknown or not applicable.
 *
 * - `more`: the op stopped early; resume from the last checkpoint.
 * - `incremental`: whether a library op honored `since`/`syncToken` (every library op sends it on its final
 *   `done`; Chirp and Libro.fm libraries are always full reads).
 * - `syncToken`: Kobo's token for the next incremental sync (null: the next sync is a full one).
 * - `newestAsin`: Kindle's next `since` (the newest purchase's ASIN).
 * - `newestPurchaseMs`: Audible's next `since` (epoch ms of the newest purchase read, or the applied `since`).
 * - `removed`: books the library sync reported as removed (Kobo: returned or refunded). They come only here,
 *   never as `item` lines, and each call's `done` lists only the removals that call read. A client must collect
 *   `removed` from every `done` of the continuation chain (each `more` resume) and apply the union; reading only
 *   the final `done` loses the removals of earlier calls.
 * - `onlyOnSale`: the wishlist is partial (Chirp: only books on sale).
 *
 * In the exported schema every field is optional and only `syncToken` may be null, matching `wire()`.
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "DoneState".
 */
export interface DoneState {
  incremental?: boolean;
  more?: boolean;
  newestAsin?: string;
  newestPurchaseMs?: number;
  onlyOnSale?: boolean;
  removed?: RemovedBook[];
  syncToken?: string | null;
}
/**
 * A book a library sync reported as removed (Kobo: returned or refunded). `key` is the retailer it was removed
 * from; `title` and `authors` are raw, like `LibraryItem`'s.
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "RemovedBook".
 */
export interface RemovedBook {
  authors: string;
  key: "audible" | "kindle" | "chirp" | "librofm" | "kobo_ebook" | "kobo_audiobook";
  title: string;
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
 * `since`: the newest ASIN already stored (the library is read newest first, up to it).
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "KindleLibraryArgs".
 */
export interface KindleLibraryArgs {
  since?: string | null;
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "KindlePriceArgs".
 */
export interface KindlePriceArgs {
  /**
   * @minItems 1
   * @maxItems 300
   */
  asins: [string, ...string[]];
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
 * `syncToken`: the `done.state.syncToken` of the last full or incremental sync.
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "KoboLibraryArgs".
 */
export interface KoboLibraryArgs {
  syncToken?: string | null;
}
/**
 * Kobo searches one format per call.
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "KoboSearchArgs".
 */
export interface KoboSearchArgs {
  /**
   * @minItems 1
   * @maxItems 50
   */
  books: [BookQuery, ...BookQuery[]];
  format: "audiobook" | "ebook";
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
 * Library ops without incremental args take none.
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
 * via the `definition` "LibroPriceArgs".
 */
export interface LibroPriceArgs {
  /**
   * @minItems 1
   * @maxItems 100
   */
  isbns: [string, ...string[]];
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
 * The result of looking up one `BookQuery` (`key` echoes it). `found` carries exactly one identifier and no
 * reason; `not_found` and `skip` carry a reason:
 *
 * | Status | Reason | Meaning |
 * |---|---|---|
 * | unknown | `not_found` | no results |
 * | unknown | `no_match` | results, none matched (also an empty normalized title) |
 * | unknown | `not_for_sale` | Kindle borrow-only |
 * | skip | `throttled` | gave up after backoff |
 * | skip | `unavailable` | transient failure for this book |
 * | skip | `no_offer` | matched but nothing priceable |
 * | skip | `rejected` | Kindle session refused after refresh |
 *
 * (A match op reports the `unknown` rows with status `not_found`.)
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "MatchOutcome".
 */
export interface MatchOutcome {
  audiobookIsbn: string | null;
  ebookAsin: string | null;
  imageUrl: string | null;
  key: string;
  reason: ("not_found" | "no_match" | "not_for_sale" | "throttled" | "unavailable" | "no_offer" | "rejected") | null;
  status: "found" | "not_found" | "skip";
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
 * The price of one book at one retailer (`key` echoes the request's key: a book key, ASIN or ISBN). Prices are
 * integers in minor units of `currency`, the ISO 4217 code of the currency the retailer charges, as charged.
 *
 * | Status | Reason | Meaning |
 * |---|---|---|
 * | unknown | `not_found` | no results |
 * | unknown | `no_match` | results, none matched (also an empty normalized title) |
 * | unknown | `not_for_sale` | Kindle borrow-only |
 * | skip | `throttled` | gave up after backoff |
 * | skip | `unavailable` | transient failure for this book |
 * | skip | `no_offer` | matched but nothing priceable |
 * | skip | `rejected` | Kindle session refused after refresh |
 *
 * `priced` carries no reason, a currency and a `currentPrice`; any other status carries a reason and no prices.
 * `altPrice` is Audible's `ws4v_upsell_price` (the Whispersync upsell), Kindle's `0` when a Kindle Unlimited borrow
 * exists, or Kobo's member price. Only Audible sets `plusCatalog`. Memberships are applied by the site, not here.
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "PriceOutcome".
 */
export interface PriceOutcome {
  altPrice: number | null;
  currency: string | null;
  currentPrice: number | null;
  format: "audiobook" | "ebook";
  imageUrl: string | null;
  key: string;
  listPrice: number | null;
  plusCatalog: boolean | null;
  productUrl: string | null;
  reason: ("not_found" | "no_match" | "not_for_sale" | "throttled" | "unavailable" | "no_offer" | "rejected") | null;
  retailer: "audible" | "kindle" | "chirp" | "librofm" | "kobo_ebook" | "kobo_audiobook";
  status: "priced" | "unknown" | "skip";
}
/**
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "ProgressLine".
 */
export interface ProgressLine {
  done: number;
  total?: number;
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
/**
 * Wishlist ops take no args.
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "WishlistArgs".
 */
export type WishlistArgs = Record<string, never>;
/**
 * One wishlisted book from a wishlist op. Like `LibraryItem`, `title` and `authors` are raw (normalization is
 * the site's job) and `authors` is comma-joined. ISBNs are digits only.
 *
 * This interface was referenced by `ProxySchema`'s JSON-Schema
 * via the `definition` "WishlistItem".
 */
export interface WishlistItem {
  audiobookIsbn: string | null;
  authors: string;
  ebookAsin: string | null;
  format: "audiobook" | "ebook";
  imageUrl: string | null;
  retailer: "audible" | "chirp" | "librofm" | "kobo_ebook" | "kobo_audiobook";
  title: string;
}
