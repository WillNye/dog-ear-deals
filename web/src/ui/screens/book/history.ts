import { CURRENCY_DIGITS, REGION_INTL_LOCALE, RETAILERS } from "../../../core/codes";
import type { BookDetail, CurrencyCode, HistoryPoint, RegionCode, RetailerCode } from "../../../engine/api";

/** One x position on the step chart: every retailer's price as of `at` (forward-filled). */
export interface ChartRow {
  at: number;
  /** Display price in major units, or null before the retailer's first point (or when it can't be converted). */
  values: Partial<Record<RetailerCode, number | null>>;
  points: Partial<Record<RetailerCode, HistoryPoint | null>>;
}

export interface ChartModel {
  rows: ChartRow[];
  /** Retailers with at least one plotted value, in the fixed retailer order. */
  series: RetailerCode[];
  /** Retailers left off the chart because their prices have no exchange rate. */
  unconvertible: RetailerCode[];
  start: number;
  end: number;
  /** Distinct change times across all retailers, heartbeats excluded. */
  changeCount: number;
}

const major = (amount: number, currency: CurrencyCode) => amount / 10 ** CURRENCY_DIGITS[currency];

/**
 * Merges every retailer's points into shared rows so one tooltip shows all of them at a time. Each retailer's
 * value holds until its next point (stepAfter), and every line runs on to `now`, because the active price still
 * holds today.
 */
export function buildChart(detail: BookDetail, currency: CurrencyCode, now: number): ChartModel {
  const series: RetailerCode[] = [];
  const unconvertible: RetailerCode[] = [];
  const times = new Set<number>();
  const changes = new Set<number>();
  const usable = new Map<RetailerCode, HistoryPoint[]>();
  const ordered = [...detail.history].sort((a, b) => RETAILERS.indexOf(a.retailer) - RETAILERS.indexOf(b.retailer));
  for (const s of ordered) {
    const pts = [...s.points].sort((a, b) => a.at - b.at);
    const ok = pts.filter((p) => !p.current.unconvertible && p.current.display.currency === currency);
    if (pts.length && !ok.length) unconvertible.push(s.retailer);
    if (!ok.length) continue;
    usable.set(s.retailer, ok);
    series.push(s.retailer);
    for (const p of ok) {
      times.add(p.at);
      if (!p.isHeartbeat) changes.add(p.at);
    }
  }
  const sorted = [...times].sort((a, b) => a - b);
  const end = Math.max(now, sorted[sorted.length - 1] ?? now);
  if (sorted.length && sorted[sorted.length - 1] < end) sorted.push(end);

  const cursor = new Map<RetailerCode, number>();
  const rows: ChartRow[] = sorted.map((at) => {
    const values: ChartRow["values"] = {};
    const points: ChartRow["points"] = {};
    for (const r of series) {
      const pts = usable.get(r)!;
      let i = cursor.get(r) ?? -1;
      while (i + 1 < pts.length && pts[i + 1].at <= at) i++;
      cursor.set(r, i);
      const p = i >= 0 ? pts[i] : null;
      points[r] = p;
      values[r] = p ? major(p.current.display.amount, currency) : null;
    }
    return { at, values, points };
  });
  return { rows, series, unconvertible, start: sorted[0] ?? now, end, changeCount: changes.size };
}

/** Up to ~5 round ticks from 0, e.g. [0, 5, 10, 15, 20]. */
export function yTicks(maxValue: number, maxTicks = 5): number[] {
  if (!(maxValue > 0)) return [0, 1];
  const rough = maxValue / (maxTicks - 1);
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= rough) ?? 10 * pow;
  const top = Math.ceil(maxValue / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + step / 1000; v += step) ticks.push(Number(v.toFixed(6)));
  return ticks;
}

const DAY = 86_400_000;

/**
 * Date ticks between start and end: month starts (plus mid-month when the span is short), thinned to `max`, and
 * never crowding the final "Today" tick, which is always last.
 */
export function xTicks(start: number, end: number, max: number): number[] {
  const span = end - start;
  if (span <= 0) return [end];
  const out: number[] = [];
  const d = new Date(start);
  d.setHours(0, 0, 0, 0);
  d.setDate(1);
  const withMid = span < 120 * DAY;
  while (d.getTime() <= end) {
    for (const day of withMid ? [1, 15] : [1]) {
      const t = new Date(d.getFullYear(), d.getMonth(), day).getTime();
      if (t >= start && t <= end) out.push(t);
    }
    d.setMonth(d.getMonth() + 1);
  }
  const gap = span * 0.1;
  let ticks = out.filter((t) => end - t > gap);
  const room = Math.max(1, max - 1);
  if (ticks.length > room) {
    const every = Math.ceil(ticks.length / room);
    ticks = ticks.filter((_, i) => i % every === 0);
  }
  return [...ticks, end];
}

export function shortDate(at: number, region: RegionCode): string {
  return new Intl.DateTimeFormat(REGION_INTL_LOCALE[region], { month: "short", day: "numeric" }).format(at);
}

export function longDate(at: number, region: RegionCode): string {
  return new Intl.DateTimeFormat(REGION_INTL_LOCALE[region], { weekday: "short", month: "short", day: "numeric" }).format(at);
}

export function isSameDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

/** "9:02 AM" for today, else "Dec 9". */
export function checkedLabel(at: number, now: number, region: RegionCode): string {
  if (isSameDay(at, now)) return new Intl.DateTimeFormat(REGION_INTL_LOCALE[region], { hour: "numeric", minute: "2-digit" }).format(at);
  return shortDate(at, region);
}
