import { normalizeTitle, REGION_CURRENCY, RETAILER_FORMAT, RETAILERS } from "../../core";
import type {
  ConcreteFormat, CurrencyCode, CustomDeal, OwnedBookInput, RegionCode, RetailerBookKey, RetailerCode, WishlistItemInput,
} from "../../core";
import type { SyncMarkers } from "../../db";
import { ASIN_PATTERN, LIBRARY_INCREMENTAL, type OpName } from "./catalog";

/**
 * The only reader of op item payloads. Wire shapes follow Plan 2's proxy contracts
 * (`proxy/dogear_proxy/contracts.py`: `PriceOutcome`, `MatchOutcome`, `WishlistItem`, `DoneState`; `LibraryItem` in
 * schemas). Every decoder returns null for a malformed item and never throws, so a caller can drop the item and
 * count it in one warning per op. If Plan 2 changes an item shape, only this file changes.
 *
 * Rules:
 * - A non-object, a wrong-typed field, or an unknown `status`, `retailer`, `format` or `reason` rejects the item.
 *   Nullable fields may be null or absent.
 * - Minor-unit prices are integers ≥ 0. A `priced` outcome needs `currentPrice`; any other status carries no prices.
 * - Fields with their own fallback never reject: an unknown currency is null, a URL that isn't `https://` is null,
 *   an ASIN that isn't 10 upper-case letters or digits is null, and ISBNs keep their digits only.
 * - Decoders check an item on its own. They don't check that `retailer` fits the op, or that `key` was in the
 *   request: callers (the op steps) must cross-check both.
 */

const CURRENCY_SET: Record<CurrencyCode, true> = {
  USD: true, EUR: true, GBP: true, CAD: true, AUD: true, NZD: true, JPY: true, INR: true, BRL: true,
};
/** Every CurrencyCode; a new one is a compile error until it is added. */
export const CURRENCIES: readonly CurrencyCode[] = Object.keys(CURRENCY_SET) as CurrencyCode[];
const FORMATS: readonly ConcreteFormat[] = ["audiobook", "ebook"];
const PRICE_STATUSES = ["priced", "unknown", "skip"] as const;
const LOOKUP_STATUSES = ["found", "not_found", "skip"] as const;
const POLL_STATUSES = ["pending", "complete"] as const;
const WISHLIST_RETAILERS: readonly RetailerCode[] = RETAILERS.filter((r) => r !== "kindle");

/** Why an outcome is not found or priced (Plan 2 `OutcomeReason`). */
export type OutcomeReason = "not_found" | "no_match" | "not_for_sale" | "throttled" | "unavailable" | "no_offer" | "rejected";
export const OUTCOME_REASONS: readonly OutcomeReason[] =
  ["not_found", "no_match", "not_for_sale", "throttled", "unavailable", "no_offer", "rejected"];

type Obj = Record<string, unknown>;
const INVALID = Symbol("invalid");

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function oneOf<T extends string>(v: unknown, allowed: readonly T[]): v is T {
  return typeof v === "string" && (allowed as readonly string[]).includes(v);
}
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v !== "";
const httpsUrl = (v: unknown): string | null => (typeof v === "string" && v.startsWith("https://") ? v : null);
const asin = (v: unknown): string | null => (typeof v === "string" && ASIN_PATTERN.test(v) ? v : null);
const currency = (v: unknown): CurrencyCode | null => (oneOf(v, CURRENCIES) ? v : null);

/** A nullable minor-unit field: absent or null → null; an integer ≥ 0; anything else is INVALID. */
function minor(o: Obj, key: string): number | null | typeof INVALID {
  const v = o[key];
  if (v === null || v === undefined) return null;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : INVALID;
}

/** A nullable reason: absent or null → null; one of OUTCOME_REASONS; anything else is INVALID. */
function reasonOf(o: Obj): OutcomeReason | null | typeof INVALID {
  const v = o.reason;
  if (v === null || v === undefined) return null;
  return oneOf(v, OUTCOME_REASONS) ? v : INVALID;
}

/** Number or string; strips a trailing ".0" (a floatified ISBN) and keeps [0-9]. Nothing left → null. */
export function digitsOnly(v: unknown): string | null {
  let s: string;
  if (typeof v === "number") s = Number.isFinite(v) ? String(v) : "";
  else if (typeof v === "string") s = v;
  else return null;
  const digits = s.replace(/\.0$/, "").replace(/[^0-9]/g, "");
  return digits === "" ? null : digits;
}

/** The currency to assume when an outcome reports none we know: Chirp charges in USD everywhere. */
export function fallbackCurrency(r: RetailerCode, region: RegionCode): CurrencyCode {
  return r === "chirp" ? "USD" : REGION_CURRENCY[region];
}

/**
 * A decoded price outcome. Field names are the engine's, not the wire's:
 * `kind` ← `status`, `ref` ← `key` (the book's queryKey, or the ASIN / ISBN for kindle.price / librofm.price),
 * `listMinor` / `currentMinor` / `altMinor` ← `listPrice` / `currentPrice` / `altPrice`, `audiblePlus` ←
 * `plusCatalog === true`. Plan 2 reports no custom deals, so `customDeal` is always null for now.
 */
export interface PriceOutcome {
  kind: "priced" | "unknown" | "skip"; ref: string; retailer: RetailerCode; format: ConcreteFormat;
  currency: CurrencyCode | null;
  listMinor: number | null; currentMinor: number | null; altMinor: number | null; audiblePlus: boolean;
  productUrl: string | null; imageUrl: string | null; customDeal: CustomDeal | null; reason: OutcomeReason | null;
}

export function decodePriceOutcome(data: unknown): PriceOutcome | null {
  if (!isObj(data)) return null;
  const { status, key, retailer, format, plusCatalog } = data;
  if (!oneOf(status, PRICE_STATUSES) || !nonEmpty(key) || !oneOf(retailer, RETAILERS)) return null;
  if (!oneOf(format, FORMATS) || format !== RETAILER_FORMAT[retailer]) return null;
  if (plusCatalog !== undefined && plusCatalog !== null && typeof plusCatalog !== "boolean") return null;
  const listMinor = minor(data, "listPrice");
  const currentMinor = minor(data, "currentPrice");
  const altMinor = minor(data, "altPrice");
  const reason = reasonOf(data);
  if (listMinor === INVALID || currentMinor === INVALID || altMinor === INVALID || reason === INVALID) return null;
  if (status === "priced" && currentMinor === null) return null;
  if (status !== "priced" && (listMinor !== null || currentMinor !== null || altMinor !== null)) return null;
  return {
    kind: status, ref: key, retailer, format, currency: currency(data.currency), listMinor, currentMinor, altMinor,
    audiblePlus: plusCatalog === true, productUrl: httpsUrl(data.productUrl), imageUrl: httpsUrl(data.imageUrl),
    customDeal: null, reason,
  };
}

/** A decoded `kindle.findAsins` / `librofm.findIsbns` outcome: `kind` ← `status` (`not_found` → "unknown"),
 *  `ref` ← `key`. */
export interface LookupOutcome {
  kind: "found" | "unknown" | "skip"; ref: string; ebookAsin: string | null; audiobookIsbn: string | null;
  imageUrl: string | null; reason: OutcomeReason | null;
}

/** A `found` outcome must keep at least one valid identifier after cleaning. */
export function decodeLookupOutcome(data: unknown): LookupOutcome | null {
  if (!isObj(data) || !oneOf(data.status, LOOKUP_STATUSES) || !nonEmpty(data.key)) return null;
  const reason = reasonOf(data);
  if (reason === INVALID) return null;
  const ebookAsin = asin(data.ebookAsin), audiobookIsbn = digitsOnly(data.audiobookIsbn);
  if (data.status === "found" && ebookAsin === null && audiobookIsbn === null) return null;
  return {
    kind: data.status === "not_found" ? "unknown" : data.status, ref: data.key, ebookAsin, audiobookIsbn,
    imageUrl: httpsUrl(data.imageUrl), reason,
  };
}

/** The LibraryItem shape, shared by library and wishlist items. The title is normalized last, so cheap checks reject
 *  first; an empty normalized title rejects. */
function decodeBookItem(data: unknown, retailers: readonly RetailerCode[]): OwnedBookInput | null {
  if (!isObj(data)) return null;
  const { retailer, format, authors, title } = data;
  if (!oneOf(retailer, retailers) || !oneOf(format, FORMATS) || typeof authors !== "string" || typeof title !== "string") return null;
  const normalized = normalizeTitle(title);
  if (normalized === "") return null;
  return {
    title: normalized, authors, retailer, format, ebookAsin: asin(data.ebookAsin),
    audiobookIsbn: digitsOnly(data.audiobookIsbn), imageUrl: httpsUrl(data.imageUrl),
  };
}

/** A library item. Removed books never come as items (contract §4.1): see decodeRemoved. */
export function decodeLibraryItem(data: unknown): OwnedBookInput | null {
  return decodeBookItem(data, RETAILERS);
}

/**
 * `done.state.removed` (Plan 2 `RemovedBook[]`, Kobo): the books a library sync reported as returned or refunded, as
 * retailer keys. `key` is the retailer; the title is normalized like a library item's, so it matches the stored row.
 * Malformed entries are dropped.
 */
export function decodeRemoved(state: Record<string, unknown> | null | undefined): RetailerBookKey[] {
  const removed = isObj(state) ? state.removed : null;
  if (!Array.isArray(removed)) return [];
  const out: RetailerBookKey[] = [];
  for (const r of removed) {
    if (!isObj(r) || !oneOf(r.key, RETAILERS) || typeof r.title !== "string" || typeof r.authors !== "string") continue;
    const title = normalizeTitle(r.title);
    if (title === "") continue;
    out.push({ title, authors: r.authors, retailer: r.key, format: RETAILER_FORMAT[r.key] });
  }
  return out;
}

/** `done.state.onlyOnSale`: the wishlist lists only some books (Chirp: those on sale). */
export function decodeOnlyOnSale(state: Record<string, unknown> | null | undefined): boolean {
  return isObj(state) && state.onlyOnSale === true;
}

/** A wishlist item (Plan 2 `WishlistItem`: the LibraryItem shape without Kindle). */
export function decodeWishlistItem(data: unknown): { retailer: RetailerCode; item: WishlistItemInput } | null {
  const b = decodeBookItem(data, WISHLIST_RETAILERS);
  if (!b) return null;
  const { title, authors, format, ebookAsin, audiobookIsbn, imageUrl } = b;
  return { retailer: b.retailer, item: { title, authors, format, ebookAsin, audiobookIsbn, imageUrl } };
}

/**
 * The next incremental-sync marker of a library op, per LIBRARY_INCREMENTAL, from its final `done.state`: Kobo's
 * `syncToken` (null clears it: the next sync is full), Kindle's `newestAsin` (a valid ASIN) and Audible's
 * `newestPurchaseMs` (an integer ≥ 0). No marker found → `{}`, so the stored one stays.
 */
export function decodeLibraryState(op: OpName, state: Record<string, unknown> | null | undefined): Partial<SyncMarkers> {
  const inc = LIBRARY_INCREMENTAL[op];
  if (!inc || !isObj(state)) return {};
  const v = state[inc.state];
  const out: Partial<SyncMarkers> = {};
  if (inc.marker === "audibleSince") {
    if (typeof v === "number" && Number.isInteger(v) && v >= 0) out.audibleSince = v;
  } else if (inc.marker === "kindleNewestAsin") {
    const a = asin(v);
    if (a !== null) out.kindleNewestAsin = a;
  } else if (nonEmpty(v)) {
    out[inc.marker] = v;
  } else if (v === null && inc.marker === "koboSyncToken") {
    out.koboSyncToken = null; // Kobo: the next sync is a full one
  }
  return out;
}

/** `done.state.incremental`: whether a library op honoured `since` / `syncToken`. null when not reported. */
export function decodeIncremental(state: Record<string, unknown> | null | undefined): boolean | null {
  return isObj(state) && typeof state.incremental === "boolean" ? state.incremental : null;
}

/** The `kobo.activateStart` item. Both URLs must be https; every field is a non-empty string. */
export function decodeKoboActivation(data: unknown): { activationUrl: string; code: string; pollUrl: string; deviceId: string; serialNumber: string } | null {
  if (!isObj(data)) return null;
  const activationUrl = httpsUrl(data.activationUrl), pollUrl = httpsUrl(data.pollUrl);
  const { code, deviceId, serialNumber } = data;
  if (!activationUrl || !pollUrl || !nonEmpty(code) || !nonEmpty(deviceId) || !nonEmpty(serialNumber)) return null;
  return { activationUrl, code, pollUrl, deviceId, serialNumber };
}

export function decodeKoboPollStatus(data: unknown): "pending" | "complete" | null {
  return isObj(data) && oneOf(data.status, POLL_STATUSES) ? data.status : null;
}
