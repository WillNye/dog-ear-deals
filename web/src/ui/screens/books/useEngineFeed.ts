import { useCallback, useEffect, useRef, useState } from "react";
import type { DataTopic, EngineEvent, JobSnapshot } from "../../../engine/api";
import { useEngine } from "../../engine/provider";

/**
 * Calls an engine method so that a synchronous throw (or a missing method on a stub engine) becomes a rejected
 * promise, which the screens show as their error state instead of crashing.
 */
export function ask<T>(fn: () => Promise<T>): Promise<T> {
  return Promise.resolve().then(fn);
}

const ACTIVE: readonly JobSnapshot["status"][] = ["running", "cancelling", "resuming"];

export function isActive(job: JobSnapshot | null): boolean {
  return !!job && ACTIVE.includes(job.status);
}

/** Subscribes to engine events for the component's lifetime. The listener may change between renders. */
export function useEngineEvents(listener: (e: EngineEvent) => void): void {
  const engine = useEngine();
  const ref = useRef(listener);
  useEffect(() => {
    ref.current = listener;
  });
  useEffect(() => {
    let id: number | null = null;
    let live = true;
    ask(() => engine.subscribe((e) => ref.current(e))).then(
      (n) => {
        if (live) id = n;
        else void ask(() => engine.unsubscribe(n)).catch(() => {});
      },
      () => {},
    );
    return () => {
      live = false;
      if (id !== null) void ask(() => engine.unsubscribe(id!)).catch(() => {});
    };
  }, [engine]);
}

export interface EngineFeed {
  /** Bumps on a data event for one of the topics, and when a sync or check finishes. */
  rev: number;
  /** The running sync or check, or null. */
  job: JobSnapshot | null;
}

/**
 * Live engine state for the Wishlist and Library screens: a revision counter for refetching, and the running job
 * (for the per-source "Syncing…" lines).
 */
export function useEngineFeed(topics: readonly DataTopic[]): EngineFeed {
  const engine = useEngine();
  const [rev, setRev] = useState(0);
  const [job, setJob] = useState<JobSnapshot | null>(null);
  const topicsRef = useRef(topics);
  useEffect(() => {
    topicsRef.current = topics;
  });

  useEffect(() => {
    let live = true;
    ask(() => engine.getJob()).then(
      (j) => {
        if (live) setJob((cur) => cur ?? (isActive(j) ? j : null));
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [engine]);

  const endedId = useRef<string | null>(null);
  const onEvent = useCallback((e: EngineEvent) => {
    if (e.type === "data") {
      if (e.topics.some((t) => topicsRef.current.includes(t))) setRev((r) => r + 1);
    } else if (e.type === "job") {
      if (isActive(e.job)) {
        setJob(e.job);
      } else {
        setJob(null);
        // A sync or check that just ended: its libraries and wishlists are in. Refetch once more.
        if (endedId.current !== e.job.id) {
          endedId.current = e.job.id;
          setRev((r) => r + 1);
        }
      }
    }
  }, []);
  useEngineEvents(onEvent);

  return { rev, job };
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
