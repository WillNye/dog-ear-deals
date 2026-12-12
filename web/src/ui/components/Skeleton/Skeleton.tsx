import type { CSSProperties } from "react";
import { cx } from "../cx";
import styles from "./Skeleton.module.css";

export interface SkeletonProps {
  /** card = folded card with cover and lines (deal/book rows); line = one text line; block = a plain rectangle. */
  variant?: "card" | "line" | "block";
  /** For card: how many cards. Default 1. */
  count?: number;
  /** For line/block: CSS width. */
  width?: number | string;
  /** For line/block: CSS height. */
  height?: number | string;
  /** Accessible label for the loading region. Default "Loading". */
  label?: string;
  className?: string;
}

const CARD_LINES: Array<CSSProperties[]> = [
  [{ width: "30%" }, { width: "78%", height: 14 }, { width: "46%" }, { width: "58%", marginTop: 6, height: 16 }],
  [{ width: "26%" }, { width: "64%", height: 14 }, { width: "38%" }, { width: "52%", marginTop: 6, height: 16 }],
];

/** Loading placeholders. Announced once as "Loading" via role=status. */
export function Skeleton({ variant = "card", count = 1, width, height, label = "Loading", className }: SkeletonProps) {
  if (variant !== "card") {
    return (
      <span
        role="status"
        aria-label={label}
        className={cx(variant === "line" ? styles.line : styles.block, className)}
        style={{ width: width ?? "100%", height, display: "block" }}
      />
    );
  }
  return (
    <div role="status" aria-label={label} className={className}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={styles.card} aria-hidden="true">
          <div className={styles.cover} />
          <div className={styles.lines}>
            {CARD_LINES[i % CARD_LINES.length].map((s, j) => (
              <i key={j} className={styles.line} style={s} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
