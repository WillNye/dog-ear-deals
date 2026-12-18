import type { ElementType, HTMLAttributes, ReactNode } from "react";
import foldStyles from "../Fold/Fold.module.css";
import { cx } from "../cx";
import styles from "./Card.module.css";

export type CardFlap = "new" | "active" | "none";

export interface CardProps extends HTMLAttributes<HTMLElement> {
  /** new = tangerine flap (new since the last check); active = bone flap (still active); none = no fold. Default active. */
  flap?: CardFlap;
  /** card = 26px fold on phone, 30px on desktop; panel = 44px fold and roomier padding. Default card. */
  size?: "card" | "panel";
  /** Remove the inner padding (for full-bleed content such as grouped list rows). */
  flush?: boolean;
  /** Fold in on mount (new deals). */
  animateIn?: boolean;
  /** Hover lift and pointer cursor, for cards that are themselves a control. */
  interactive?: boolean;
  /** Soft outer shadow on a wrapper element. Default true. */
  shadow?: boolean;
  /** Class for the shadow wrapper (use it for grid placement). */
  wrapperClassName?: string;
  as?: ElementType;
  children?: ReactNode;
}

/** A folded page surface: deal cards, panels, grouped settings. */
export function Card({
  flap = "active",
  size = "card",
  flush,
  animateIn,
  interactive,
  shadow = true,
  wrapperClassName,
  as: Tag = "div",
  className,
  children,
  ...rest
}: CardProps) {
  const card = (
    <Tag
      data-flap={flap}
      className={cx(
        styles.card,
        size === "panel" && styles.panel,
        styles[flap],
        flush && styles.flush,
        interactive && styles.interactive,
        animateIn && foldStyles.animateIn,
        className,
      )}
      {...rest}
    >
      {children}
    </Tag>
  );
  return shadow ? <div className={cx(styles.wrap, wrapperClassName)}>{card}</div> : card;
}
