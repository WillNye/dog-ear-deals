import { ArrowUpRight } from "lucide-react";
import { RETAILER_LABEL } from "../../../core";
import type { DealCard, RegionCode } from "../../../engine/api";
import { Badge, BookCard, LinkButton, formatMoney } from "../../components";
import styles from "./Check.module.css";
import { priceParts } from "./format";

/** A deal as it lands during the first check: folded new, "on Kindle · also: Kobo $2.99", and View. */
export function DealRow({ deal, region, fresh }: { deal: DealCard; region: RegionCode; fresh?: boolean }) {
  const best = deal.best;
  const also = deal.others.slice(0, 2).map((o) => `${RETAILER_LABEL[o.observation.retailer]} ${formatMoney(o.price.display, region)}`);
  const url = best.observation.productUrl;
  return (
    <BookCard
      title={deal.title}
      authors={deal.authors}
      format={deal.format}
      coverUrl={deal.imageUrl}
      fold="new"
      animateIn={fresh}
      badges={<Badge kind={fresh ? "justNow" : "new"} />}
      price={{
        ...priceParts(best.price, region),
        list: formatMoney(best.list.display, region),
        discount: `${best.discountPct}% off`,
      }}
      footer={
        <div className={styles.dfoot}>
          <span className={styles.where}>
            on <b>{RETAILER_LABEL[best.observation.retailer]}</b>
            {also.length > 0 && <> · also: {also.join(", ")}</>}
          </span>
          {url && (
            <LinkButton
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              size="sm"
              variant="line"
              iconAfter={<ArrowUpRight aria-hidden="true" />}
              aria-label={`View ${deal.title} on ${RETAILER_LABEL[best.observation.retailer]}`}
            >
              View
            </LinkButton>
          )}
        </div>
      }
    />
  );
}
