// Date, time and count formatting shared by Runs and Your lists. Pure functions: pass `now` in.
import { formatCount } from "../../components";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86_400_000;


/** "1 deal" / "2 deals". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

/** "2 Dec 2026". */
export function dayMonthYear(t: number): string {
  const d = new Date(t);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** "2 Dec". */
export function dayMonth(t: number): string {
  const d = new Date(t);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** "9:02 AM". */
export function clock(t: number): string {
  const d = new Date(t);
  const h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? "AM" : "PM"}`;
}

const startOfDay = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** "Today, 9:02 AM" · "Yesterday, 9:15 PM" · "8 Dec, 7:48 AM" · "8 Dec 2025, 7:48 AM" (another year). */
export function runWhen(t: number, now: number): string {
  const days = Math.round((startOfDay(now) - startOfDay(t)) / DAY_MS);
  if (days === 0) return `Today, ${clock(t)}`;
  if (days === 1) return `Yesterday, ${clock(t)}`;
  const sameYear = new Date(t).getFullYear() === new Date(now).getFullYear();
  return `${sameYear ? dayMonth(t) : dayMonthYear(t)}, ${clock(t)}`;
}

/** "today" · "yesterday" · "9 days ago" · "6 weeks ago" · "3 months ago". */
export function ago(t: number, now: number): string {
  const days = Math.round((startOfDay(now) - startOfDay(t)) / DAY_MS);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 63) return `${Math.round(days / 7)} weeks ago`;
  if (days < 365) return `${Math.round(days / 30.4)} months ago`;
  const years = Math.round(days / 365);
  return years === 1 ? "a year ago" : `${years} years ago`;
}

/** Run duration: "4m 12s", "0m 09s", "1h 02m". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${m}m ${String(sec).padStart(2, "0")}s`;
}

/** Countdown to a time: "3h 12m", "42m", "1m" (rounded up, never "0m"). */
export function countdown(until: number, now: number): string {
  const mins = Math.max(1, Math.ceil((until - now) / 60_000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** The first day of the next month: "1 Jan" when paused in December. */
export function firstOfNextMonth(now: number): string {
  const d = new Date(now);
  return `1 ${MONTHS[(d.getMonth() + 1) % 12]}`;
}
