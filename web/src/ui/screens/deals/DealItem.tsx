import { ArrowUpRight, BellOff } from "lucide-react";
import { useEffect, useState } from "react";
import type { DealCard, RegionCode } from "../../../engine/api";
import { Badge, BookCard, Button, LinkButton, offerPrice, type RenderMode, safeRetailerUrl, shortPrice, storeName } from "../../components";
import styles from "./DealsScreen.module.css";

/** Deal ids that have already folded in once this session, so a re-render or remount doesn't replay it. */
const foldedIn = new Set<string>();

export interface DealItemProps {
  id: string;
  card: DealCard;
  mode: RenderMode;
  region: RegionCode;
  /** Found in the latest check: tangerine fold and NEW (bone fold otherwise). */
  isNew: boolean;
  /** Arrived during a check in the last few minutes: JUST NOW beside NEW (never instead of it), and it folds in. */
  justNow: boolean;
  onOpen: () => void;
  onMute: () => void;
}

/**
 * One deal: the shared BookCard with the best price, the other retailers, Mute, and a link straight to the store's
 * page for the book ("Kindle ↗", a new tab). The rest of the card opens the deal sheet.
 */
export function DealItem({ id, card, mode, region, isNew, justNow, onOpen, onMute }: DealItemProps) {
  const [animate] = useState(() => justNow && !foldedIn.has(id));
  useEffect(() => {
    if (justNow) foldedIn.add(id);
  }, [id, justNow]);

  const best = card.best;
  const retailer = storeName(best.observation.retailer);
  const url = safeRetailerUrl(best.observation.retailer, best.observation.productUrl);
  const also = card.others[0];
  const list = mode === "list";

  const alsoPrice = also && (
    // The price never truncates; the store name gives way first.
    <span className={styles.alsoPrice}>
      {shortPrice(also.price, region)}
      {card.others.length > 1 && ` +${card.others.length - 1}`}
    </span>
  );
  // With a store link the link names the store ("Kindle ↗"), so the text only adds where else it's on sale.
  const where = url ? (
    <span className={styles.where}>
      {also && !list && (
        <>
          <span className={styles.alsoName}>Also on {storeName(also.observation.retailer)}</span>
          {alsoPrice}
        </>
      )}
    </span>
  ) : (
    <span className={styles.where}>
      <span className={styles.whereMain}>
        on <b>{retailer}</b>
      </span>
      {also && !list && (
        <>
          <span className={styles.alsoName}>· also: {storeName(also.observation.retailer)}</span>
          {alsoPrice}
        </>
      )}
    </span>
  );

  return (
    <BookCard
      mode={list ? "list" : "card"}
      title={card.title}
      authors={card.authors}
      format={card.format}
      coverUrl={card.imageUrl}
      fold={isNew ? "new" : "active"}
      animateIn={animate}
      badges={
        justNow || isNew ? (
          <>
            {isNew && <Badge kind="new" />}
            {justNow && <Badge kind="justNow" />}
          </>
        ) : undefined
      }
      price={offerPrice(best, region)}
      onOpen={onOpen}
      footer={
        <>
          {where}
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            aria-label={`Mute ${card.title}`}
            title="Mute"
            icon={<BellOff aria-hidden="true" />}
            onClick={onMute}
            className={styles.muteBtn}
          />
          {url && (
            <LinkButton
              variant="tint"
              size="sm"
              href={url}
              iconAfter={<ArrowUpRight aria-hidden="true" />}
              aria-label={`Open ${card.title} on ${retailer} (new tab)`}
              title={`Open on ${retailer}`}
              className={styles.storeLink}
            >
              {retailer}
            </LinkButton>
          )}
        </>
      }
    />
  );
}

/** What a deal turns into right after Mute, until the list refreshes: a slim row with Undo. */
export function MutedRow({ title, onUndo }: { title: string; onUndo: () => void }) {
  return (
    <div className={styles.mutedRow}>
      <BellOff aria-hidden="true" />
      <p>
        <b>{title}</b> is muted. Its deals won’t show here.
      </p>
      <Button variant="ghost" size="sm" onClick={onUndo}>
        Undo
      </Button>
    </div>
  );
}
