import { cx } from "../cx";
import styles from "./RunPill.module.css";
import { runStatusLabel, type RunStatus } from "./runStatus";

export interface RunPillProps {
  status: RunStatus;
  /** Makes the pill a button (opens the run panel). */
  onClick?: () => void;
  className?: string;
}

/** Ready / Checking with progress / Next check / Paused. The flap colour shows the state. */
export function RunPill({ status, onClick, className }: RunPillProps) {
  const label = runStatusLabel(status);
  const cls = cx(styles.pill, styles[status.kind], className);
  const body = (
    <>
      {status.kind === "checking" ? (
        <span className={styles.spin} aria-hidden="true" />
      ) : (
        <span className={styles.dot} aria-hidden="true" />
      )}
      <span className={styles.label}>{label}</span>
      {status.kind === "checking" && (
        <span className={styles.bar} aria-hidden="true">
          <i style={{ width: `${status.total > 0 ? Math.min(100, (status.done / status.total) * 100) : 0}%` }} />
        </span>
      )}
    </>
  );
  if (onClick) {
    return (
      <button type="button" className={cx(styles.hit, className)} onClick={onClick} title={label}>
        <span className={cx(styles.pill, styles[status.kind])}>{body}</span>
      </button>
    );
  }
  return (
    <span className={cls} role="status" title={label}>
      {body}
    </span>
  );
}
