import type { ReactNode } from "react";
import { cx } from "../cx";
import styles from "./EmptyState.module.css";
import { SleepyPage } from "./SleepyPage";

export interface EmptyStateProps {
  /** e.g. "Your TBR is playing hard to get." */
  title: ReactNode;
  /** Supporting copy. */
  children?: ReactNode;
  /** Buttons (e.g. a small primary + a ghost). */
  actions?: ReactNode;
  /** Small caps label on the card's header rule (e.g. "Empty"); blank by default. */
  kicker?: ReactNode;
  /** Replace the sleepy page character. Pass null for no art. */
  art?: ReactNode;
  /** The card normally sits on bone paper; set when it sits on a white surface. */
  onSurface?: boolean;
  /** Heading level for the title. Default h2. */
  headingLevel?: 2 | 3 | 4;
  className?: string;
}

/** The empty state: a ruled catalog card, the sleepy dog-eared page, a title, copy and actions. */
export function EmptyState({
  title,
  children,
  actions,
  kicker,
  art,
  onSurface,
  headingLevel = 2,
  className,
}: EmptyStateProps) {
  const H = `h${headingLevel}` as "h2";
  return (
    <section className={cx(styles.catalog, onSurface && styles.onSurface, className)}>
      <span className={styles.kicker}>{kicker}</span>
      <div className={styles.empty}>
        {art === undefined ? <SleepyPage className={styles.art} /> : art}
        <div>
          <H className={styles.title}>{title}</H>
          {children && <div className={styles.body}>{children}</div>}
          {actions && <div className={styles.actions}>{actions}</div>}
        </div>
      </div>
    </section>
  );
}
