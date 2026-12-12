import { useId, type ReactNode } from "react";
import { REGION_CURRENCY, RETAILER_LABEL } from "../../../core/codes";
import type { BookDetail, RegionCode } from "../../../engine/api";
import { cx } from "../../components";
import { shortDate } from "./history";
import { formatDisplayPrice, formatMoney } from "./money";
import { RANGE_LABEL, TYPICAL_DAYS, formatIsOwned, listPrice, lowestSeenAt, shownDiscount, typicalPrice } from "./prices";
import styles from "./PriceSummary.module.css";

export interface PriceSummaryProps {
  detail: BookDetail;
  region: RegionCode;
  now: number;
  headingLevel: 2 | 3;
}

/**
 * The price summary, as a ruled due-date card: best now, lowest seen, typical (always the 90-day median) and list
 * price. For a format the reader owns, "Best now" is plain information, not a deal.
 */
export function PriceSummary({ detail, region, now, headingLevel }: PriceSummaryProps) {
  const H = `h${headingLevel}` as "h2";
  const id = useId();
  const currency = REGION_CURRENCY[region];
  const { summary } = detail;
  const bestOffer = detail.offers.find((o) => o.observation.retailer === summary.lowestNowRetailer && o.price.display.amount === summary.lowestNow?.display.amount);
  const lowAt = lowestSeenAt(detail, currency);
  const typical = typicalPrice(detail, currency, now);
  const list = listPrice(detail, currency);
  const owned = formatIsOwned(detail);
  const off = !owned && bestOffer ? shownDiscount(bestOffer) : null;

  const stats: { label: string; value: string; note: ReactNode; hot?: boolean }[] = [
    {
      label: "Best now",
      value: summary.lowestNow ? formatDisplayPrice(summary.lowestNow, region).primary : "—",
      note: summary.lowestNowRetailer ? (
        <>
          {RETAILER_LABEL[summary.lowestNowRetailer]}
          {off !== null && (
            <>
              {" · "}
              <span className={styles.nw}>{off}% off</span>
            </>
          )}
        </>
      ) : (
        "No price yet"
      ),
      hot: !!summary.lowestNow && !owned,
    },
    {
      label: "Lowest seen",
      value: summary.lowestEver ? formatDisplayPrice(summary.lowestEver, region).primary : "—",
      note: lowAt ? `${RETAILER_LABEL[lowAt.retailer]} · ${shortDate(lowAt.at, region)}` : summary.lowestEver ? "All time" : "No history yet",
    },
    {
      label: "Typical",
      value: typical === null ? "—" : `${typical.converted ? "≈ " : ""}${formatMoney({ amount: typical.amount, currency }, region)}`,
      note: typical === null ? "Not enough history" : `${TYPICAL_DAYS}-day median`,
    },
    {
      label: "List price",
      value: list ? formatDisplayPrice(list, region).primary : "—",
      note: list ? "Publisher list" : "Not reported",
    },
  ];

  return (
    <section className={styles.sum} aria-labelledby={id}>
      <div className={styles.head}>
        <H id={id} className={styles.title}>
          Price summary
        </H>
        <em>
          {RANGE_LABEL[detail.range]}, {currency}
        </em>
      </div>
      <dl className={styles.grid}>
        {stats.map((s) => (
          <div key={s.label} className={cx(styles.stat, s.hot && styles.hot)}>
            <dt>{s.label}</dt>
            <dd>
              <b className="tnum">{s.value}</b>
              <em>{s.note}</em>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
