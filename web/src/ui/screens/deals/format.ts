/**
 * Deals screen formatting: money, converted prices, dates and times, and deal ids.
 * The core versions (formatMoney, formatDisplayPrice) are still Plan 3 stubs on this branch, so these are local
 * copies of the same rules. Swap to the core exports once Plan 3 lands.
 */
import { CURRENCY_DIGITS, REGION_INTL_LOCALE, RETAILER_LABEL } from "../../../core";
import type { BookKey, ConcreteFormat, DisplayPrice, Money, Offer, RegionCode, RetailerCode } from "../../../engine/api";
import { decodeBookKey, encodeBookKey, type BookPrice } from "../../components";

const moneyFormats = new Map<string, Intl.NumberFormat>();

/** "$4.99", "£6.30", "¥1,200": Intl in the region's locale, with the currency's own decimals. */
export function formatMoney(m: Money, region: RegionCode): string {
  const locale = REGION_INTL_LOCALE[region] ?? "en-US";
  const digits = CURRENCY_DIGITS[m.currency] ?? 2;
  const id = `${locale}|${m.currency}`;
  let f = moneyFormats.get(id);
  if (!f) {
    f = new Intl.NumberFormat(locale, {
      style: "currency",
      currency: m.currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    moneyFormats.set(id, f);
  }
  return f.format(m.amount / 10 ** digits);
}

export interface PriceText {
  /** What to show: the region-currency value, or the charged price when it can't be converted. */
  amount: string;
  /** The charged price when `amount` is a conversion ("≈ £6.30 ($7.99)"). */
  original?: string;
  /** True when there is no exchange rate: `amount` is in the store's currency and the UI flags it. */
  unconvertible: boolean;
  /** The store's currency code, for the unconvertible flag. */
  currency: string;
}

export function priceText(p: DisplayPrice, region: RegionCode): PriceText {
  if (p.converted && !p.unconvertible) {
    return {
      amount: formatMoney(p.display, region),
      original: formatMoney(p.charged, region),
      unconvertible: false,
      currency: p.charged.currency,
    };
  }
  return { amount: formatMoney(p.unconvertible ? p.charged : p.display, region), unconvertible: p.unconvertible, currency: p.charged.currency };
}

/** The shortest honest price, "≈ £6.30" or "$4.99", for tight running text ("also: Kobo ≈ £2.35"). */
export function shortPrice(p: DisplayPrice, region: RegionCode): string {
  const t = priceText(p, region);
  return t.original ? `≈ ${t.amount}` : t.amount;
}

/**
 * The discount to show, or null. Shown only when the list price is known (a positive amount above the price, in the
 * charged currency) and the engine reports a discount: a missing or zero list price never shows a stamp, a struck
 * price, a "−%" or "List".
 */
export function shownDiscount(o: Offer): number | null {
  if (!listKnown(o)) return null;
  return o.discountPct > 0 && o.list.charged.amount > o.price.charged.amount ? o.discountPct : null;
}

/** True when the store gave a real list price for this offer. */
export function listKnown(o: Offer): boolean {
  return o.list.charged.amount > 0 && o.list.charged.currency === o.price.charged.currency;
}

/** True when one of these offers was found by that run (the contract's Latest: non-heartbeat rows with its id). */
export function foundInRun(offers: readonly Offer[], runId: number | null): boolean {
  return runId !== null && offers.some((o) => !o.observation.isHeartbeat && o.observation.runId === runId);
}

/** The store as the card and sheet name it: "Kobo" for both Kobo stores (the format is shown beside it). */
export function storeName(r: RetailerCode): string {
  return r === "kobo_ebook" || r === "kobo_audiobook" ? "Kobo" : RETAILER_LABEL[r];
}

/**
 * The BookCard price for an offer. The struck list price is in the store's currency when the price is a
 * conversion, so it reads against the charged price in brackets: "≈ £6.30 ($7.99) 47% off $14.99".
 */
export function offerPrice(o: Offer, region: RegionCode): BookPrice {
  const t = priceText(o.price, region);
  const pct = shownDiscount(o);
  return {
    amount: t.amount,
    original: t.original,
    list: pct !== null ? formatMoney(t.original || o.list.unconvertible ? o.list.charged : o.list.display, region) : undefined,
    discount: pct !== null ? `${pct}% off` : undefined,
  };
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** "just now", "5 min ago", "2 h ago", "3 days ago". */
export function timeAgo(at: number, now: number): string {
  const d = Math.max(0, now - at);
  if (d < MIN) return "just now";
  if (d < HOUR) return `${Math.floor(d / MIN)} min ago`;
  if (d < DAY) return `${Math.floor(d / HOUR)} h ago`;
  const days = Math.floor(d / DAY);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** "3h 12m", "45m", "under a minute" (the run pill's countdown style). */
export function countdown(ms: number): string {
  if (ms < MIN) return "under a minute";
  const h = Math.floor(ms / HOUR);
  const m = Math.floor((ms % HOUR) / MIN);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

const locale = (region: RegionCode) => REGION_INTL_LOCALE[region] ?? "en-US";

/** "13 Dec" / "Dec 13" in the region's order. */
export function shortDate(at: number, region: RegionCode): string {
  return new Date(at).toLocaleDateString(locale(region), { day: "numeric", month: "short" });
}

/** "9:02 AM" today; otherwise the short date. */
export function checkedAt(at: number, now: number, region: RegionCode): string {
  const a = new Date(at);
  const n = new Date(now);
  const sameDay = a.getFullYear() === n.getFullYear() && a.getMonth() === n.getMonth() && a.getDate() === n.getDate();
  return sameDay ? a.toLocaleTimeString(locale(region), { hour: "numeric", minute: "2-digit" }) : shortDate(at, region);
}

// ---- deal ids ------------------------------------------------------------------------------------------------------

export interface DealRef extends BookKey {
  format: ConcreteFormat;
}

/** One deal card's identity (book and format): "<book key>.<format>". Also the `deal` URL param. */
export function dealId(d: DealRef): string {
  return `${encodeBookKey(d)}.${d.format}`;
}

export function parseDealId(s: string | null): DealRef | null {
  if (!s) return null;
  const dot = s.lastIndexOf(".");
  const format = s.slice(dot + 1);
  if (dot < 1 || (format !== "audiobook" && format !== "ebook")) return null;
  const key = decodeBookKey(s.slice(0, dot));
  return key ? { ...key, format } : null;
}
