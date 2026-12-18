/**
 * Dates and times as every screen writes them: one relative style ("2h ago"), one date style ("Dec 2" in the US,
 * "2 Dec" elsewhere), one clock. Dates follow the reader's region in English (the UI's language), so a US reader
 * sees "Dec 2" on every screen and a UK reader "2 Dec". Pure functions: pass `now` in.
 */
import type { RegionCode } from "../../engine/api";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The English locale whose date order matches the region (the copy is English everywhere). */
const DATE_LOCALE: Readonly<Partial<Record<RegionCode, string>>> = {
  us: "en-US", ca: "en-CA", uk: "en-GB", au: "en-AU", in: "en-IN",
};
export function dateLocale(region: RegionCode | null | undefined): string {
  if (!region) return "en-US";
  return DATE_LOCALE[region] ?? "en-GB";
}

const formats = new Map<string, Intl.DateTimeFormat>();
function fmt(locale: string, o: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(o)}`;
  let f = formats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, o);
    formats.set(key, f);
  }
  return f;
}

const startOfDay = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
/** Calendar days from `t` to `now` (0 = same day, 1 = yesterday). */
export function daysBetween(t: number, now: number): number {
  return Math.round((startOfDay(now) - startOfDay(t)) / DAY);
}
const sameYear = (a: number, b: number) => new Date(a).getFullYear() === new Date(b).getFullYear();

/** How long ago: "just now", "5m ago", "2h ago", "3d ago", "6w ago", "4mo ago", "2y ago". */
export function ago(at: number, now: number): string {
  const d = Math.max(0, now - at);
  if (d < MINUTE) return "just now";
  if (d < HOUR) return `${Math.floor(d / MINUTE)}m ago`;
  if (d < DAY) return `${Math.floor(d / HOUR)}h ago`;
  const days = Math.floor(d / DAY);
  if (days < 14) return `${days}d ago`;
  if (days < 63) return `${Math.floor(days / 7)}w ago`;
  if (days < 365) return `${Math.floor(days / 30.4)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

/** "Dec 2" (US) or "2 Dec"; with the year when it isn't `now`'s year ("Dec 2, 2025"). */
export function shortDate(at: number, region: RegionCode | null | undefined, now: number = at): string {
  return fmt(dateLocale(region), { month: "short", day: "numeric", ...(sameYear(at, now) ? {} : { year: "numeric" }) }).format(at);
}

/** "Dec 2, 2026" (US) or "2 Dec 2026". */
export function fullDate(at: number, region: RegionCode | null | undefined): string {
  return fmt(dateLocale(region), { month: "short", day: "numeric", year: "numeric" }).format(at);
}

/** "9:02 AM" (US) or "9:02 am": the region's 12-hour clock. */
export function clock(at: number, region: RegionCode | null | undefined): string {
  return fmt(dateLocale(region), { hour: "numeric", minute: "2-digit", hour12: true }).format(at);
}

/** "Today, 9:02 AM" · "Yesterday, 9:15 PM" · "Dec 8, 7:48 AM" · "Dec 8, 2025, 7:48 AM". */
export function dateTime(at: number, now: number, region: RegionCode | null | undefined): string {
  const days = daysBetween(at, now);
  if (days === 0) return `Today, ${clock(at, region)}`;
  if (days === 1) return `Yesterday, ${clock(at, region)}`;
  return `${shortDate(at, region, now)}, ${clock(at, region)}`;
}

/** The clock for today, else the short date: "9:02 AM", "Dec 9". */
export function timeOrDate(at: number, now: number, region: RegionCode | null | undefined): string {
  return daysBetween(at, now) === 0 ? clock(at, region) : shortDate(at, region, now);
}

/** The first day of next month: "Jan 1" (US) or "1 Jan". */
export function firstOfNextMonth(now: number, region: RegionCode | null | undefined): string {
  const d = new Date(now);
  return shortDate(new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime(), region);
}
