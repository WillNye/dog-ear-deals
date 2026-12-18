import { useCallback, useEffect, useState } from "react";
import type { EngineEvent, JobSnapshot } from "../../../engine/api";
import { ask, isJobActive, useEngineEvents } from "../../engine/events";
import { useEngine } from "../../engine/provider";

/** The running sync or check (for the per-source "Syncing…" lines), or null. */
export function useRunningJob(): JobSnapshot | null {
  const engine = useEngine();
  const [job, setJob] = useState<JobSnapshot | null>(null);

  useEffect(() => {
    let live = true;
    ask(() => engine.getJob()).then(
      (j) => {
        if (live) setJob((cur) => cur ?? (isJobActive(j) ? j : null));
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [engine]);

  const onEvent = useCallback((e: EngineEvent) => {
    if (e.type === "job") setJob(isJobActive(e.job) ? e.job : null);
  }, []);
  useEngineEvents(onEvent);

  return job;
}
