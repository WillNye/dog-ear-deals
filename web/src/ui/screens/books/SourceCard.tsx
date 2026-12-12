import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button, buttonClass, cx } from "../../components";
import styles from "./books.module.css";

export type SourceTone = "ok" | "idle" | "busy" | "warn" | "error";

export interface SourceStatus {
  tone: SourceTone;
  text: ReactNode;
  /** 0–1 for a determinate bar while syncing; null for indeterminate. Omit for no bar. */
  progress?: number | null;
}

export interface SourceCardProps {
  icon?: ReactNode;
  title: ReactNode;
  /** Small text beside the title, e.g. "· 48". */
  titleNote?: ReactNode;
  status: SourceStatus;
  /** A short line under the status (the Chirp note). */
  note?: ReactNode;
  action?: ReactNode;
  className?: string;
}

/** One source in the "Sources & sync" strip: a wishlist, a library, or an imported list. */
export function SourceCard({ icon, title, titleNote, status, note, action, className }: SourceCardProps) {
  return (
    <div className={cx(styles.src, status.tone === "error" && styles.srcErr, className)}>
      {icon && (
        <span className={styles.srcIcon} aria-hidden="true">
          {icon}
        </span>
      )}
      <div className={styles.srcText}>
        <b>
          {title}
          {titleNote && <small> {titleNote}</small>}
        </b>
        <span className={cx(styles.srcStatus, styles[`tone_${status.tone}`])}>
          {status.tone === "ok" && <i className={styles.dot} aria-hidden="true" />}
          {status.tone === "busy" && <i className={styles.spin} aria-hidden="true" />}
          <span className={styles.srcStatusText}>{status.text}</span>
        </span>
        {note && <span className={styles.srcNote}>{note}</span>}
        {status.progress !== undefined && (
          <span
            className={cx(styles.prog, status.progress === null && styles.progIndet)}
            role="progressbar"
            aria-label="Sync progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={status.progress === null ? undefined : Math.round(status.progress * 100)}
          >
            <i style={status.progress === null ? undefined : { width: `${Math.round(status.progress * 100)}%` }} />
          </span>
        )}
      </div>
      {action && <div className={styles.srcAction}>{action}</div>}
    </div>
  );
}

/** The "Sync now" button used on every source. */
export function SyncNowButton({
  onClick,
  disabled,
  label,
}: {
  onClick: () => void;
  disabled?: boolean;
  /** Accessible name, e.g. "Sync now: Audible wishlist". */
  label?: string;
}) {
  return (
    <Button size="sm" icon={<RefreshCw aria-hidden="true" />} onClick={onClick} disabled={disabled} aria-label={label}>
      Sync now
    </Button>
  );
}

/** Reconnect / Sign in / Connect: goes to Stores & connections. */
export function ConnectLink({ children, label, primary }: { children: ReactNode; label?: string; primary?: boolean }) {
  return (
    <Link to="/settings/stores" className={buttonClass({ variant: primary ? "primary" : "secondary", size: "sm" })} aria-label={label}>
      {children}
    </Link>
  );
}
