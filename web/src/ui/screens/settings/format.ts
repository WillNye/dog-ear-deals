import { formatCount } from "../../components/formatCount";
import type { CurrencyCode, Money } from "../../../engine/api";
import { fromMajor } from "../onboarding/format";

// Money formatting comes from setup (screens/onboarding/format), so both editors write prices the same way.

/** Short, unambiguous symbol for summaries: "prices in US$". */
export const CURRENCY_TAG: Readonly<Record<CurrencyCode, string>> = {
  USD: "US$", CAD: "CA$", GBP: "£", AUD: "A$", NZD: "NZ$", EUR: "€", JPY: "¥", INR: "₹", BRL: "R$",
};

/** "Prices in US dollars". */
export const CURRENCY_NAME: Readonly<Record<CurrencyCode, string>> = {
  USD: "US dollars", CAD: "Canadian dollars", GBP: "British pounds", AUD: "Australian dollars",
  NZD: "New Zealand dollars", EUR: "euros", JPY: "Japanese yen", INR: "Indian rupees", BRL: "Brazilian reais",
};

/**
 * The price cap's bounds, in whole units: setup's price stepper rule (1 to 500, or 100 to 20,000 yen). Rupees get the
 * yen range too, since the default rupee cap (600) is already above 500. Setup keeps its bounds inline in
 * CriteriaSentence; a shared PRICE_CAP_BOUNDS next to MIN_DISCOUNT_BOUNDS in core would serve both.
 */
export function priceBounds(currency: CurrencyCode): { min: number; max: number } {
  return currency === "JPY" || currency === "INR" ? { min: currency === "JPY" ? 100 : 10, max: 20_000 } : { min: 1, max: 500 };
}

/**
 * Parses what the reader typed into the price field: whole units only, like setup's stepper. Accepts "8", "$8" and
 * spaces. Returns null when it isn't a whole number inside the bounds.
 */
export function parsePriceInput(text: string, currency: CurrencyCode): Money | null {
  const cleaned = text.replace(/[\s$€£¥₹]|R\$|[A-Z]/g, "").replace(/[.,]0+$/, "");
  if (!/^\d{1,6}$/.test(cleaned)) return null;
  const major = Number(cleaned);
  const { min, max } = priceBounds(currency);
  if (major < min || major > max) return null;
  return fromMajor(major, currency);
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
