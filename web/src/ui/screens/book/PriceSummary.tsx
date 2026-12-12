import { useId } from "react";
import { REGION_CURRENCY, RETAILER_LABEL } from "../../../core/codes";
import type { BookDetail, RegionCode } from "../../../engine/api";
import { cx } from "../../components";
import { shortDate } from "./history";
import { formatDisplayPrice, formatMoney } from "./money";
import { RANGE_LABEL, RANGE_MEDIAN, listPrice, lowestSeenAt, shownDiscount, typicalPrice } from "./prices";
import styles from "./PriceSummary.module.css";

export interface PriceSummaryProps {
  detail: BookDetail;
  region: RegionCode;
  now: number;
  headingLevel: 2 | 3;
}

/** The price summary, as a ruled due-date card: best now, lowest seen, typical (median) and list price. */
export function PriceSummary({ detail, region, now, headingLevel }: PriceSummaryProps) {
  const H = `h${headingLevel}` as "h2";
  const id = useId();
  const currency = REGION_CURRENCY[region];
  const { summary } = detail;
  const bestOffer = detail.offers.find((o) => o.observation.retailer === summary.lowestNowRetailer && o.price.display.amount === summary.lowestNow?.display.amount);
  const lowAt = lowestSeenAt(detail, currency);
  const typical = typicalPrice(detail, currency, now);
  const list = listPrice(detail, currency);

  const stats: { label: string; value: string; note: string; hot?: boolean }[] = [
    {
      label: "Best now",
      value: summary.lowestNow ? formatDisplayPrice(summary.lowestNow, region).primary : "—",
      note: summary.lowestNowRetailer
        ? [RETAILER_LABEL[summary.lowestNowRetailer], bestOffer && shownDiscount(bestOffer) !== null ? `${shownDiscount(bestOffer)}% off` : null].filter(Boolean).join(" · ")
        : "No price yet",
      hot: !!summary.lowestNow,
    },
    {
      label: "Lowest seen",
      value: summary.lowestEver ? formatDisplayPrice(summary.lowestEver, region).primary : "—",
      note: lowAt ? `${RETAILER_LABEL[lowAt.retailer]} · ${shortDate(lowAt.at, region)}` : summary.lowestEver ? "All time" : "No history yet",
    },
    {
      label: "Typical",
      value: typical === null ? "—" : formatMoney({ amount: typical, currency }, region),
      note: typical === null ? "Not enough history" : RANGE_MEDIAN[detail.range],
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
          {RANGE_LABEL[detail.range]} · {currency}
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
