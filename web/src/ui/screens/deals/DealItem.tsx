import { ArrowUpRight, BellOff, CircleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { RETAILER_LABEL } from "../../../core";
import type { DealCard, RegionCode } from "../../../engine/api";
import { Badge, BookCard, Button, LinkButton, type RenderMode } from "../../components";
import styles from "./DealsScreen.module.css";
import { inlinePrice, offerPrice } from "./format";

/** Deal ids that have already folded in once this session, so a re-render or remount doesn't replay it. */
const foldedIn = new Set<string>();

export interface DealItemProps {
  id: string;
  card: DealCard;
  mode: RenderMode;
  region: RegionCode;
  /** New since the last check: tangerine fold and NEW (bone fold otherwise). */
  isNew: boolean;
  /** Arrived during a check in this session: JUST NOW, and it folds in. */
  justNow: boolean;
  /** Desktop says "View deal", the phone card "View". */
  desktop: boolean;
  onOpen: () => void;
  onMute: () => void;
}

/** One deal: the shared BookCard with the best price, where it is, the other retailers, Mute and View deal. */
export function DealItem({ id, card, mode, region, isNew, justNow, desktop, onOpen, onMute }: DealItemProps) {
  const [animate] = useState(() => justNow && !foldedIn.has(id));
  useEffect(() => {
    if (justNow) foldedIn.add(id);
  }, [id, justNow]);

  const best = card.best;
  const retailer = RETAILER_LABEL[best.observation.retailer];
  const url = best.observation.productUrl;
  const also = card.others[0];
  const list = mode === "list";
  const unconvertible = best.price.unconvertible;

  const where = (
    <span className={styles.where}>
      on <b>{retailer}</b>
      {also && !list && (
        <>
          {" "}
          · also: {RETAILER_LABEL[also.observation.retailer]} {inlinePrice(also.price, region)}
          {card.others.length > 1 && ` +${card.others.length - 1}`}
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
      badges={justNow ? <Badge kind="justNow" /> : isNew ? <Badge kind="new" /> : undefined}
      price={offerPrice(best, region)}
      meta={
        unconvertible ? (
          <span className={styles.unconvertible}>
            <CircleAlert aria-hidden="true" />
            In {best.price.charged.currency} · no exchange rate yet
          </span>
        ) : undefined
      }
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
              aria-label={`View deal on ${retailer}: ${card.title}`}
            >
              {desktop ? "View deal" : "View"}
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
        <b>{title}</b> is muted. Its deals won't show here.
      </p>
      <Button variant="ghost" size="sm" onClick={onUndo}>
        Undo
      </Button>
    </div>
  );
}
