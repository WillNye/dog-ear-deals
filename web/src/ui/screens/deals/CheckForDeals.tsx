import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button, cx } from "../../components";
import { retailersDone, useStartCheck } from "../../engine/checks";
import { isJobActive } from "../../engine/events";
import { useRunJob, useRunStatus } from "../../shell/RunStatusContext";
import styles from "./DealsScreen.module.css";

/**
 * "Check for deals": the desktop header button or the phone's floating button. While a check runs it shows the
 * progress (the same count as the header pill) and opens the run panel (when the shell provides one).
 */
export function CheckForDeals({ variant }: { variant: "button" | "fab" }) {
  const job = useRunJob();
  const startCheck = useStartCheck();
  const { openPanel } = useRunStatus();
  const [starting, setStarting] = useState(false);
  const checkJob = job && job.kind === "check" && isJobActive(job) ? job : null;
  const checking = checkJob !== null;
  const progress = checkJob ? retailersDone(checkJob) : null;

  const onClick = () => {
    if (starting) return;
    if (checking) {
      openPanel?.();
      return;
    }
    setStarting(true);
    void startCheck([]).finally(() => setStarting(false));
  };

  const label = progress ? `Checking… ${progress.done} of ${progress.total}` : "Check for deals";
  const button = (
    <Button
      variant="primary"
      size="lg"
      className={cx(variant === "fab" ? styles.fab : styles.checkBtn, checking && styles.checking)}
      icon={<RefreshCw aria-hidden="true" className={cx(checking && styles.spin)} />}
      onClick={onClick}
      // Not `disabled`: a faded floating button would let the cards show through it. It just does nothing.
      aria-disabled={starting || (checking && !openPanel) || undefined}
      aria-label={progress ? `Checking for deals, ${progress.done} of ${progress.total} stores done` : undefined}
    >
      <span className="tnum">{label}</span>
    </Button>
  );
  return variant === "fab" ? <div className={styles.fabWrap}>{button}</div> : button;
}
