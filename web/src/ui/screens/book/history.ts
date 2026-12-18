import { CURRENCY_DIGITS, RETAILERS } from "../../../core/codes";
import type { BookDetail, CurrencyCode, HistoryPoint, RegionCode, RetailerCode } from "../../../engine/api";
import { dateLocale, shortDate as sharedShortDate, timeOrDate } from "../../components/time";

/** One x position on the step chart: every retailer's price as of `at` (forward-filled). */
export interface ChartRow {
  at: number;
  /**
   * Price in major units of the chart's currency; null before the retailer's first point, at a point that can't be
   * drawn in the chart's currency (the line breaks there), and after the last point of a store with no current offer.
   */
  values: Partial<Record<RetailerCode, number | null>>;
  points: Partial<Record<RetailerCode, HistoryPoint | null>>;
}

export interface ChartModel {
  rows: ChartRow[];
  /** The currency the chart is drawn in: the region's, or a store's own when nothing could be converted. */
  currency: CurrencyCode;
  /** True when no price could be converted, so the chart shows the charged prices in their own currency. */
  charged: boolean;
  /** Retailers with at least one plotted value, in the fixed retailer order. */
  series: RetailerCode[];
  /** Retailers left off the chart because none of their prices could be drawn in the chart's currency. */
  unconvertible: RetailerCode[];
  /** Retailers drawn with gaps, where some of their prices had no exchange rate. */
  partial: RetailerCode[];
  /** Plotted retailers that still have a price today: their lines run on to `end`. */
  live: RetailerCode[];
  start: number;
  end: number;
  /** Distinct change times across all retailers, heartbeats excluded. */
  changeCount: number;
}

/** Fixed per retailer on every book (the mockup's retailer lines); defined per theme in seriesColors.module.css. */
export const seriesColor = (r: RetailerCode) => `var(--s-${r})`;

const major = (amount: number, currency: CurrencyCode) => amount / 10 ** CURRENCY_DIGITS[currency];

/** The amount a point plots at in `currency` (display, or charged when drawing unconverted prices), or null. */
function plotAmount(p: HistoryPoint, currency: CurrencyCode, charged: boolean): number | null {
  if (charged) return p.current.charged.currency === currency ? p.current.charged.amount : null;
  return !p.current.unconvertible && p.current.display.currency === currency ? p.current.display.amount : null;
}

/**
 * The chart's currency: the region's when anything converts; else, as on the deal sheet, the charged currency when
 * every price shares one (no exchange rate yet); else null (nothing can be drawn together).
 */
function chartCurrency(detail: BookDetail, currency: CurrencyCode): { currency: CurrencyCode; charged: boolean } | null {
  const points = detail.history.flatMap((s) => s.points);
  if (points.some((p) => plotAmount(p, currency, false) !== null)) return { currency, charged: false };
  const charged = new Set(points.map((p) => p.current.charged.currency));
  return charged.size === 1 ? { currency: [...charged][0], charged: true } : null;
}

/**
 * Merges every retailer's points into shared rows so one tooltip shows all of them at a time. Each retailer's
 * value holds until its next point (stepAfter). A store that still has an offer runs on to `now`, because that
 * price still holds today; one without stops at its last point.
 */
export function buildChart(detail: BookDetail, regionCurrency: CurrencyCode, now: number): ChartModel {
  const pick = chartCurrency(detail, regionCurrency) ?? { currency: regionCurrency, charged: false };
  const { currency, charged } = pick;
  const offered = new Set(detail.offers.map((o) => o.observation.retailer));
  const series: RetailerCode[] = [];
  const unconvertible: RetailerCode[] = [];
  const partial: RetailerCode[] = [];
  const times = new Set<number>();
  const changes = new Set<number>();
  const byRetailer = new Map<RetailerCode, HistoryPoint[]>();
  const ordered = [...detail.history].sort((a, b) => RETAILERS.indexOf(a.retailer) - RETAILERS.indexOf(b.retailer));
  for (const s of ordered) {
    const pts = [...s.points].sort((a, b) => a.at - b.at);
    const ok = pts.filter((p) => plotAmount(p, currency, charged) !== null);
    if (pts.length && !ok.length) unconvertible.push(s.retailer);
    if (!ok.length) continue;
    if (ok.length < pts.length) partial.push(s.retailer);
    byRetailer.set(s.retailer, pts);
    series.push(s.retailer);
    for (const p of pts) {
      times.add(p.at);
      if (!p.isHeartbeat) changes.add(p.at);
    }
  }
  const sorted = [...times].sort((a, b) => a - b);
  const end = Math.max(now, sorted[sorted.length - 1] ?? now);
  if (sorted.length && sorted[sorted.length - 1] < end) sorted.push(end);
  const live = series.filter((r) => offered.has(r));

  const cursor = new Map<RetailerCode, number>();
  const rows: ChartRow[] = sorted.map((at) => {
    const values: ChartRow["values"] = {};
    const points: ChartRow["points"] = {};
    for (const r of series) {
      const pts = byRetailer.get(r)!;
      let i = cursor.get(r) ?? -1;
      while (i + 1 < pts.length && pts[i + 1].at <= at) i++;
      cursor.set(r, i);
      const ended = !offered.has(r) && i === pts.length - 1 && at > pts[i].at;
      const p = i >= 0 && !ended ? pts[i] : null;
      const amount = p ? plotAmount(p, currency, charged) : null;
      points[r] = amount === null ? null : p;
      values[r] = amount === null ? null : major(amount, currency);
    }
    return { at, values, points };
  });
  return { rows, currency, charged, series, unconvertible, partial, live, start: sorted[0] ?? now, end, changeCount: changes.size };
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

/** "Dec 9" (US) or "9 Dec": the shared date style. */
export function shortDate(at: number, region: RegionCode): string {
  return sharedShortDate(at, region);
}

/** "Mon, Dec 9" (US) or "Mon, 9 Dec", for the chart's readout. */
export function longDate(at: number, region: RegionCode): string {
  return new Intl.DateTimeFormat(dateLocale(region), { weekday: "short", month: "short", day: "numeric" }).format(at);
}

export function isSameDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

/** "9:02 AM" for today, else "Dec 9". */
export function checkedLabel(at: number, now: number, region: RegionCode): string {
  return timeOrDate(at, now, region);
}
