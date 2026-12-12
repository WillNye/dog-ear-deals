import { BOOKS_PER_OP, RETAILER_FORMAT } from "../../core";
import type { FormattedBookKey, ProviderCode, RegionCode, RetailerCode, TbrBook } from "../../core";
import type { SyncMarkers } from "../../db";
import type { OpRequest } from "../../schema/generated";
import { CONTINUATION_HEADROOM_BYTES, fitBatches, MAX_REQUEST_BYTES } from "../../transport/batching";

/** Op names, versions, providers and token needs, and the op args. Args follow Plan 2's proxy contracts
 *  (`proxy/dogear_proxy/contracts.py`), which forbid unknown keys. If Plan 2 changes names or args, only this file and
 *  decode.ts change. */
export type OpName = "amazon.register" | "amazon.deregister" | "audible.search" | "audible.wishlist" | "audible.library"
  | "kindle.findAsins" | "kindle.price" | "kindle.library" | "chirp.signIn" | "chirp.search" | "chirp.wishlist"
  | "chirp.library" | "librofm.signIn" | "librofm.findIsbns" | "librofm.price" | "librofm.wishlist" | "librofm.library"
  | "kobo.activateStart" | "kobo.activatePoll" | "kobo.search" | "kobo.wishlist" | "kobo.library" | "system.ping";

/** `optional`: the op runs without a sign-in, and sends the stored tokens while the connection is `connected`. */
export interface OpSpec { v: number; provider: ProviderCode | null; tokens: "required" | "optional" | "none"; idempotent: boolean }

const A = "amazon", C = "chirp", L = "librofm", K = "kobo";
const spec = (provider: ProviderCode | null, tokens: OpSpec["tokens"], idempotent: boolean): OpSpec =>
  ({ v: 1, provider, tokens, idempotent });

export const OPS: Readonly<Record<OpName, OpSpec>> = {
  "amazon.register": spec(A, "none", false),
  "amazon.deregister": spec(A, "required", false),
  "audible.search": spec(A, "required", true),
  "audible.wishlist": spec(A, "required", true),
  "audible.library": spec(A, "required", true),
  "kindle.findAsins": spec(A, "required", true),
  "kindle.price": spec(A, "required", true),
  "kindle.library": spec(A, "required", true),
  "chirp.signIn": spec(C, "none", false),
  "chirp.search": spec(C, "optional", true),        // Plan 2: anonymous without tokens; with them until Chirp rejects
  "chirp.wishlist": spec(C, "required", true),
  "chirp.library": spec(C, "required", true),
  "librofm.signIn": spec(L, "none", false),
  "librofm.findIsbns": spec(L, "required", true),
  "librofm.price": spec(L, "required", true),
  "librofm.wishlist": spec(L, "required", true),
  "librofm.library": spec(L, "required", true),
  "kobo.activateStart": spec(K, "none", false),
  "kobo.activatePoll": spec(K, "none", false),
  "kobo.search": spec(K, "required", true),
  "kobo.wishlist": spec(K, "required", true),
  "kobo.library": spec(K, "required", true),
  "system.ping": spec(null, "none", true),
};

export const PROVIDERS: readonly ProviderCode[] = ["amazon", "chirp", "librofm", "kobo"];
export const PROXY_API_VERSION = 1;

export const PRICE_OP: Readonly<Record<RetailerCode, OpName>> = {
  audible: "audible.search",
  kindle: "kindle.price",
  chirp: "chirp.search",
  librofm: "librofm.price",
  kobo_ebook: "kobo.search",
  kobo_audiobook: "kobo.search",
};
export const LIBRARY_OP: Readonly<Record<RetailerCode, OpName>> = {
  audible: "audible.library",
  kindle: "kindle.library",
  chirp: "chirp.library",
  librofm: "librofm.library",
  kobo_ebook: "kobo.library",
  kobo_audiobook: "kobo.library",
};
/** Kindle has no wishlist op. */
export const WISHLIST_OP: Readonly<Partial<Record<RetailerCode, OpName>>> = {
  audible: "audible.wishlist",
  chirp: "chirp.wishlist",
  librofm: "librofm.wishlist",
  kobo_ebook: "kobo.wishlist",
  kobo_audiobook: "kobo.wishlist",
};
/**
 * Library ops that can sync incrementally: the arg sent, the stored marker it comes from, and the `done.state` key the
 * next marker comes from (Plan 2 `DoneState`). Audible's `since` was confirmed live (decision 11 revisited), so it is
 * on. `done.state.incremental` (decodeIncremental) says whether the proxy honoured the arg.
 */
export const LIBRARY_INCREMENTAL: Readonly<Partial<Record<OpName, { arg: string; marker: keyof SyncMarkers; state: string }>>> = {
  "kobo.library": { arg: "syncToken", marker: "koboSyncToken", state: "syncToken" },
  "kindle.library": { arg: "since", marker: "kindleNewestAsin", state: "newestAsin" },
  "audible.library": { arg: "since", marker: "audibleSince", state: "newestPurchaseMs" },
};

// Plan 2 arg limits (contracts.py). BOOKS_PER_OP (50) equals MAX_BOOKS and is under MAX_ASINS and MAX_ISBNS;
// KINDLE_PRICE_BATCH (100) is under MAX_ASINS.
export const QUERY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
export const ASIN_PATTERN = /^[A-Z0-9]{10}$/;
export const ISBN_PATTERN = /^(?:\d{13}|\d{9}[\dX])$/;
export const MAX_ASINS = 300;
export const MAX_ISBNS = 100;
export const BOOK_TITLE_MAX = 300;
export const BOOK_AUTHORS_MAX = 500;

/** One entry of a `books[]` batch arg (Plan 2 `BookQuery`; no other keys are allowed). Every outcome echoes `key`. */
export interface BookArg { key: string; title: string; authors: string }

/** 32-bit FNV-1a over UTF-16 code units, with a seed. */
function fnv1a(s: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * The batch key of a book: "b" + 16 hex digits hashed from its exact title, authors and format. It is deterministic,
 * so a resumed batch sends the same keys, and it matches Plan 2's `^[A-Za-z0-9_.:-]{1,64}$` (`formatKey` contains
 * U+001F and can be longer than 64 characters). Keys must be unique within a batch, or the proxy rejects the whole
 * batch: dedupe on the key before batching.
 */
export function queryKey(b: FormattedBookKey): string {
  const s = JSON.stringify([b.title, b.authors, b.format]);
  return `b${fnv1a(s, 0x811c9dc5).toString(16).padStart(8, "0")}${fnv1a(s, 0x050c5d1f).toString(16).padStart(8, "0")}`;
}

const codePoints = (s: string, max: number) => [...s].slice(0, max).join("");

/** `{ key: queryKey(b), title, authors }`, with title and authors cut to Plan 2's 300 and 500 characters. */
export function bookArg(b: TbrBook): BookArg {
  return { key: queryKey(b), title: codePoints(b.title, BOOK_TITLE_MAX), authors: codePoints(b.authors, BOOK_AUTHORS_MAX) };
}

/** Whether a book can be sent in a `books[]` batch: Plan 2 requires a title, and one empty title fails the batch. */
export function searchable(b: Pick<TbrBook, "title">): boolean {
  return b.title !== "";
}

/** `{ books }` for `kindle.findAsins` and `librofm.findIsbns`, deduped on the key. Unsearchable books are left out. */
export function lookupArgs(books: readonly TbrBook[]): { books: BookArg[] } {
  return { books: uniqueBy(books.filter(searchable).map(bookArg), (b) => b.key) };
}

/**
 * The key a price outcome for `b` at `r` echoes: the ASIN for `kindle.price`, the ISBN for `librofm.price`, otherwise
 * queryKey(b). null when the book has no valid identifier for that op, so it can't be priced there.
 */
export function priceKey(r: RetailerCode, b: TbrBook): string | null {
  if (r === "kindle") return b.ebookAsin !== null && ASIN_PATTERN.test(b.ebookAsin) ? b.ebookAsin : null;
  if (r === "librofm") return b.audiobookIsbn !== null && ISBN_PATTERN.test(b.audiobookIsbn) ? b.audiobookIsbn : null;
  return searchable(b) ? queryKey(b) : null;
}

/**
 * The args of PRICE_OP[r] for one batch:
 * - kindle → `{ asins }` and librofm → `{ isbns }`: the books' valid identifiers, deduped (several books can share one);
 * - kobo_ebook / kobo_audiobook → `{ books, format }`, where `format` is RETAILER_FORMAT[r];
 * - audible, chirp → `{ books }`.
 * Books without a priceKey are left out. The caller must not send an empty batch (Plan 2 requires at least one).
 */
export function priceArgs(r: RetailerCode, books: readonly TbrBook[]): Record<string, unknown> {
  if (r === "kindle") return { asins: uniqueKeys(r, books) };
  if (r === "librofm") return { isbns: uniqueKeys(r, books) };
  const args = lookupArgs(books);
  return r === "kobo_ebook" || r === "kobo_audiobook" ? { ...args, format: RETAILER_FORMAT[r] } : args;
}

function uniqueKeys(r: RetailerCode, books: readonly TbrBook[]): string[] {
  return [...new Set(books.map((b) => priceKey(r, b)).filter((k): k is string => k !== null))];
}

function uniqueBy<T>(items: readonly T[], key: (t: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((t) => (seen.has(key(t)) ? false : (seen.add(key(t)), true)));
}

/**
 * Room a batch keeps for the stored tokens the op runner adds to the request after batching (Amazon's bundle, with
 * its device key and cookies, is the largest at a few KB).
 */
export const TOKEN_ALLOWANCE_BYTES = 16_384;

/**
 * ASINs per `kindle.price` op: the proxy asks Amazon for offers 100 ASINs at a time (OFFERS_BATCH_SIZE), so a batch
 * of 100 is one full offers request rather than two half-full ones. Under Plan 2's MAX_ASINS.
 */
export const KINDLE_PRICE_BATCH = 100;

/** Units per op where it isn't BOOKS_PER_OP. */
const UNITS_PER_OP: Readonly<Partial<Record<OpName, number>>> = { "kindle.price": KINDLE_PRICE_BATCH };

/**
 * Splits `units` (books, refs), in order, into the batches of `op`: at most BOOKS_PER_OP each (KINDLE_PRICE_BATCH for
 * `kindle.price`), and small enough that
 * the request (with `args(batch)`, room for tokens and for what a continuation adds) stays within the proxy's body
 * limit. Long accented or CJK titles otherwise make a whole batch a 413. Deterministic, so a resumed run gets the same
 * batches (and batch keys) from the same TBR.
 */
export function bookBatches<T>(op: OpName, units: readonly T[], args: (batch: T[]) => Record<string, unknown>, locale: RegionCode): T[][] {
  const build = (batch: T[]): OpRequest => ({ op, v: OPS[op].v, locale, args: args(batch), cursor: null });
  const max = UNITS_PER_OP[op] ?? BOOKS_PER_OP;
  return fitBatches(units, max, build, MAX_REQUEST_BYTES - CONTINUATION_HEADROOM_BYTES - TOKEN_ALLOWANCE_BYTES);
}

/** Args for a library op. Only an incremental sync of an op in LIBRARY_INCREMENTAL with a stored marker sends it. */
export function libraryArgs(op: OpName, kind: "full" | "incremental", markers: SyncMarkers): Record<string, unknown> {
  const inc = LIBRARY_INCREMENTAL[op];
  if (kind !== "incremental" || !inc) return {};
  const value = markers[inc.marker];
  return value === null || value === undefined ? {} : { [inc.arg]: value };
}
