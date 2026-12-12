import { useEffect, useRef, useState } from "react";
import type { CurrencyCode, HistoryPoint, Money, RegionCode, RetailerCode } from "../../../engine/api";
import { formatMoney } from "../../components";
import { shortDate } from "./format";
import styles from "./DealSheet.module.css";

export interface SparkSeries {
  retailer: RetailerCode;
  points: HistoryPoint[];
}

export interface StepPoint {
  at: number;
  /** Lowest price across retailers from `at` on, in the display currency's minor units. */
  amount: number;
}

/** The series the chart uses: the convertible ones (all in the display currency), else whatever has points. */
function plottedSeries(series: SparkSeries[]): SparkSeries[] {
  const withPoints = series.filter((s) => s.points.length > 0);
  const usable = withPoints.filter((s) => s.points.every((p) => !p.current.unconvertible));
  return usable.length ? usable : withPoints;
}

/** The currency of the plotted amounts (the store's own when only unconvertible series are left). */
export function plottedCurrency(series: SparkSeries[]): CurrencyCode | null {
  const first = plottedSeries(series)[0]?.points[0];
  if (!first) return null;
  return first.current.unconvertible ? first.current.charged.currency : first.current.display.currency;
}

/**
 * The lowest price you could have paid over time: a step series that takes, at every price change, the minimum of
 * each retailer's latest price. Unconvertible series are left out unless nothing else is left (their amounts are in
 * another currency).
 */
export function lowestSteps(series: SparkSeries[], from: number, now: number): StepPoint[] {
  const pick = plottedSeries(series);
  if (!pick.length) return [];
  const sorted = pick.map((s) => [...s.points].sort((a, b) => a.at - b.at));
  const times = [...new Set(sorted.flatMap((ps) => ps.map((p) => Math.max(from, Math.min(now, p.at)))))].sort((a, b) => a - b);
  const out: StepPoint[] = [];
  for (const t of times) {
    let min: number | null = null;
    for (const ps of sorted) {
      let last: HistoryPoint | null = null;
      for (const p of ps) {
        if (p.at <= t) last = p;
        else break;
      }
      if (!last) continue;
      const amount = last.current.unconvertible ? last.current.charged.amount : last.current.display.amount;
      if (min === null || amount < min) min = amount;
    }
    if (min === null) continue;
    if (out.length && out[out.length - 1].amount === min) continue;
    out.push({ at: t, amount: min });
  }
  return out;
}

export interface SparklineProps {
  series: SparkSeries[];
  from: number;
  now: number;
  region: RegionCode;
  /** The list price that labels the top of the chart, in the display currency (left out in any other currency). */
  list: Money | null;
}

const H = 74;
const TOP = 10;
const LOW = 62;

/** The 90-day price sparkline in the deal sheet (step line, dashed lowest line, dot for today). */
export function Sparkline({ series, from, now, region, list }: SparklineProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(318);
  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => {
      const w = Math.round(entry.contentRect.width);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const steps = lowestSteps(series, from, now);
  const currency = plottedCurrency(series);
  if (!steps.length || !currency) {
    return <p className={styles.sparkEmpty}>No price history yet. It builds up with each check.</p>;
  }
  const money = (amount: number) => formatMoney({ amount, currency }, region);
  const listMoney = list && list.currency === currency && list.amount > 0 ? list : null;
  const amounts = steps.map((s) => s.amount);
  const low = Math.min(...amounts);
  const top = Math.max(listMoney?.amount ?? 0, ...amounts);
  const span = now - from || 1;
  const x = (t: number) => 2 + ((t - from) / span) * (width - 12);
  const y = (v: number) => (top === low ? (TOP + LOW) / 2 : TOP + ((top - v) / (top - low)) * (LOW - TOP));

  let d = `M${x(steps[0].at).toFixed(1)},${y(steps[0].amount).toFixed(1)}`;
  for (let i = 1; i < steps.length; i++) d += ` H${x(steps[i].at).toFixed(1)} V${y(steps[i].amount).toFixed(1)}`;
  const endX = x(now);
  const endY = y(steps[steps.length - 1].amount);
  d += ` H${endX.toFixed(1)}`;
  const area = `${d} V${H} H${x(steps[0].at).toFixed(1)} Z`;
  const showLow = top !== low;
  const lowLabel = `Lowest in 90 days · ${money(low)}`;
  const listLabel = listMoney ? formatMoney(listMoney, region) : null;

  return (
    <div className={styles.spark}>
      <div ref={wrap}>
        <svg
          width="100%"
          height={H}
          viewBox={`0 0 ${width} ${H}`}
          role="img"
          aria-label={`Price history, last 90 days. Lowest ${money(low)}, now ${money(steps[steps.length - 1].amount)}${listLabel ? `, list price ${listLabel}` : ""}.`}
          style={{ display: "block", overflow: "visible" }}
        >
          {showLow && (
            <line x1={0} x2={width} y1={LOW} y2={LOW} stroke="var(--accent-text)" strokeWidth={1.2} strokeDasharray="3 4" />
          )}
          <path d={area} fill="var(--accent)" opacity={0.14} />
          <path d={d} fill="none" stroke="var(--line)" strokeWidth={2.2} strokeLinejoin="round" />
          <circle cx={endX} cy={endY} r={5.5} fill="var(--accent)" stroke="var(--paper)" strokeWidth={2.5} />
          {listLabel && (
            <text x={4} y={5} className={styles.sparkTop}>
              {listLabel}
            </text>
          )}
          {showLow && (
            <text x={6} y={LOW - 6} className={styles.sparkLow}>
              {lowLabel}
            </text>
          )}
        </svg>
      </div>
      <div className={styles.axis} aria-hidden="true">
        <span>{shortDate(from, region)}</span>
        <span>Today</span>
      </div>
    </div>
  );
}
