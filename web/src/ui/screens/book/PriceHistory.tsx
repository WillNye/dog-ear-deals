import { Info } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactElement, type ReactNode, type RefObject } from "react";
import {
  CartesianGrid, Line, LineChart, ReferenceLine, Tooltip, XAxis, YAxis, useActiveTooltipDataPoints, useIsTooltipActive,
} from "recharts";
import { CURRENCY_DIGITS, REGION_CURRENCY, RETAILER_LABEL } from "../../../core/codes";
import type { BookDetail, CurrencyCode, DisplayPrice, HistoryRange, RegionCode, RetailerCode } from "../../../engine/api";
import { Segmented, cx } from "../../components";
import { buildChart, isSameDay, longDate, shortDate, xTicks, yTicks, type ChartModel, type ChartRow } from "./history";
import { formatDisplayPrice, formatMoneyShort, toMajor } from "./money";
import { RANGE_LABEL, listPrice, pointDiscount } from "./prices";
import styles from "./PriceHistory.module.css";

export interface PriceHistoryProps {
  detail: BookDetail;
  region: RegionCode;
  now: number;
  range: HistoryRange;
  onRangeChange: (r: HistoryRange) => void;
  headingLevel: 2 | 3;
  /** A range switch is loading: the old chart stays, dimmed. */
  busy: boolean;
}

const RANGES: { value: HistoryRange; label: string }[] = [
  { value: "90d", label: "90 days" },
  { value: "1y", label: "1 year" },
  { value: "all", label: "All" },
];

/** Fixed per retailer on every book (the mockup's retailer lines); defined in PriceHistory.module.css per theme. */
export const seriesColor = (r: RetailerCode) => `var(--s-${r})`;

/** Price history: a step chart, one line per retailer, the list price dashed, with a 90d / 1y / All range. */
export function PriceHistory({ detail, region, now, range, onRangeChange, headingLevel, busy }: PriceHistoryProps) {
  const H = `h${headingLevel}` as "h2";
  const id = useId();
  const currency = REGION_CURRENCY[region];
  const model = useMemo(() => buildChart(detail, currency, now), [detail, currency, now]);
  const list = listPrice(detail, currency);
  const converted = detail.history.some((s) => s.points.some((p) => p.current.converted));
  const lede = converted ? `One line per retailer, converted to ${currency} at each day’s rate` : `One line per retailer, in ${currency}`;
  const pointCount = model.rows.length - (model.rows.length > 1 && model.rows[model.rows.length - 1].at === model.end ? 1 : 0);

  let body: ReactElement;
  if (!model.series.length) {
    body = (
      <HistoryNote title="No price history yet." icon>
        {model.unconvertible.length
          ? `${joinRetailers(model.unconvertible)} prices have no exchange rate yet, so they can't be drawn.`
          : "Prices show up here after the next check."}
      </HistoryNote>
    );
  } else if (pointCount <= 1) {
    const first = model.rows[0].at;
    body = (
      <HistoryNote title="One price so far." icon>
        We first checked this book {isSameDay(first, now) ? "today" : `on ${shortDate(first, region)}`}. The chart fills in after a few more
        checks.
      </HistoryNote>
    );
  } else {
    body = <Chart model={model} region={region} currency={currency} list={list} range={range} />;
  }

  return (
    <section className={cx(styles.card, busy && styles.busy)} aria-labelledby={id} aria-busy={busy || undefined}>
      <div className={styles.head}>
        <div className={styles.headText}>
          <H id={id} className={styles.title}>
            Price history
          </H>
          <p className={styles.lede}>{lede}</p>
        </div>
        <Segmented options={RANGES} value={range} onValueChange={onRangeChange} label="History range" size="sm" className={styles.range} />
      </div>
      {model.series.length > 0 && (
        <ul className={styles.legend} aria-label="Lines">
          {model.series.map((r) => {
            const last = lastPoint(model, r);
            return (
              <li key={r} className={styles.chip}>
                <i style={{ background: seriesColor(r) }} aria-hidden="true" />
                {RETAILER_LABEL[r]}
                {last && <b className="tnum">{formatDisplayPrice(last, region).primary}</b>}
              </li>
            );
          })}
          {list && (
            <li className={cx(styles.chip, styles.chipRef)}>
              <i aria-hidden="true" />
              List price
            </li>
          )}
        </ul>
      )}
      {model.unconvertible.length > 0 && model.series.length > 0 && (
        <p className={styles.flag}>
          <Info aria-hidden="true" />
          {joinRetailers(model.unconvertible)} {model.unconvertible.length > 1 ? "aren't" : "isn't"} drawn: no exchange rate for its currency yet.
        </p>
      )}
      {body}
    </section>
  );
}

function joinRetailers(rs: RetailerCode[]): string {
  const names = rs.map((r) => RETAILER_LABEL[r]);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
}

function lastPoint(model: ChartModel, r: RetailerCode): DisplayPrice | null {
  for (let i = model.rows.length - 1; i >= 0; i--) {
    const p = model.rows[i].points[r];
    if (p) return p.current;
  }
  return null;
}

function HistoryNote({ title, children, icon }: { title: string; children: ReactNode; icon?: boolean }) {
  return (
    <div className={styles.note}>
      {icon && (
        <span className={styles.noteIcon} aria-hidden="true">
          <Info />
        </span>
      )}
      <div>
        <p className={styles.noteTitle}>{title}</p>
        <p className={styles.noteBody}>{children}</p>
      </div>
    </div>
  );
}

// ---- The chart ---------------------------------------------------------------------------------------------------

/** Tracks the element's content width with a ResizeObserver (it reports once on observe, then on every change). */
function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0]?.contentRect.width ?? el.clientWidth);
      setWidth((prev) => (prev === w ? prev : w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

interface ReadoutLine {
  retailer: RetailerCode;
  price: DisplayPrice;
  off: number | null;
}

function linesAt(row: ChartRow, series: RetailerCode[]): ReadoutLine[] {
  const out: ReadoutLine[] = [];
  for (const r of series) {
    const p = row.points[r];
    if (!p) continue;
    out.push({ retailer: r, price: p.current, off: pointDiscount(p.list.charged.amount, p.current.charged.amount) });
  }
  return out.sort((a, b) => a.price.display.amount - b.price.display.amount);
}

function Lines({ lines, region }: { lines: ReadoutLine[]; region: RegionCode }) {
  return (
    <ul className={styles.rows}>
      {lines.map((l) => (
        <li key={l.retailer}>
          <i style={{ background: seriesColor(l.retailer) }} aria-hidden="true" />
          <span className={styles.rowName}>{RETAILER_LABEL[l.retailer]}</span>
          <em className="tnum">{l.off !== null ? `−${l.off}%` : ""}</em>
          <b className="tnum">{formatDisplayPrice(l.price, region).primary}</b>
        </li>
      ))}
    </ul>
  );
}

/** Reports the hovered/focused row (by its time) to the readout. Renders nothing inside the chart. */
function ActiveReporter({ onChange }: { onChange: (at: number | null) => void }) {
  const active = useIsTooltipActive();
  const points = useActiveTooltipDataPoints<ChartRow>();
  const at = active && points && points.length ? points[0].at : null;
  useEffect(() => {
    onChange(at);
  }, [at, onChange]);
  return null;
}

function Chart({
  model,
  region,
  currency,
  list,
  range,
}: {
  model: ChartModel;
  region: RegionCode;
  currency: CurrencyCode;
  list: DisplayPrice | null;
  range: HistoryRange;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [activeAt, setActiveAt] = useState<number | null>(null);
  const onActive = useCallback((at: number | null) => setActiveAt(at), []);
  const compact = width > 0 && width < 520;
  const height = compact ? 196 : 262;
  const listMajor = list ? toMajor(list.display) : null;

  let max = listMajor ?? 0;
  for (const row of model.rows) for (const r of model.series) max = Math.max(max, row.values[r] ?? 0);
  const yt = yTicks(max * 1.04, compact ? 4 : 5);
  const xt = xTicks(model.start, model.end, compact ? 4 : 7);
  const money = (v: number) => formatMoneyShort({ amount: Math.round(v * 10 ** CURRENCY_DIGITS[currency]), currency }, region);

  const activeRow = (activeAt !== null && model.rows.find((r) => r.at === activeAt)) || model.rows[model.rows.length - 1];
  const isToday = activeAt === null || activeRow.at === model.end;
  const readoutDate = isToday ? "Today" : longDate(activeRow.at, region);
  const lastIndex = model.rows.length - 1;

  const endDot = (r: RetailerCode) =>
    function EndDot(props: { cx?: number; cy?: number; index?: number }) {
      if (props.index !== lastIndex || props.cx === undefined || props.cy === undefined) return <g />;
      return <circle cx={props.cx} cy={props.cy} r={4} fill={seriesColor(r)} stroke="var(--surface)" strokeWidth={2.5} />;
    };

  return (
    <div className={styles.chartWrap}>
      {/* The readout: visible on narrow charts (the mockup's phone pattern), a live region everywhere. */}
      <div className={cx(styles.readout, !compact && "visually-hidden")} aria-live="polite" aria-atomic="true">
        <div className={styles.readoutHead}>
          <b>{readoutDate}</b>
          <span aria-hidden="true">{isToday ? "Drag to compare" : "Lift for today"}</span>
        </div>
        <Lines lines={linesAt(activeRow, model.series)} region={region} />
      </div>
      <div ref={ref} className={styles.plot} style={{ height }}>
        {width > 0 && (
          <LineChart
            width={width}
            height={height}
            data={model.rows}
            margin={{ top: 20, right: compact ? 10 : 16, bottom: 0, left: 0 }}
            accessibilityLayer
            title={`Price history, ${RANGE_LABEL[range].toLowerCase()}. Use the arrow keys to move through the dates.`}
          >
            <CartesianGrid vertical={false} stroke="var(--hair)" strokeWidth={1} />
            <XAxis
              dataKey="at"
              type="number"
              scale="time"
              domain={[model.start, model.end]}
              ticks={xt}
              tick={(p: { x?: number | string; y?: number | string; payload?: { value?: number } }) => (
                <DateTick x={Number(p.x)} y={Number(p.y)} value={p.payload?.value ?? 0} start={model.start} end={model.end} region={region} />
              )}
              tickLine={{ stroke: "var(--hair)" }}
              axisLine={{ stroke: "var(--hair)", strokeWidth: 1.5 }}
              tickMargin={8}
              interval={0}
            />
            <YAxis
              domain={[0, yt[yt.length - 1]]}
              ticks={yt}
              tickFormatter={money}
              tick={{ fill: "var(--faint)", fontSize: 11.5, fontWeight: 500 }}
              axisLine={false}
              tickLine={false}
              width={compact ? 38 : 46}
            />
            {listMajor !== null && (
              <ReferenceLine
                y={listMajor}
                stroke="var(--muted)"
                strokeWidth={1.5}
                strokeDasharray="5 5"
                label={{ value: `List ${formatDisplayPrice(list!, region).primary}`, position: "insideTopLeft", fill: "var(--muted)", fontSize: 11.5, fontWeight: 700 }}
              />
            )}
            {model.series.map((r) => (
              <Line
                key={r}
                name={RETAILER_LABEL[r]}
                dataKey={(row: ChartRow) => row.values[r] ?? null}
                type="stepAfter"
                stroke={seriesColor(r)}
                strokeWidth={2.3}
                strokeLinejoin="round"
                strokeLinecap="round"
                dot={endDot(r)}
                activeDot={{ r: 5, fill: seriesColor(r), stroke: "var(--surface)", strokeWidth: 2.5 }}
                isAnimationActive={false}
                connectNulls={false}
              />
            ))}
            <Tooltip
              cursor={{ stroke: "var(--muted)", strokeWidth: 1.2 }}
              isAnimationActive={false}
              content={compact ? () => null : (p) => <FloatingTooltip active={p.active} payload={p.payload} model={model} region={region} />}
              wrapperStyle={{ outline: "none", zIndex: 2 }}
              allowEscapeViewBox={{ x: false, y: false }}
            />
            <ActiveReporter onChange={onActive} />
          </LineChart>
        )}
      </div>
      <HistoryTable model={model} region={region} range={range} />
    </div>
  );
}

interface FloatingTooltipProps {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: unknown }>;
  model: ChartModel;
  region: RegionCode;
}

/** Date ticks: "Today" in bold at the end, anchored so neither end label is clipped. */
function DateTick({ x, y, value, start, end, region }: { x: number; y: number; value: number; start: number; end: number; region: RegionCode }) {
  const isEnd = value === end;
  const anchor = isEnd ? "end" : value === start ? "start" : "middle";
  return (
    <text x={x} y={y + 4} dy="0.71em" textAnchor={anchor} fill={isEnd ? "var(--text)" : "var(--faint)"} fontSize={11.5} fontWeight={isEnd ? 700 : 500}>
      {isEnd ? "Today" : shortDate(value, region)}
    </text>
  );
}

function FloatingTooltip({ active, payload, model, region }: FloatingTooltipProps) {
  const row = payload?.[0]?.payload as ChartRow | undefined;
  if (!active || !row) return null;
  return (
    // The live readout announces the same thing, so the floating box is for sighted pointer users only.
    <div className={styles.tooltip} aria-hidden="true">
      <b className={styles.ttHead}>{row.at === model.end ? "Today" : longDate(row.at, region)}</b>
      <Lines lines={linesAt(row, model.series)} region={region} />
    </div>
  );
}

/** The chart as a table for screen readers: each line's price now, its low and its high in this range. */
function HistoryTable({ model, region, range }: { model: ChartModel; region: RegionCode; range: HistoryRange }) {
  const stats = model.series.map((r) => {
    let lo: { p: DisplayPrice; at: number } | null = null;
    let hi: DisplayPrice | null = null;
    for (const row of model.rows) {
      const p = row.points[r];
      if (!p) continue;
      if (!lo || p.current.display.amount < lo.p.display.amount) lo = { p: p.current, at: row.at };
      if (!hi || p.current.display.amount > hi.display.amount) hi = p.current;
    }
    return { r, now: lastPoint(model, r), lo, hi };
  });
  return (
    // Tables ignore the 1px width of .visually-hidden, so the wrapper carries it.
    <div className="visually-hidden">
      <table>
        <caption>Price history by store, {RANGE_LABEL[range].toLowerCase()}</caption>
        <thead>
          <tr>
            <th scope="col">Store</th>
            <th scope="col">Now</th>
            <th scope="col">Lowest</th>
            <th scope="col">Highest</th>
          </tr>
        </thead>
        <tbody>
          {stats.map((s) => (
            <tr key={s.r}>
              <th scope="row">{RETAILER_LABEL[s.r]}</th>
              <td>{s.now ? formatDisplayPrice(s.now, region).primary : "—"}</td>
              <td>{s.lo ? `${formatDisplayPrice(s.lo.p, region).primary} on ${shortDate(s.lo.at, region)}` : "—"}</td>
              <td>{s.hi ? formatDisplayPrice(s.hi, region).primary : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
