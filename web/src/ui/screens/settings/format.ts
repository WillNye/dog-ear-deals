import { CURRENCY_DIGITS, REGION_CURRENCY, REGION_INTL_LOCALE } from "../../../core";
import { formatCount } from "../../components/formatCount";
import type { CurrencyCode, Minor, Money, RegionCode } from "../../../engine/api";

// Local money and date formatting. The core helpers (formatMoney and friends) are still Plan 3 stubs that throw.

const scale = (c: CurrencyCode) => 10 ** CURRENCY_DIGITS[c];

/** "$8.00" in the region's own style ("8,00 €" in France). */
export function formatMoney(m: Money, region: RegionCode): string {
  return new Intl.NumberFormat(REGION_INTL_LOCALE[region], { style: "currency", currency: m.currency }).format(
    m.amount / scale(m.currency),
  );
}

/** "$8" for whole amounts, "$7.50" otherwise: the short form used inside sentences and quick picks. */
export function formatMoneyShort(m: Money, region: RegionCode): string {
  const whole = m.amount % scale(m.currency) === 0;
  return new Intl.NumberFormat(REGION_INTL_LOCALE[region], {
    style: "currency",
    currency: m.currency,
    minimumFractionDigits: whole ? 0 : CURRENCY_DIGITS[m.currency],
    maximumFractionDigits: CURRENCY_DIGITS[m.currency],
  }).format(m.amount / scale(m.currency));
}

/** The symbol the region writes before or after a price ("$", "€", "£", "R$"). */
export function currencySymbol(region: RegionCode): string {
  const currency = REGION_CURRENCY[region];
  const parts = new Intl.NumberFormat(REGION_INTL_LOCALE[region], { style: "currency", currency }).formatToParts(1);
  return parts.find((p) => p.type === "currency")?.value ?? currency;
}

/** Short, unambiguous symbol for summaries: "prices in US$". */
export const CURRENCY_TAG: Readonly<Record<CurrencyCode, string>> = {
  USD: "US$", CAD: "CA$", GBP: "£", AUD: "A$", NZD: "NZ$", EUR: "€", JPY: "¥", INR: "₹", BRL: "R$",
};

/** "Prices in US dollars". */
export const CURRENCY_NAME: Readonly<Record<CurrencyCode, string>> = {
  USD: "US dollars", CAD: "Canadian dollars", GBP: "British pounds", AUD: "Australian dollars",
  NZD: "New Zealand dollars", EUR: "euros", JPY: "Japanese yen", INR: "Indian rupees", BRL: "Brazilian reais",
};

/** Quick price picks per currency, in whole units (the mockup's $5 · $8 · $10 · $15). */
export const QUICK_PRICES: Readonly<Record<CurrencyCode, readonly number[]>> = {
  USD: [5, 8, 10, 15], CAD: [5, 10, 12, 15], GBP: [5, 8, 10, 15], AUD: [8, 12, 15, 20], NZD: [8, 12, 15, 20],
  EUR: [5, 8, 10, 15], JPY: [500, 800, 1200, 1500], INR: [300, 600, 800, 1000], BRL: [20, 40, 50, 80],
};

export function majorToMinor(major: number, currency: CurrencyCode): Minor {
  return Math.round(major * scale(currency));
}

/** The price field's text for a saved amount: "8" or "7.50" (always with a dot; the field accepts a comma too). */
export function minorToInput(m: Money): string {
  const digits = CURRENCY_DIGITS[m.currency];
  const major = m.amount / scale(m.currency);
  return m.amount % scale(m.currency) === 0 ? String(major) : major.toFixed(digits);
}

/**
 * Parses what the reader typed into the price field. Accepts "8", "8.5", "8,50", "$8" and spaces. Returns null when
 * it isn't a number with at most the currency's decimals.
 */
export function parsePriceInput(text: string, currency: CurrencyCode): Minor | null {
  const cleaned = text.replace(/[^\d.,]/g, "").replace(",", ".");
  if (!cleaned) return null;
  const digits = CURRENCY_DIGITS[currency];
  const pattern = digits === 0 ? /^\d{1,7}$/ : /^\d{0,7}(\.\d{0,2})?$/;
  if (!pattern.test(cleaned) || cleaned === ".") return null;
  return majorToMinor(Number(cleaned), currency);
}

const DAY = 86_400_000;

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** "9:02 AM" */
export function formatTime(t: number): string {
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(t);
}

/** "28 Nov", or "28 Nov 2025" when it isn't this year. */
export function formatDay(t: number, now = Date.now()): string {
  const sameYear = new Date(t).getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) }).format(t);
}

/** "2 Dec 2026" */
export function formatDate(t: number): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(t);
}

/** "Today 9:02 AM", "Yesterday 9:15 PM", "8 Dec, 7:48 AM". */
export function formatWhen(t: number, now = Date.now()): string {
  const days = Math.round((startOfDay(now) - startOfDay(t)) / DAY);
  if (days === 0) return `Today ${formatTime(t)}`;
  if (days === 1) return `Yesterday ${formatTime(t)}`;
  return `${formatDay(t, now)}, ${formatTime(t)}`;
}

/** "6.8 MB" */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, "")} ${units[i]}`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}
