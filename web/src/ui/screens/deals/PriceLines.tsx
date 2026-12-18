import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { REGION_CURRENCY } from "../../../core";
import type { BookDetail, CurrencyCode, DisplayPrice, Money, RegionCode, RetailerCode } from "../../../engine/api";
import { cx, formatMoney, fromMajor, majorUnits, shortDate, storeName } from "../../components";
import { buildChart, longDate, seriesColor, type ChartModel, type ChartRow } from "../book/history";
import styles from "./DealSheet.module.css";

/** The chart's drawn height. The loading placeholder uses the same height, so nothing moves when it arrives. */
export const CHART_H = 132;
/** The whole block (chart, date axis, legend) as the placeholder reserves it. */
export const PRICE_LINES_BLOCK_H = 196;
const TOP = 16;
const BOTTOM = 8;
const LEFT = 2;
const RIGHT = 10;

export interface PriceLinesProps {
  detail: BookDetail;
  /** Start of the window ("90 days ago"). */
  from: number;
  now: number;
  region: RegionCode;
  /** The best offer's list price, in the display currency: a dashed line at the top (left out in another currency). */
  list: Money | null;
}

export interface Readout {
  at: number;
  isToday: boolean;
  lines: { retailer: RetailerCode; price: DisplayPrice; value: number }[];
}

/** Every plotted retailer's price at one row of the chart, cheapest first. */
export function readoutAt(model: ChartModel, row: ChartRow): Readout {
  const lines: Readout["lines"] = [];
  for (const r of model.series) {
    const p = row.points[r];
    const v = row.values[r];
    if (p && v != null) lines.push({ retailer: r, price: p.current, value: v });
  }
  lines.sort((a, b) => a.value - b.value);
  return { at: row.at, isToday: row.at === model.end, lines };
}

/** One step path per retailer, in viewBox units: flat until the next row, a gap wherever the store had no price. */
export function stepPath(model: ChartModel, r: RetailerCode, x: (t: number) => number, y: (v: number) => number): string {
  let d = "";
  let down = false;
  model.rows.forEach((row, i) => {
    const v = row.values[r];
    if (v == null) {
      down = false;
      return;
    }
    const x0 = x(row.at).toFixed(1);
    const x1 = x(model.rows[i + 1]?.at ?? model.end).toFixed(1);
    const yy = y(v).toFixed(1);
    d += down ? ` V${yy} H${x1}` : `${d ? " " : ""}M${x0},${yy} H${x1}`;
    down = true;
  });
  return d;
}

/** Tracks the element's content width (a ResizeObserver reports once on observe, then on every change). */
function useWidth(initial: number): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => {
      const w = Math.round(entry.contentRect.width);
      if (w > 0) setWidth((prev) => (prev === w ? prev : w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

function priceLabel(p: DisplayPrice, region: RegionCode): string {
  return formatMoney(p.unconvertible ? p.charged : p.display, region);
}

/**
 * The deal sheet's price history: one step line per store that has prices for this book and format, each in its own
 * colour with a legend, the list price dashed. Hover, drag or arrow keys show every store's price on that date.
 */
export function PriceLines({ detail, from, now, region, list }: PriceLinesProps) {
  const [wrap, width] = useWidth(456);
  const [active, setActive] = useState<number | null>(null);
  const liveId = useId();
  const model = useMemo(() => buildChart(detail, REGION_CURRENCY[region], now), [detail, region, now]);

  if (!model.series.length) {
    return (
      <p className={styles.sparkEmpty}>
        {model.unconvertible.length
          ? "These prices have no exchange rate yet, so they can’t be drawn."
          : "No price history yet. It builds up with each check."}
      </p>
    );
  }

  const currency: CurrencyCode = model.currency;
  const listMoney = list && !model.charged && list.currency === currency && list.amount > 0 ? list : null;
  const listMajor = listMoney ? majorUnits(listMoney) : null;
  let low = Infinity;
  let high = listMajor ?? 0;
  for (const row of model.rows) {
    for (const r of model.series) {
      const v = row.values[r];
      if (v == null) continue;
      low = Math.min(low, v);
      high = Math.max(high, v);
    }
  }
  const start = Math.min(from, model.start);
  const span = model.end - start || 1;
  const x = (t: number) => LEFT + ((t - start) / span) * (width - LEFT - RIGHT);
  const y = (v: number) => (high === low ? CHART_H / 2 : TOP + ((high - v) / (high - low)) * (CHART_H - TOP - BOTTOM));
  const money = (v: number) => formatMoney(fromMajor(v, currency), region);
  const lastRow = model.rows[model.rows.length - 1];
  const now0 = readoutAt(model, lastRow);
  const shown = active !== null ? model.rows[active] : null;
  const readout = shown ? readoutAt(model, shown) : null;
  const summary =
    `Price history, last 90 days, one line per store. Lowest ${money(low)}` +
    (now0.lines.length ? `, today ${now0.lines.map((l) => `${storeName(l.retailer)} ${priceLabel(l.price, region)}`).join(", ")}` : "") +
    (listMoney ? `, list price ${formatMoney(listMoney, region)}` : "") +
    ".";

  /** The row in effect at a pointer position: the last one at or before it (prices hold until they change). */
  const rowAtX = (px: number) => {
    const t = start + ((px - LEFT) / (width - LEFT - RIGHT)) * span;
    let idx = 0;
    model.rows.forEach((row, i) => {
      if (row.at <= t) idx = i;
    });
    return idx;
  };
  const onPointer = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setActive(rowAtX(e.clientX - rect.left));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const last = model.rows.length - 1;
    const cur = active ?? last;
    const next =
      e.key === "ArrowLeft" ? Math.max(0, cur - 1)
      : e.key === "ArrowRight" ? Math.min(last, cur + 1)
      : e.key === "Home" ? 0
      : e.key === "End" ? last
      : null;
    if (next === null) {
      if (e.key === "Escape" && active !== null) {
        e.stopPropagation();
        setActive(null);
      }
      return;
    }
    e.preventDefault();
    setActive(next);
  };

  const ax = shown ? x(shown.at) : 0;
  // The box sits beside the cursor line, on whichever side has more room.
  const tipSide = ax < width / 2 ? { left: ax + 10 } : { right: width - ax + 10 };

  return (
    <div className={cx(styles.spark, styles.palette)}>
      <div
        ref={wrap}
        className={styles.plot}
        role="group"
        tabIndex={0}
        aria-label="Price history chart. Use the left and right arrow keys to move through the dates."
        aria-describedby={liveId}
        onPointerMove={onPointer}
        onPointerDown={onPointer}
        onPointerLeave={() => setActive(null)}
        onPointerCancel={() => setActive(null)}
        onFocus={() => setActive((a) => a ?? model.rows.length - 1)}
        onBlur={() => setActive(null)}
        onKeyDown={onKey}
      >
        <svg
          width="100%"
          height={CHART_H}
          viewBox={`0 0 ${width} ${CHART_H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={summary}
          style={{ display: "block", overflow: "visible" }}
        >
          {listMajor !== null && (
            <>
              <line x1={0} x2={width} y1={y(listMajor)} y2={y(listMajor)} stroke="var(--muted)" strokeWidth={1.2} strokeDasharray="4 4" opacity={0.7} />
              <text x={4} y={y(listMajor) - 5} className={styles.sparkTop}>
                List {formatMoney(listMoney!, region)}
              </text>
            </>
          )}
          {model.series.map((r) => (
            <path
              key={r}
              data-retailer={r}
              d={stepPath(model, r, x, y)}
              fill="none"
              stroke={seriesColor(r)}
              strokeWidth={2.2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
          {model.live.map((r) => {
            const v = lastRow.values[r];
            return v == null ? null : (
              <circle key={r} cx={x(model.end)} cy={y(v)} r={4} fill={seriesColor(r)} stroke="var(--paper)" strokeWidth={2} />
            );
          })}
          {shown && (
            <g aria-hidden="true">
              <line x1={ax} x2={ax} y1={0} y2={CHART_H} stroke="var(--muted)" strokeWidth={1.2} />
              {readout!.lines.map((l) => (
                <circle key={l.retailer} cx={ax} cy={y(l.value)} r={4.5} fill={seriesColor(l.retailer)} stroke="var(--paper)" strokeWidth={2} />
              ))}
            </g>
          )}
        </svg>
        {readout && (
          // The live region below announces the same thing, so the floating box is for sighted users only.
          <div className={styles.tip} style={tipSide} aria-hidden="true">
            <b className={styles.tipHead}>{readout.isToday ? "Today" : longDate(readout.at, region)}</b>
            <ul className={styles.tipRows}>
              {readout.lines.map((l) => (
                <li key={l.retailer}>
                  <i style={{ background: seriesColor(l.retailer) }} />
                  <span>{storeName(l.retailer)}</span>
                  <b>{priceLabel(l.price, region)}</b>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className={styles.axis} aria-hidden="true">
        <span>{shortDate(start, region)}</span>
        <span>Today</span>
      </div>
      <ul className={styles.legend} aria-label="Stores on the chart">
        {model.series.map((r) => (
          <li key={r}>
            <i style={{ background: seriesColor(r) }} aria-hidden="true" />
            {storeName(r)}
          </li>
        ))}
        <li className={styles.legendLow}>Lowest {money(low)}</li>
      </ul>
      <p id={liveId} className="visually-hidden" aria-live="polite" aria-atomic="true">
        {readout
          ? `${readout.isToday ? "Today" : longDate(readout.at, region)}: ${readout.lines.map((l) => `${storeName(l.retailer)} ${priceLabel(l.price, region)}`).join(", ")}`
          : ""}
      </p>
    </div>
  );
}
