/**
 * Engine event hooks shared by every screen: subscribe for the component's lifetime, and a throttled revision
 * counter to refetch on data events (pass it to BookCollection's `revision`, or to an effect's dependencies).
 */
import { useEffect, useRef, useState } from "react";
import type { DataTopic, EngineEvent, JobSnapshot } from "../../engine/api";
import { useEngine } from "./provider";

/**
 * Calls an engine method so that a synchronous throw (or a missing method on a stub engine) becomes a rejected
 * promise, which screens show as their error state instead of crashing.
 */
export function ask<T>(fn: () => Promise<T>): Promise<T> {
  return Promise.resolve().then(fn);
}

const ACTIVE: readonly JobSnapshot["status"][] = ["running", "cancelling", "resuming"];

/** True while a sync or check is running (or being cancelled or resumed). */
export function isJobActive(job: JobSnapshot | null | undefined): boolean {
  return !!job && ACTIVE.includes(job.status);
}

/** Calls `listener` for every engine event while mounted. The listener may change between renders. */
export function useEngineEvents(listener: (e: EngineEvent) => void): void {
  const engine = useEngine();
  const ref = useRef(listener);
  useEffect(() => {
    ref.current = listener;
  });
  useEffect(() => {
    let live = true;
    let id: number | null = null;
    ask(() => engine.subscribe((e) => ref.current(e))).then(
      (n) => {
        if (live) id = n;
        else void ask(() => engine.unsubscribe(n)).catch(() => {});
      },
      () => {
        // No events from this engine: screens still load once and on their own retries.
      },
    );
    return () => {
      live = false;
      if (id !== null) void ask(() => engine.unsubscribe(id!)).catch(() => {});
    };
  }, [engine]);
}

export interface EngineRefreshOptions {
  /**
   * At most one bump per window: the first event bumps at once, later ones in the window fold into one bump at its
   * end (so the last change is never lost). Default 1000ms. 0 bumps on every event.
   */
  throttleMs?: number;
  /** Also bump once when a sync or check finishes (its libraries, wishlists and deals are in). Default false. */
  jobEnd?: boolean;
}

export const DEFAULT_REFRESH_THROTTLE_MS = 1000;

/**
 * A revision number that goes up when the engine reports a data change on one of `topics` (and, with `jobEnd`, when
 * a job finishes). Throttled, so a busy sync can't flood a screen with refetches.
 *
 * Remember the contract's rule: changing criteria emits only `settings`, so screens showing deals or the wishlist
 * include "settings" in their topics. `prices` fires about once a second during a check; prefer `jobEnd` over it.
 */
export function useEngineRefresh(topics: readonly DataTopic[], options: EngineRefreshOptions = {}): number {
  const { throttleMs = DEFAULT_REFRESH_THROTTLE_MS, jobEnd = false } = options;
  const [revision, setRevision] = useState(0);
  const config = useRef({ topics, throttleMs, jobEnd });
  useEffect(() => {
    config.current = { topics, throttleMs, jobEnd };
  });

  const last = useRef(-Infinity);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const endedJob = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );

  const request = () => {
    const wait = config.current.throttleMs;
    if (timer.current !== null) return; // a trailing bump is already queued
    const now = Date.now();
    const due = last.current + wait - now;
    if (due <= 0) {
      last.current = now;
      setRevision((r) => r + 1);
      return;
    }
    timer.current = setTimeout(() => {
      timer.current = null;
      last.current = Date.now();
      setRevision((r) => r + 1);
    }, due);
  };

  useEngineEvents((e) => {
    if (e.type === "data") {
      if (e.topics.some((t) => config.current.topics.includes(t))) request();
    } else if (e.type === "job" && config.current.jobEnd && !isJobActive(e.job)) {
      if (endedJob.current === e.job.id) return;
      endedJob.current = e.job.id;
      request();
    }
  });

  return revision;
}
