import { RefreshCw, X } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Button, ErrorCard } from "../../components";
import { runWarning, useStartCheck } from "../../engine/checks";
import { useEngine } from "../../engine/provider";
import { useRunJob, useRunStatus } from "../../shell/RunStatusContext";
import styles from "./DealsScreen.module.css";
import { useDismissedWarnings } from "./liveDeals";

/** After a check that left stores out: "Kobo didn’t answer this time." with Retry Kobo and Details. Dismissible per check. */
export function RunWarnings() {
  const engine = useEngine();
  const job = useRunJob();
  const navigate = useNavigate();
  const { openPanel } = useRunStatus();
  const [dismissed, dismiss] = useDismissedWarnings(engine);
  const startCheck = useStartCheck();
  const warning = job && !dismissed.has(job.id) ? runWarning(job) : null;
  if (!job || !warning) return null;
  return (
    <div className={styles.warning}>
      <ErrorCard
        title={warning.title}
        actions={
          <>
            {warning.retry && (
              <Button variant="primary" size="sm" icon={<RefreshCw aria-hidden="true" />} onClick={() => void startCheck(warning.retry ?? [])}>
                {warning.retryLabel}
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => (openPanel ? openPanel() : navigate("/runs"))}>
              Details
            </Button>
          </>
        }
      >
        {warning.body}
      </ErrorCard>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        aria-label="Dismiss this warning"
        icon={<X aria-hidden="true" />}
        className={styles.dismiss}
        onClick={() => dismiss(job.id)}
      />
    </div>
  );
}
