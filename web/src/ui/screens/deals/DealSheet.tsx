import { ArrowUpRight, BellOff, ChevronRight } from "lucide-react";
import { RETAILER_LABEL } from "../../../core";
import type { BookDetail, DealCard, Offer, RegionCode } from "../../../engine/api";
import {
  Badge,
  Button,
  Cover,
  cx,
  DueDateCard,
  ErrorCard,
  FormatChip,
  LinkButton,
  Perforation,
  Sheet,
  Skeleton,
  Stamp,
  type DueDateLine,
} from "../../components";
import { useEngine } from "../../engine/provider";
import styles from "./DealSheet.module.css";
import { checkedAt, formatMoney, priceText, shortDate, type DealRef } from "./format";
import { Sparkline } from "./Sparkline";
import { useAsync } from "./useAsync";

const DAY = 86_400_000;

export interface DealSheetProps {
  deal: DealRef;
  /** The card from the list, when we have it: the ticket shows straight away while prices load. */
  card?: DealCard;
  region: RegionCode;
  /** The screen's data revision: prices reload when it moves. */
  rev: number;
  now: number;
  isNew: boolean;
  justNow: boolean;
  onClose: () => void;
  onMute: (card: { title: string; authors: string }) => void;
  onOpenBook: () => void;
}

/** "−72%" for a discount, "List" for full price. */
function pctText(o: Offer): string {
  return o.discountPct > 0 ? `−${o.discountPct}%` : "List";
}

function Ticket({ offer, region }: { offer: Offer; region: RegionCode }) {
  const t = priceText(offer.price, region);
  const list = offer.discountPct > 0 ? formatMoney(t.original ? offer.list.charged : offer.list.display, region) : null;
  const retailer = RETAILER_LABEL[offer.observation.retailer];
  const lines: DueDateLine[] = [{ text: retailer }];
  const custom = offer.observation.customDeal?.type;
  if (custom) lines.push({ text: custom });
  lines.push({ text: `since ${shortDate(offer.foundAt, region)}`, hot: true });
  return (
    <div className={styles.best}>
      <div className={styles.bestMain}>
        <p className={styles.big}>
          <span className="visually-hidden">Best price </span>
          {t.original ? (
            <>
              ≈ {t.amount}
              <small>({t.original})</small>
            </>
          ) : (
            t.amount
          )}
        </p>
        {(offer.discountPct > 0 || list) && (
          <div className={styles.bestMeta}>
            {offer.discountPct > 0 && <Stamp kind="discount">{`${offer.discountPct}% off`}</Stamp>}
            {list && (
              <s className={styles.listPrice}>
                <span className="visually-hidden">List price </span>
                {list}
              </s>
            )}
          </div>
        )}
        {t.unconvertible && (
          <p className={styles.flag}>
            Charged in {t.currency}. There's no exchange rate for it yet, so this deal counts on its discount alone.
          </p>
        )}
      </div>
      <DueDateCard heading="Best at" lines={lines} className={styles.due} />
    </div>
  );
}

function RetailerRows({ offers, best, region }: { offers: Offer[]; best: Offer | undefined; region: RegionCode }) {
  return (
    <ul className={styles.rtab} aria-label="Current prices">
      {offers.map((o) => {
        const isBest = o === best;
        const label = RETAILER_LABEL[o.observation.retailer];
        const t = priceText(o.price, region);
        const url = o.observation.productUrl;
        return (
          <li key={`${o.observation.retailer}-${o.observation.format}`} className={cx(styles.rrow, isBest && styles.bestRow)}>
            <span className={styles.nm}>
              {label}
              {isBest && <Stamp kind="best" className={styles.bestStamp} />}
            </span>
            <span className={styles.pp}>{pctText(o)}</span>
            <span className={styles.pc}>
              {t.original ? `≈ ${t.amount}` : t.amount}
              {t.original && <small>{t.original}</small>}
              {t.unconvertible && <small className={styles.noRate}>no rate</small>}
            </span>
            {url ? (
              <a className={styles.go} href={url} target="_blank" rel="noopener noreferrer" aria-label={`Open on ${label}`}>
                <ArrowUpRight aria-hidden="true" />
              </a>
            ) : (
              <span className={styles.go} aria-hidden="true" />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Deal detail: the price ticket with its due-date card, a perforation, every retailer's current price with the BEST
 * stamp, a 90-day sparkline, and View deal / Mute. A bottom sheet on phone, a centred dialog on desktop.
 */
export function DealSheet({ deal, card, region, rev, now, isNew, justNow, onClose, onMute, onOpenBook }: DealSheetProps) {
  const engine = useEngine();
  const book = { title: deal.title, authors: deal.authors };
  const detail = useAsync<BookDetail | null>(
    () => engine.book(book, { format: deal.format, range: "90d" }),
    `${deal.title}\u001f${deal.authors}\u001f${deal.format}#${rev}`,
  );
  const d = detail.data;
  const offers: Offer[] = d ? d.offers : card ? [card.best, ...card.others] : [];
  const best = offers.find((o) => o.qualifies) ?? card?.best;
  const title = d?.title ?? card?.title ?? deal.title;
  const authors = d?.authors ?? card?.authors ?? deal.authors;
  const imageUrl = d?.imageUrl ?? card?.imageUrl ?? null;
  const lowestEver = d?.summary.lowestEver;
  const isLowest =
    !!best && !!lowestEver && !best.price.unconvertible && lowestEver.display.currency === best.price.display.currency &&
    best.price.display.amount <= lowestEver.display.amount;
  const ended = !!d && !offers.some((o) => o.qualifies);
  const gone = d === null && !card;
  const lastChecked = offers.length ? Math.max(...offers.map((o) => o.observation.observedAt)) : null;
  const retailer = best ? RETAILER_LABEL[best.observation.retailer] : null;
  const url = best?.observation.productUrl ?? null;

  const firstLoad = detail.loading && !card;
  const history = d?.history ?? [];
  const listPrice = best ? (best.list.unconvertible ? null : best.list.display) : null;

  const footer = !gone && (
    <div className={styles.actions}>
      {url && retailer && !ended ? (
        <LinkButton variant="primary" size="lg" href={url} className={styles.view} iconAfter={<ArrowUpRight aria-hidden="true" />}>
          View deal on {retailer}
        </LinkButton>
      ) : (
        <Button variant="primary" size="lg" className={styles.view} disabled>
          View deal
        </Button>
      )}
      <Button
        variant="secondary"
        size="lg"
        iconOnly
        aria-label="Mute this book"
        title="Mute this book"
        icon={<BellOff aria-hidden="true" />}
        onClick={() => onMute({ title, authors })}
      />
    </div>
  );

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={title}
      hideTitle
      footer={footer || undefined}
      className={styles.sheet}
    >
      <div className={styles.top}>
        <Cover title={title} author={authors} imageUrl={imageUrl} width={92} className={styles.cover} />
        <div className={styles.topText}>
          <div className={styles.chips}>
            <FormatChip format={deal.format} />
            {justNow ? <Badge kind="justNow" /> : isNew && <Badge kind="new" />}
            {isLowest && <Badge kind="lowest" />}
          </div>
          <h2 className={styles.title}>{title}</h2>
          <p className={styles.by}>{authors}</p>
        </div>
      </div>

      {gone ? (
        <p className={styles.gone}>This deal isn't on your list anymore. The book may have been muted, bought or taken off your TBR.</p>
      ) : (
        <>
          {firstLoad ? (
            <Skeleton variant="block" height={96} className={styles.bestSkeleton} label="Loading prices" />
          ) : best && !ended ? (
            <Ticket offer={best} region={region} />
          ) : (
            <p className={styles.gone}>This deal has ended. Prices went back up since the last check.</p>
          )}
          <Perforation className={styles.perf} />

          <h3 className={styles.sec}>
            Current prices
            {lastChecked !== null && <em className="typ">Checked {checkedAt(lastChecked, now, region)}</em>}
          </h3>
          {detail.error !== undefined && !d ? (
            <ErrorCard
              title="We couldn't load every price for this book."
              actions={
                <Button variant="primary" size="sm" onClick={detail.retry}>
                  Try again
                </Button>
              }
            >
              The deal above is still current.
            </ErrorCard>
          ) : offers.length ? (
            <RetailerRows offers={offers} best={ended ? undefined : best} region={region} />
          ) : (
            <Skeleton variant="block" height={138} label="Loading prices" />
          )}

          <h3 className={styles.sec}>
            Price history <em className="typ">Last 90 days</em>
          </h3>
          {d ? (
            <Sparkline
              series={history}
              from={now - 90 * DAY}
              now={now}
              region={region}
              list={listPrice}
              currency={best?.price.display.currency ?? listPrice?.currency ?? "USD"}
            />
          ) : detail.error === undefined ? (
            <Skeleton variant="block" height={96} label="Loading price history" />
          ) : null}
          <Button variant="ghost" size="sm" className={styles.more} onClick={onOpenBook} iconAfter={<ChevronRight aria-hidden="true" />}>
            Book details
          </Button>
        </>
      )}
    </Sheet>
  );
}
