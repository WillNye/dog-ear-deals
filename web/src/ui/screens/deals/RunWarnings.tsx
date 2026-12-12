import { X } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { RETAILER_LABEL } from "../../../core";
import type { JobSnapshot } from "../../../engine/api";
import { Button, ErrorCard } from "../../components";
import { useEngine } from "../../engine/provider";
import { useRunStatus } from "../../shell/RunStatusContext";
import styles from "./DealsScreen.module.css";
import { isJobActive } from "../../engine/events";
import { useLiveJob } from "./liveDeals";

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The banner copy for a finished check that left stores out, or null when there's nothing to say. */
export function runWarning(job: JobSnapshot): { title: string; body: string } | null {
  if (job.kind !== "check" || isJobActive(job) || job.status === "cancelled") return null;
  if (job.status === "failed") {
    return { title: "This check didn't finish.", body: "Deals below are from your last complete check." };
  }
  const failed = job.retailers.filter((r) => r.phase === "failed");
  if (!failed.length) return null;
  const names = joinNames(failed.map((r) => RETAILER_LABEL[r.retailer]));
  const counted = job.retailers.filter((r) => r.phase !== "skipped");
  const checked = counted.filter((r) => r.phase === "done").length;
  return {
    title: `${names} didn't answer this time.`,
    body: `${checked} of ${counted.length} retailers checked — deals below are still current. We'll retry ${names} on the next run.`,
  };
}

/** After a check that left stores out: "Kobo didn't answer this time." with Details. Dismissible per check. */
export function RunWarnings() {
  const engine = useEngine();
  const job = useLiveJob(engine);
  const navigate = useNavigate();
  const { openPanel } = useRunStatus();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const warning = job && dismissed !== job.id ? runWarning(job) : null;
  if (!job || !warning) return null;
  return (
    <div className={styles.warning}>
      <ErrorCard
        title={warning.title}
        actions={
          <Button variant="secondary" size="sm" onClick={() => (openPanel ? openPanel() : navigate("/runs"))}>
            Details
          </Button>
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
        onClick={() => setDismissed(job.id)}
      />
    </div>
  );
}
