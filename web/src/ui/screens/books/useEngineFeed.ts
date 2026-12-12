import { useCallback, useEffect, useState } from "react";
import type { EngineEvent, JobSnapshot } from "../../../engine/api";
import { isJobActive, useEngineEvents } from "../../engine/events";
import { useEngine } from "../../engine/provider";

/**
 * Calls an engine method so that a synchronous throw (or a missing method on a stub engine) becomes a rejected
 * promise, which the screens show as their error state instead of crashing.
 */
export function ask<T>(fn: () => Promise<T>): Promise<T> {
  return Promise.resolve().then(fn);
}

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

/** Re-renders every `ms` (for "Last synced 2h ago"). */
export function useNow(ms = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
