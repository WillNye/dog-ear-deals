import { CURRENCY_DIGITS, REGION_INTL_LOCALE } from "../../../core";
import type { BookKey, DisplayPrice, Money, RegionCode } from "../../../engine/api";
import type { BookPrice } from "../../components";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const count = new Intl.NumberFormat("en");

/** "1,240". */
export function formatCount(n: number): string {
  return count.format(n);
}

/** "1 book", "1,240 books". */
export function books(n: number): string {
  return `${formatCount(n)} ${n === 1 ? "book" : "books"}`;
}

/** Integer minor units to a currency string in the region's locale: "$4.99", "CA$10.99", "¥800". */
export function formatMoney(m: Money, region: RegionCode | null): string {
  const locale = region ? REGION_INTL_LOCALE[region] : "en-US";
  return new Intl.NumberFormat(locale, { style: "currency", currency: m.currency }).format(
    m.amount / 10 ** CURRENCY_DIGITS[m.currency],
  );
}

/** A deal price for BookCard: "≈ £6.30 ($7.99)" when converted, else "$4.99"; plus the "72% off" stamp. */
export function bookPrice(p: DisplayPrice, discountPct: number, region: RegionCode | null): BookPrice {
  return {
    amount: formatMoney(p.display, region),
    original: p.converted ? formatMoney(p.charged, region) : undefined,
    discount: discountPct > 0 ? `${discountPct}% off` : undefined,
  };
}

/** "just now", "5m ago", "2h ago", "1d ago", then a date. */
export function ago(at: number, now: number): string {
  const d = Math.max(0, now - at);
  if (d < MINUTE) return "just now";
  if (d < HOUR) return `${Math.floor(d / MINUTE)}m ago`;
  if (d < DAY) return `${Math.floor(d / HOUR)}h ago`;
  if (d < 7 * DAY) return `${Math.floor(d / DAY)}d ago`;
  return `on ${shortDate(at, now)}`;
}

/** "Dec 2", or "Dec 2, 2025" outside the current year. */
export function shortDate(at: number, now: number = Date.now()): string {
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Date(at).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  });
}

/**
 * The /book/:key route key: base64url(JSON [title, authors]) per the web contract (core's encodeBookKey is still a
 * Plan 3 stub, so this is a local copy of the same encoding).
 */
export function encodeBookKey(b: BookKey): string {
  const bytes = new TextEncoder().encode(JSON.stringify([b.title, b.authors]));
  let bin = "";
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Library shelf tag: "AUD" over the first three letters of the author's surname, like a call number. */
export function callNumber(retailerLabel: string, authors: string): { shelf: string; mark: string } {
  const first = authors.split(/,|&| and /)[0]?.trim() ?? "";
  const surname = first.split(/\s+/).filter(Boolean).pop() ?? "";
  const letters = surname.normalize("NFD").replace(/[^A-Za-z]/g, "");
  return { shelf: retailerLabel.slice(0, 3).toUpperCase(), mark: (letters.slice(0, 3) || "—").toUpperCase() };
}
