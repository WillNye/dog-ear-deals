import { cx } from "../cx";
import styles from "./Badge.module.css";

export type BadgeKind = "new" | "lowest" | "justNow" | "count";

export interface BadgeProps {
  kind: BadgeKind;
  /** The number, for kind="count". */
  count?: number;
  /** Count size: sm 22px (list rows), md 26px, lg 30px (page titles). Default lg. */
  size?: "sm" | "md" | "lg";
  /** Accessible label for a count (e.g. "8 deals"); the number alone is read otherwise. */
  label?: string;
  className?: string;
}

const TEXT: Record<Exclude<BadgeKind, "count">, string> = {
  new: "New",
  lowest: "Lowest ever",
  justNow: "Just now",
};

/** NEW / LOWEST EVER / JUST NOW tags, and the folded tangerine count badge. */
export function Badge({ kind, count, size = "lg", label, className }: BadgeProps) {
  if (kind === "count") {
    return (
      <span className={cx(styles.count, size !== "lg" && styles[size], className)} aria-label={label}>
        {count ?? 0}
      </span>
    );
  }
  return <span className={cx(styles.tag, kind !== "lowest" && styles[kind], className)}>{TEXT[kind]}</span>;
}
