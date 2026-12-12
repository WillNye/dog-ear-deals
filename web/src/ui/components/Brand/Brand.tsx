import type { CSSProperties } from "react";
import { cx } from "../cx";
import styles from "./Brand.module.css";

export interface BrandMarkProps {
  /** Pixel size. Default 30. */
  size?: number;
  className?: string;
}

/** The brand mark: a tangerine page with an ember folded flap and ink-blue text lines. Decorative. */
export function BrandMark({ size = 30, className }: BrandMarkProps) {
  return (
    <svg
      className={cx(styles.mark, className)}
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M7.5 3h13L28 10.5V26a3 3 0 0 1-3 3H7.5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3z" fill="var(--accent)" />
      <path d="M20.5 3v5a2.5 2.5 0 0 0 2.5 2.5h5z" fill="var(--ember)" />
      <path d="M9.5 16h9M9.5 21.5h12" stroke="var(--on-accent)" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

export interface WordmarkProps {
  /** Font size in px (the mark scales with it). Default 21. */
  size?: number;
  /** Hide the mark. */
  textOnly?: boolean;
  className?: string;
}

/** "dog-ear deals" in Bricolage 800 with a tangerine hyphen. */
export function Wordmark({ size = 21, textOnly, className }: WordmarkProps) {
  const style: CSSProperties = { fontSize: size };
  return (
    <span className={cx(styles.wordmark, className)} style={style}>
      {!textOnly && <BrandMark size={Math.round(size * 1.45)} />}
      <span>
        dog<span className={styles.dash}>-</span>ear deals
      </span>
    </span>
  );
}
