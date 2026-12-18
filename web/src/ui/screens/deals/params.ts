/**
 * Deals URL state. Everything a reader can change (mode, search, filters, sort) lives in the search params, so Back,
 * reload and shared links keep the place. BookCollection owns page / size / view; `deal` is the open deal sheet.
 */
import { CURRENCY_DIGITS, RETAILERS } from "../../../core";
import type { ConcreteFormat, CurrencyCode, DealSort, DealsQuery, Minor, RetailerCode, SortDir, Window } from "../../../engine/api";
import { PRICE_CAP_BOUNDS, fromMajor } from "../../components";

export type DealMode = "latest" | "all";

export interface DealFilters {
  mode: DealMode;
  /** Search text (title words and author names). */
  q: string;
  format: ConcreteFormat | null;
  retailers: RetailerCode[];
  /** "" any deal; "regular" price drops only (no custom deals); "custom:<type>" one custom deal type. */
  type: string;
  /** Extra max price in the region's minor units, or null. */
  max: number | null;
  sort: DealSort;
}

/** The params this screen owns. Their values are the collection's data identity. */
export const FILTER_PARAMS = ["mode", "q", "format", "retailer", "type", "max", "sort"] as const;
/** The open deal sheet: `?deal=<book key>.<format>`. Not part of the data identity. */
export const DEAL_PARAM = "deal";

export const DEFAULT_MODE: DealMode = "latest";
export const DEFAULT_SORT: DealSort = "discount";

export const SORTS: { value: DealSort; label: string; dir: SortDir }[] = [
  { value: "discount", label: "Biggest discount", dir: "desc" },
  { value: "price", label: "Lowest price", dir: "asc" },
  { value: "found", label: "Newest first", dir: "desc" },
  { value: "title", label: "Title A–Z", dir: "asc" },
  { value: "retailer", label: "Retailer", dir: "asc" },
];

const isSort = (v: string | null): v is DealSort => SORTS.some((s) => s.value === v);
const isRetailer = (v: string): v is RetailerCode => (RETAILERS as readonly string[]).includes(v);

export function parseFilters(p: URLSearchParams): DealFilters {
  const format = p.get("format");
  const max = Number(p.get("max"));
  const type = p.get("type") ?? "";
  const sort = p.get("sort");
  return {
    mode: p.get("mode") === "all" ? "all" : "latest",
    q: p.get("q") ?? "",
    format: format === "audiobook" || format === "ebook" ? format : null,
    retailers: [...new Set(p.getAll("retailer").filter(isRetailer))],
    type: type === "regular" || (type.startsWith("custom:") && type.length > 7) ? type : "",
    max: Number.isInteger(max) && max > 0 ? max : null,
    sort: isSort(sort) ? sort : DEFAULT_SORT,
  };
}

/** The filter params only, in a stable order: the collection's data identity (sheet and paging excluded). */
export function filtersKey(p: URLSearchParams): string {
  const out = new URLSearchParams();
  for (const k of FILTER_PARAMS) for (const v of [...p.getAll(k)].sort()) out.append(k, v);
  return out.toString();
}

/** The engine query for one window of the current filters, in a given mode. */
export function toDealsQuery(f: DealFilters, window: Window, mode: DealMode = f.mode): DealsQuery {
  const q: DealsQuery = {
    mode,
    sort: f.sort,
    dir: SORTS.find((s) => s.value === f.sort)?.dir ?? "desc",
    window,
  };
  const search = f.q.trim();
  if (search) q.search = search;
  if (f.format) q.formats = [f.format];
  if (f.retailers.length) q.retailers = f.retailers;
  if (f.type === "regular") q.dealType = { exclude: true };
  else if (f.type.startsWith("custom:")) q.dealType = { only: f.type.slice(7) };
  if (f.max !== null) q.maxPrice = f.max;
  return q;
}

/** True when any filter or search narrows the list (mode and sort don't). */
export function isFiltered(f: DealFilters): boolean {
  return !!f.q.trim() || f.format !== null || f.retailers.length > 0 || f.type !== "" || f.max !== null;
}

/** The setFilters update that clears search and every filter (keeps mode and sort). */
export const CLEAR_FILTERS = { q: null, format: null, retailer: null, type: null, max: null } as const;

// ---- the max-price field ---------------------------------------------------------------------------------------------

/** The highest max price the field takes, in minor units: the criteria editors' own top price for the currency. */
export function maxPriceLimit(currency: CurrencyCode): Minor {
  return fromMajor(PRICE_CAP_BOUNDS[currency].max, currency).amount;
}

/**
 * The max-price field's text: "" (any price), or minor units, or "invalid". Takes "8", "8.5", "8,50", "$7.99" and
 * grouped thousands ("1,500" yen); decimals only up to the currency's own (none for yen). Zero and anything above
 * maxPriceLimit are invalid.
 */
export function parseMaxPrice(text: string, currency: CurrencyCode): Minor | null | "invalid" {
  const raw = text.replace(/[\s\u00a0$€£¥₹]|R\$/g, "");
  if (!raw) return null;
  const digits = CURRENCY_DIGITS[currency];
  // Yen-like currencies have no decimals, so a separator there groups thousands ("1,500", "20.000").
  const plain = digits === 0 && /^\d{1,3}([.,])\d{3}(\1\d{3})*$/.test(raw) ? raw.replace(/[.,]/g, "") : raw;
  const m = /^(\d{1,7})(?:[.,](\d*))?$/.exec(plain);
  if (!m || (m[2] ?? "").length > digits) return "invalid";
  const whole = m[1];
  const frac = m[2] ?? "";
  const minor = Number(whole) * 10 ** digits + (frac ? Number(frac.padEnd(digits, "0")) : 0);
  if (!Number.isSafeInteger(minor) || minor <= 0 || minor > maxPriceLimit(currency)) return "invalid";
  return minor;
}

/** The field's text for a max price from the URL: "10" for 1000 cents, "4.99", "1500" yen. */
export function maxPriceText(minor: Minor | null, currency: CurrencyCode): string {
  if (minor === null) return "";
  const digits = CURRENCY_DIGITS[currency];
  if (digits === 0 || minor % 100 === 0) return String(minor / 10 ** digits);
  return (minor / 100).toFixed(2);
}
