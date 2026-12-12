import { RefreshCw } from "lucide-react";
import { useId, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { ProviderCode } from "../../../engine/api";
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

/** Sync now syncs every source at once, so its name says so wherever the button sits. */
export const SYNC_ALL_LABEL = "Sync now: every wishlist and library";
/** The visible line under the Wishlist's sources, and the button's description while it can run. */
export const SYNC_NOTE = "Sync now refreshes every wishlist and library, with no price check.";

/**
 * The "Sync now" button used on every source. It stays visible while a job runs, disabled, with the reason as its
 * description and tooltip.
 */
export function SyncNowButton({ sync }: { sync: { start: () => void; busy: boolean; reason: string | null } }) {
  const id = useId();
  const why = sync.reason ?? SYNC_NOTE;
  return (
    <>
      <Button
        size="sm"
        icon={<RefreshCw aria-hidden="true" />}
        onClick={sync.start}
        disabled={sync.busy}
        aria-label={SYNC_ALL_LABEL}
        aria-describedby={id}
        title={why}
      >
        Sync now
      </Button>
      <span id={id} className="visually-hidden">
        {why}
      </span>
    </>
  );
}

/** Reconnect / Sign in / Connect / Manage: goes to Stores & connections, straight into the store's sign-in for one. */
export function ConnectLink({ children, label, primary, connect }: { children: ReactNode; label?: string; primary?: boolean; connect?: ProviderCode }) {
  return (
    <Link to={connect ? `/settings/stores?connect=${connect}` : "/settings/stores"} className={buttonClass({ variant: primary ? "primary" : "secondary", size: "sm" })} aria-label={label}>
      {children}
    </Link>
  );
}
