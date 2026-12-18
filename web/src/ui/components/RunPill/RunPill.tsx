import { cx } from "../cx";
import styles from "./RunPill.module.css";
import { runStatusLabel, type RunStatus } from "./runStatus";

export interface RunPillProps {
  status: RunStatus;
  /** Makes the pill a button (opens the run panel). */
  onClick?: () => void;
  className?: string;
  /**
   * On a phone (under 480px), a check in progress shows just "2 of 6" beside the spinner and bar, so the pill fits
   * beside a page title. Its accessible name and tooltip keep the full "Checking… 2 of 6 retailers".
   */
  compact?: boolean;
}

/** Ready / Checking with progress / Next check / Paused. The flap colour shows the state. */
export function RunPill({ status, onClick, className, compact }: RunPillProps) {
  const label = runStatusLabel(status);
  const cls = cx(styles.pill, styles[status.kind], compact && styles.compact, className);
  const body = (
    <>
      {status.kind === "checking" ? (
        <span className={styles.spin} aria-hidden="true" />
      ) : (
        <span className={styles.dot} aria-hidden="true" />
      )}
      <span className={styles.label}>
        {status.kind === "checking" ? (
          <>
            <span data-long="">Checking… </span>
            {status.done} of {status.total}
            <span data-long=""> retailers</span>
          </>
        ) : (
          label
        )}
      </span>
      {status.kind === "checking" && (
        <span className={styles.bar} aria-hidden="true">
          <i style={{ width: `${status.total > 0 ? Math.min(100, (status.done / status.total) * 100) : 0}%` }} />
        </span>
      )}
    </>
  );
  if (onClick) {
    return (
      <button type="button" className={cx(styles.hit, className)} onClick={onClick} title={label} aria-label={label}>
        <span className={cx(styles.pill, styles[status.kind], compact && styles.compact)}>{body}</span>
      </button>
    );
  }
  return (
    <span className={cls} role="status" title={label} aria-label={label}>
      {body}
    </span>
  );
}
