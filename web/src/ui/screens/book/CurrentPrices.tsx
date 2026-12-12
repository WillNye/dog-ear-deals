import { ArrowUpRight, CircleCheck, CircleX, EyeOff, TriangleAlert } from "lucide-react";
import { useId } from "react";
import { RETAILER_LABEL } from "../../../core/codes";
import type { DealCriteria, RegionCode } from "../../../engine/api";
import { DueDateCard, Stamp, cx } from "../../components";
import { formatDisplayPrice, spokenDisplayPrice } from "./money";
import { isGoodReason, reasonText, ruleParts, shownDiscount, type PriceRow } from "./prices";
import styles from "./CurrentPrices.module.css";

export interface CurrentPricesProps {
  rows: PriceRow[];
  criteria: DealCriteria;
  region: RegionCode;
  /** "9:02 AM" or "Dec 9"; null when nothing has been checked. */
  checked: string | null;
  headingLevel: 2 | 3;
}

/** Current prices: one card per retailer, qualifying or not, each saying why. */
export function CurrentPrices({ rows, criteria, region, checked, headingLevel }: CurrentPricesProps) {
  const H = `h${headingLevel}` as "h2";
  const R = `h${headingLevel + 1}` as "h3";
  const rule = ruleParts(criteria, region);
  const headingId = useId();
  return (
    <section className={styles.section} aria-labelledby={headingId}>
      <div className={styles.secHead}>
        <H className={styles.secTitle} id={headingId}>
          Current prices
        </H>
        <div className={styles.secMeta}>
          <em className={styles.ruleWide}>
            Your rule: <b>under {rule.max}</b> and <b>{rule.pct}</b>
          </em>
          <em className={styles.ruleNarrow}>
            Under {rule.max} · {rule.pct}
          </em>
          {checked && <DueDateCard heading="Checked" lines={[{ text: checked }]} className={styles.due} />}
        </div>
      </div>
      {rows.length === 0 ? (
        <p className={styles.none}>None of your stores sells this format. Try the other format above.</p>
      ) : (
        <ul className={styles.grid} aria-label="Prices by store">
          {rows.map((row) => (
            <li key={row.retailer} className={styles.cell}>
              <PriceCard row={row} criteria={criteria} region={region} R={R} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The store a link opens: Kobo for both Kobo retailers (the mockup's "Open on Kobo"). */
function storeName(r: PriceRow["retailer"]): string {
  return r === "kobo_ebook" || r === "kobo_audiobook" ? "Kobo" : RETAILER_LABEL[r];
}

function PriceCard({ row, criteria, region, R }: { row: PriceRow; criteria: DealCriteria; region: RegionCode; R: "h3" }) {
  const { offer, reason } = row;
  const name = RETAILER_LABEL[row.retailer];
  const good = reason.kind === "best" || reason.kind === "qualifies";
  const best = reason.kind === "best";
  const price = offer ? formatDisplayPrice(offer.price, region) : null;
  const unconvertible = offer?.price.unconvertible ?? false;
  const deal = offer?.observation.customDeal;
  const extra = deal ? (deal.details ?? deal.type) : null;
  const url = offer?.observation.productUrl ?? null;
  const off = offer ? shownDiscount(offer) : null;
  const list = offer && off !== null ? formatDisplayPrice(offer.list, region) : null;

  const card = (
    <article className={cx(styles.card, good ? styles.ok : styles.no, best && styles.best)} data-reason={reason.kind}>
      <div className={styles.name}>
        <R className={styles.retailer}>{name}</R>
        {best && <Stamp kind="best" />}
      </div>
      <div className={styles.priceBlock}>
        {price && (
          <p className={styles.price}>
            <span aria-hidden="true">
              <b className="tnum">{price.primary}</b>
              {price.secondary && <span className={cx(styles.charged, "tnum")}> {price.secondary}</span>}
            </span>
            <span className="visually-hidden">{spokenDisplayPrice(offer!.price, region)}</span>
          </p>
        )}
        {off !== null && (
          <div className={styles.off}>
            <Stamp kind="discount" tone={good ? "ember" : "ink"} className={cx(!good && styles.mutedStamp)}>
              {off}% off
            </Stamp>
            {list && (
              <s className={cx(styles.list, "tnum")}>
                <span className="visually-hidden">List price </span>
                {list.primary}
              </s>
            )}
          </div>
        )}
      </div>
      <div className={styles.why}>
        <p className={cx(styles.reason, isGoodReason(reason) && styles.reasonOk)}>
          {isGoodReason(reason) ? <CircleCheck aria-hidden="true" /> : <CircleX aria-hidden="true" />}
          <span>{reasonText(row, criteria, region)}</span>
        </p>
        {extra && <p className={cx(styles.extra, best && styles.extraHot)}>{extra}</p>}
        {unconvertible && offer && (
          <p className={styles.flag}>
            <TriangleAlert aria-hidden="true" />
            <span>No exchange rate for {offer.price.charged.currency} yet, so this is the charged price, not converted</span>
          </p>
        )}
        {row.ownershipUnknown && (
          <p className={styles.note}>
            <EyeOff aria-hidden="true" />
            <span>We can't see what you already own on {name}</span>
          </p>
        )}
      </div>
      {url && (
        <div className={styles.foot}>
          <a className={styles.go} href={url} target="_blank" rel="noopener noreferrer">
            <span className={styles.goText}>Open on {storeName(row.retailer)}</span>
            <ArrowUpRight aria-hidden="true" />
          </a>
        </div>
      )}
    </article>
  );
  // The fold's clip-path would cut an outer shadow, so folded cards carry it on a wrapper.
  return good ? <div className={styles.shadow}>{card}</div> : card;
}
