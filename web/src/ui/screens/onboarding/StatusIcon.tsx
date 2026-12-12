import { Check, X } from "lucide-react";
import { cx } from "../../components";
import styles from "./Check.module.css";
import type { StoreProgress } from "./progress";

/** The round store status dot: waiting, running, done, failed or skipped (hatched). */
export function StatusIcon({ phase }: { phase: StoreProgress["phase"] | "ok" | "partial" }) {
  if (phase === "done" || phase === "ok")
    return (
      <span className={cx(styles.si, styles.siDone)}>
        <Check aria-hidden="true" />
      </span>
    );
  if (phase === "failed")
    return (
      <span className={cx(styles.si, styles.siFail)}>
        <X aria-hidden="true" />
      </span>
    );
  if (phase === "skipped" || phase === "partial") return <span className={cx(styles.si, styles.siSkip)} aria-hidden="true" />;
  if (phase === "waiting") return <span className={styles.si} aria-hidden="true" />;
  return <span className={cx(styles.si, styles.siRun)} aria-hidden="true" />;
}
