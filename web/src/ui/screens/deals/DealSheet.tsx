import { ArrowUpRight, Bell, BellOff, ChevronRight } from "lucide-react";
import type { BookDetail, DealCard, Offer, RegionCode } from "../../../engine/api";
import {
  Badge, Button, Cover, cx, DueDateCard, ErrorCard, FormatChip, formatMoney, listKnown, LinkButton, Perforation,
  priceText, safeRetailerUrl, Sheet, shortDate, Skeleton, Stamp, shownDiscount, timeOrDate, type DueDateLine, storeName,
} from "../../components";
import { useEngine } from "../../engine/provider";
import styles from "./DealSheet.module.css";
import { foundInRun, type DealRef } from "./format";
import { PRICE_LINES_BLOCK_H, PriceLines } from "./PriceLines";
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
  /** From the list's card; undefined when the sheet was opened from a URL before the list had the card. */
  isNew: boolean | undefined;
  /** The last check's run id, to tell "New" from the sheet's own prices when there is no card. */
  latestRunId: number | null;
  justNow: boolean;
  onClose: () => void;
  onMute: (book: { title: string; authors: string }) => void;
  onUnmute: (book: { title: string; authors: string }) => void;
  onOpenBook: () => void;
}

/** "−72%" for a discount, "List" at full price, nothing when the store gave no list price. */
function pctText(o: Offer): string {
  const pct = shownDiscount(o);
  if (pct !== null) return `−${pct}%`;
  return listKnown(o) ? "List" : "";
}

function Ticket({ offer, region }: { offer: Offer; region: RegionCode }) {
  const t = priceText(offer.price, region);
  const pct = shownDiscount(offer);
  const list = pct !== null ? formatMoney(t.original || offer.list.unconvertible ? offer.list.charged : offer.list.display, region) : null;
  const retailer = storeName(offer.observation.retailer);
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
              {`≈\u00a0${t.amount}`}
              <small>({t.original})</small>
            </>
          ) : (
            t.amount
          )}
        </p>
        {pct !== null && (
          <div className={styles.bestMeta}>
            <Stamp kind="discount">{`${pct}% off`}</Stamp>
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
            Charged in {t.currency}. There’s no exchange rate for it yet, so this deal counts on its discount alone.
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
        const label = storeName(o.observation.retailer);
        const t = priceText(o.price, region);
        const url = safeRetailerUrl(o.observation.retailer, o.observation.productUrl);
        return (
          <li key={`${o.observation.retailer}-${o.observation.format}`} className={cx(styles.rrow, isBest && styles.bestRow)}>
            <span className={styles.nm}>
              {label}
              {isBest && <Stamp kind="best" className={styles.bestStamp} />}
            </span>
            <span className={styles.pp}>{pctText(o)}</span>
            <span className={styles.pc}>
              {t.original ? `≈ ${t.amount}` : t.amount}
              {t.original && <small>({t.original})</small>}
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
 * stamp, a 90-day chart with a line per store, and View deal / Mute. A bottom sheet on phone, a dialog on desktop.
 */
export function DealSheet({ deal, card, region, rev, now, isNew: cardIsNew, latestRunId, justNow, onClose, onMute, onUnmute, onOpenBook }: DealSheetProps) {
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
  const isNew = cardIsNew ?? (!!d && foundInRun(d.offers.filter((o) => o.qualifies), latestRunId));
  const gone = d === null && !card;
  const muted = !!d?.muted;
  // Prices failed and the list had no card for this deal: nothing true to show but the failure.
  const failed = detail.error !== undefined && !d;
  const failedBare = failed && !card;
  const lastChecked = offers.length ? Math.max(...offers.map((o) => o.observation.observedAt)) : null;
  const retailer = best ? storeName(best.observation.retailer) : null;
  const url = best ? safeRetailerUrl(best.observation.retailer, best.observation.productUrl) : null;

  const firstLoad = detail.loading && !card;
  const listPrice = best && listKnown(best) && !best.list.unconvertible ? best.list.display : null;

  const footer = !gone && !failedBare && (
    <div className={styles.actions}>
      {url && retailer && !ended && !muted ? (
        <LinkButton variant="primary" size="lg" href={url} className={styles.view} iconAfter={<ArrowUpRight aria-hidden="true" />}>
          View deal on {retailer}
        </LinkButton>
      ) : (
        <Button variant="primary" size="lg" className={styles.view} disabled>
          View deal
        </Button>
      )}
      {muted ? (
        <Button variant="secondary" size="lg" icon={<Bell aria-hidden="true" />} onClick={() => onUnmute({ title, authors })}>
          Unmute
        </Button>
      ) : (
        <Button
          variant="secondary"
          size="lg"
          iconOnly
          aria-label="Mute this book"
          title="Mute this book"
          icon={<BellOff aria-hidden="true" />}
          onClick={() => onMute({ title, authors })}
        />
      )}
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
      bodyClassName={styles.body}
    >
      <div className={styles.top}>
        <Cover title={title} author={authors} imageUrl={imageUrl} width={92} className={styles.cover} />
        <div className={styles.topText}>
          <div className={styles.chips}>
            <FormatChip format={deal.format} />
            {isNew && <Badge kind="new" />}
            {justNow && <Badge kind="justNow" />}
            {isLowest && <Badge kind="lowest" />}
          </div>
          <h2 className={styles.title}>{title}</h2>
          <p className={styles.by}>{authors}</p>
        </div>
      </div>

      {gone ? (
        <p className={styles.gone}>This deal isn’t on your list anymore. The book may have been muted, bought or taken off your TBR.</p>
      ) : failedBare ? (
        <ErrorCard
          title="We couldn’t load this deal’s prices."
          actions={
            <Button variant="primary" size="sm" onClick={detail.retry}>
              Try again
            </Button>
          }
        >
          Your books and prices are safe. Try again in a moment.
        </ErrorCard>
      ) : (
        <>
          {muted && (
            <p className={styles.muted}>
              <BellOff aria-hidden="true" />
              <span>
                <b>{title}</b> is muted. Its deals won’t show here.
              </span>
            </p>
          )}
          {firstLoad ? (
            <Skeleton variant="block" height={96} className={styles.bestSkeleton} label="Loading prices" />
          ) : best && !ended ? (
            <Ticket offer={best} region={region} />
          ) : ended ? (
            <p className={styles.gone}>This deal has ended. Prices went back up since the last check.</p>
          ) : null}
          <Perforation className={styles.perf} />

          <h3 className={styles.sec}>
            Current prices
            {lastChecked !== null && <em className="typ">Checked {timeOrDate(lastChecked, now, region)}</em>}
          </h3>
          {failed ? (
            <ErrorCard
              title="We couldn’t load every price for this book."
              actions={
                <Button variant="primary" size="sm" onClick={detail.retry}>
                  Try again
                </Button>
              }
            >
              The price above is from your last check.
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
            <PriceLines detail={d} from={now - 90 * DAY} now={now} region={region} list={listPrice} />
          ) : !failed ? (
            <Skeleton variant="block" height={PRICE_LINES_BLOCK_H} label="Loading price history" />
          ) : null}
          <Button variant="ghost" size="sm" className={styles.more} onClick={onOpenBook} iconAfter={<ChevronRight aria-hidden="true" />}>
            Book details
          </Button>
        </>
      )}
    </Sheet>
  );
}
