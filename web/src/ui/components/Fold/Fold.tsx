import type { CSSProperties, ElementType, HTMLAttributes, ReactNode } from "react";
import { cx } from "../cx";
import styles from "./Fold.module.css";

export interface FoldProps extends HTMLAttributes<HTMLElement> {
  /** Resting fold size in px, or any CSS length / token (e.g. "var(--f-panel)"). Default 24px. */
  size?: number | string;
  /** Flap colour: any CSS colour or token, e.g. "var(--accent)". Default the bone flap. */
  flapColor?: string;
  /** Fold in from flat on mount (280ms spring; a fade under reduced motion). */
  animateIn?: boolean;
  /** Lift the flap a little on hover and focus. */
  lift?: boolean;
  /** Wrap in an element carrying the soft outer shadow (the clip-path would cut a box-shadow). */
  shadow?: boolean;
  /** Class for the shadow wrapper, when `shadow` is set. */
  wrapperClassName?: string;
  as?: ElementType;
  children?: ReactNode;
}

/** Style object setting the fold custom properties; useful when composing the fold class in your own CSS. */
export function foldVars(size?: number | string, flapColor?: string): CSSProperties {
  const vars: Record<string, string> = {};
  if (size !== undefined) vars["--fold-size"] = typeof size === "number" ? `${size}px` : size;
  if (flapColor !== undefined) vars["--fc"] = flapColor;
  return vars as CSSProperties;
}

export const foldClass = styles.fold;

/** A surface with its top-right corner turned down. */
export function Fold({
  size,
  flapColor,
  animateIn,
  lift,
  shadow,
  wrapperClassName,
  as: Tag = "div",
  className,
  style,
  children,
  ...rest
}: FoldProps) {
  const el = (
    <Tag
      className={cx(styles.fold, lift && styles.lift, animateIn && styles.animateIn, className)}
      style={{ ...foldVars(size, flapColor), ...style }}
      {...rest}
    >
      {children}
    </Tag>
  );
  if (!shadow) return el;
  return <div className={cx(styles.shadow, wrapperClassName)}>{el}</div>;
}
