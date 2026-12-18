import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "../cx";
import styles from "./ErrorCard.module.css";

export interface ErrorCardProps {
  /** e.g. "Kobo didn't answer this time." */
  title: ReactNode;
  children?: ReactNode;
  /** Buttons: e.g. a small primary Retry plus a small secondary Details. */
  actions?: ReactNode;
  /** Replace the alert icon. */
  icon?: ReactNode;
  className?: string;
}

/** The error state: peach folded card, alert icon, title, copy, actions. Announced with role=alert. */
export function ErrorCard({ title, children, actions, icon, className }: ErrorCardProps) {
  return (
    <div role="alert" className={cx(styles.err, className)}>
      <span className={styles.icon} aria-hidden="true">
        {icon ?? <TriangleAlert />}
      </span>
      <div>
        <b className={styles.title}>{title}</b>
        {children && <div className={styles.body}>{children}</div>}
        {actions && <div className={styles.actions}>{actions}</div>}
      </div>
    </div>
  );
}
