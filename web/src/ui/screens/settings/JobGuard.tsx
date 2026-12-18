import { CircleStop } from "lucide-react";
import { useEffect, useState } from "react";
import type { JobSnapshot } from "../../../engine/api";
import { Button, cx } from "../../components";
import { isJobActive, useEngineEvents } from "../../engine/events";
import { useEngine } from "../../engine/provider";
import s from "./Settings.module.css";

export interface ActiveJob {
  /** The running check or sync, or null when nothing runs. */
  job: JobSnapshot | null;
  /** "A check is running. Stop it first." while a job runs, otherwise null. */
  reason: string | null;
  stopping: boolean;
  stop: () => void;
}

/**
 * Whether a check or sync is running. Deleting everything, restoring a backup and saving a region change all replace
 * data that a running job is writing, so they wait until it stops.
 */
export function useActiveJob(): ActiveJob {
  const engine = useEngine();
  const [job, setJob] = useState<JobSnapshot | null>(null);
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => engine.getJob())
      .then(
        (j) => {
          if (live) setJob(isJobActive(j) ? j : null);
        },
        () => {},
      );
    return () => {
      live = false;
    };
  }, [engine]);
  useEngineEvents((e) => {
    if (e.type !== "job") return;
    const active = isJobActive(e.job);
    setJob(active ? e.job : null);
    if (!active) setStopping(false);
  });
  const stop = () => {
    if (stopping) return;
    setStopping(true);
    Promise.resolve()
      .then(() => engine.cancelJob())
      .catch(() => setStopping(false));
  };
  const reason = job ? (job.kind === "sync" ? "A sync is running. Stop it first." : "A check is running. Stop it first.") : null;
  return { job, reason, stopping: stopping || job?.status === "cancelling", stop };
}

/**
 * The reason an action is unavailable while a job runs, with Stop. `blocks` names what waits ("import a backup or
 * delete data") when one notice stands for several actions on a page.
 */
export function JobNotice({ active, blocks, className }: { active: ActiveJob; blocks?: string; className?: string }) {
  if (!active.reason) return null;
  const what = active.job?.kind === "sync" ? "A sync" : "A check";
  return (
    <div className={cx(s.jobNotice, className)} role="status">
      <span>{blocks ? `${what} is running. Stop it to ${blocks}.` : active.reason}</span>
      <Button size="sm" variant="secondary" icon={<CircleStop aria-hidden="true" />} onClick={active.stop} disabled={active.stopping}>
        {active.stopping ? "Stopping…" : active.job?.kind === "sync" ? "Stop sync" : "Stop check"}
      </Button>
    </div>
  );
}
