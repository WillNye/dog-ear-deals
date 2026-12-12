import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Card } from "../Card/Card";
import { BookLink } from "../bookLink";
import { Cover } from "../Cover/Cover";
import type { RenderMode } from "../collection/types";
import { cx } from "../cx";
import foldStyles from "../Fold/Fold.module.css";
import { FormatChip, type BookFormat } from "../FormatChip/FormatChip";
import { Perforation } from "../Perforation/Perforation";
import { noRateText } from "../price";
import { Stamp } from "../Stamp/Stamp";
import styles from "./BookCard.module.css";

export interface BookPrice {
  /** The price to pay, already formatted: "$4.99", or the converted "£6.30" when `original` is set. */
  amount: string;
  /** Store-currency price when `amount` is a conversion; shown as "≈ £6.30 ($7.99)". */
  original?: string;
  /** Struck-through list price, e.g. "$17.99". */
  list?: string;
  /** Discount stamp text, e.g. "72% off". */
  discount?: string;
  /** The store's currency code when there is no exchange rate: `amount` is in it, and the card flags it. */
  noRate?: string;
}

export interface BookCardProps {
  title: string;
  /** One name, or several (joined with commas). */
  authors: string | string[];
  format?: BookFormat;
  coverUrl?: string | null;
  /** card = phone list / desktop deal grid; grid = cover tile; list = compact row. Matches BookCollection's modes. */
  mode?: RenderMode;
  /** new = tangerine fold (new since the last check); active = bone fold; none (default) = no fold. */
  fold?: "new" | "active" | "none";
  /** Tags beside the format chip, e.g. <Badge kind="new" />. */
  badges?: ReactNode;
  price?: BookPrice;
  /** Extra line under the authors (narrator, origin chips, "Owned on Kobo"…). */
  meta?: ReactNode;
  /**
   * Actions and "where" text. card: under a dashed stub divider; grid: under the text; list: at the row's end.
   * Interactive elements here stay clickable above the card's link.
   */
  footer?: ReactNode;
  /** Opens book details as a sheet over the current screen (the title becomes the card's link). */
  bookKey?: string;
  /** With bookKey: open the details on this format (an owned audiobook opens on the audiobook). */
  linkFormat?: BookFormat;
  /** Alternative to bookKey: the title becomes a button calling this. */
  onOpen?: () => void;
  /** Greyed out (muted books). */
  muted?: boolean;
  /** Fold in on mount (a deal that just arrived). */
  animateIn?: boolean;
  /** Title heading level. Default 3. */
  headingLevel?: 2 | 3 | 4;
  className?: string;
}

function authorText(authors: string | string[]) {
  return Array.isArray(authors) ? authors.join(", ") : authors;
}

function Price({ price }: { price: BookPrice }) {
  return (
    <div className={styles.price}>
      <b className={styles.amount}>
        {price.original ? (
          <>
            ≈ {price.amount}
            <small>({price.original})</small>
          </>
        ) : (
          price.amount
        )}
      </b>
      {price.discount && <Stamp kind="discount">{price.discount}</Stamp>}
      {price.list && (
        <s className={styles.list}>
          <span className="visually-hidden">List price </span>
          {price.list}
        </s>
      )}
      {price.noRate && (
        <span className={styles.noRate}>
          <CircleAlert aria-hidden="true" />
          {noRateText(price.noRate)}
        </span>
      )}
    </div>
  );
}

function Title({
  title,
  level,
  bookKey,
  linkFormat,
  onOpen,
}: {
  title: string;
  level: 2 | 3 | 4;
  bookKey?: string;
  linkFormat?: BookFormat;
  onOpen?: () => void;
}) {
  const H = `h${level}` as "h3";
  let inner: ReactNode = title;
  if (bookKey !== undefined) {
    inner = (
      <BookLink bookKey={bookKey} format={linkFormat} className={styles.open}>
        {title}
      </BookLink>
    );
  } else if (onOpen) {
    inner = (
      <button type="button" className={styles.open} onClick={onOpen}>
        {title}
      </button>
    );
  }
  return <H className={styles.title}>{inner}</H>;
}

/** The shared book card for Deals, Wishlist, Library and the lists screens. */
export function BookCard({
  title,
  authors,
  format,
  coverUrl,
  mode = "card",
  fold = "none",
  badges,
  price,
  meta,
  footer,
  bookKey,
  linkFormat,
  onOpen,
  muted,
  animateIn,
  headingLevel = 3,
  className,
}: BookCardProps) {
  const by = authorText(authors);
  const chips = (format || badges) && (
    <div className={styles.chips}>
      {format && <FormatChip format={format} />}
      {badges}
    </div>
  );
  const heading = <Title title={title} level={headingLevel} bookKey={bookKey} linkFormat={linkFormat} onOpen={onOpen} />;
  const metaEl = meta && <div className={cx(styles.metaSlot, styles.above)}>{meta}</div>;

  if (mode === "grid") {
    const folded = fold !== "none";
    return (
      <article className={cx(styles.tile, muted && styles.muted, className)} data-fold={fold}>
        <div
          className={cx(
            styles.cv,
            folded && styles.folded,
            fold === "new" && styles.new,
            animateIn && foldStyles.animateIn,
          )}
        >
          <Cover title={title} author={by} imageUrl={coverUrl} width="100%" muted={muted} className={styles.coverGrid} />
          {folded && <span aria-hidden="true" className={cx(foldStyles.flap, styles.flapEl)} />}
        </div>
        {chips}
        {heading}
        <p className={styles.by}>{by}</p>
        {metaEl}
        {price && <Price price={price} />}
        {footer && <div className={cx(styles.tileFoot, styles.above)}>{footer}</div>}
      </article>
    );
  }

  if (mode === "list") {
    return (
      <article
        className={cx(styles.row, fold !== "none" && styles[fold], muted && styles.muted, className)}
        data-fold={fold}
      >
        <Cover title={title} author={by} imageUrl={coverUrl} width={44} muted={muted} />
        <div className={styles.rowText}>
          {heading}
          <p className={styles.by}>{by}</p>
          {metaEl}
        </div>
        {chips}
        {price && <Price price={price} />}
        {footer && <div className={cx(styles.rowFoot, styles.above)}>{footer}</div>}
      </article>
    );
  }

  return (
    <Card
      as="article"
      flap={fold}
      animateIn={animateIn}
      className={cx(styles.card, muted && styles.muted, className)}
      data-fold={fold}
    >
      <div className={styles.top}>
        <Cover title={title} author={by} imageUrl={coverUrl} muted={muted} className={styles.coverCard} />
        <div className={styles.info}>
          {chips}
          {heading}
          <p className={styles.by}>{by}</p>
          {metaEl}
          {price && <Price price={price} />}
        </div>
      </div>
      {footer && (
        <>
          <Perforation variant="stub" className={styles.stub} />
          <div className={cx(styles.foot, styles.above)}>{footer}</div>
        </>
      )}
    </Card>
  );
}
