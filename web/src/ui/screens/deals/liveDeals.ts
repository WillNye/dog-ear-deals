/**
 * Live state for the Deals screen that the shared refresh counter doesn't carry, one per engine: the current job
 * (for "Checking… 2 of 6" and run warnings), the deals that arrived during the latest check ("Just now", for ten
 * minutes) and the run warnings the reader dismissed.
 *
 * It subscribes once and stays subscribed for the engine's lifetime, so deals that arrive while Deals isn't on screen
 * are still marked when the reader comes back. Data refetches go through `useEngineRefresh` (ui/engine/events.ts).
 */
import { useSyncExternalStore } from "react";
import type { DataTopic, EngineApi, EngineEvent, JobSnapshot } from "../../../engine/api";
import { isJobActive } from "../../engine/events";
import { dealId } from "./format";

/**
 * Data topics that can change what Deals shows. There is no "deals" topic: deals are derived from prices (and fx)
 * filtered by the TBR, criteria (settings, which is all a criteria change emits), mutes (prefs), runs and owned books.
 */
export const DEAL_TOPICS: readonly DataTopic[] = ["prices", "settings", "tbr", "prefs", "runs", "fx", "library"];

/**
 * A check writes prices about once a second. Refetching the list at most every 2 s keeps new deals coming in while
 * leaving the engine room; an isolated change (criteria, a mute) still refetches at once.
 */
export const DEALS_REFRESH_MS = 2000;

/** How long a deal that arrived during a check reads "Just now" (it reads "New" afterwards). */
export const JUST_NOW_MS = 10 * 60_000;

export interface LiveDeals {
  /** Deal ids (book + format) that arrived during the latest check, with when they arrived. */
  justNow(): ReadonlyMap<string, number>;
  /** Check ids whose warning the reader dismissed (kept for the session, so it doesn't come back on every visit). */
  dismissed(): ReadonlySet<string>;
  dismiss(jobId: string): void;
  /** The running job, or the last one finished in this session. Updates up to 4 times a second during a check. */
  job(): JobSnapshot | null;
  subscribe(listener: () => void): () => void;
}

const registry = new WeakMap<EngineApi, LiveDeals>();

function create(engine: EngineApi): LiveDeals {
  let justNow: ReadonlyMap<string, number> = new Map();
  let dismissed: ReadonlySet<string> = new Set();
  let job: JobSnapshot | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of [...listeners]) l();
  };

  const onEvent = (e: EngineEvent) => {
    if (e.type === "deal") {
      justNow = new Map(justNow).set(dealId(e.deal), Date.now());
      notify();
    } else if (e.type === "job") {
      // A new check starts a new "Just now" (a deal event can come before the job's first snapshot: keep those).
      if (e.job.kind === "check" && e.job.id !== job?.id && isJobActive(e.job)) {
        justNow = new Map([...justNow].filter(([, at]) => at >= e.job.startedAt));
      }
      job = e.job;
      notify();
    }
  };

  // Wrapped so a partial test engine (no subscribe or getJob) can't break the screen.
  void Promise.resolve()
    .then(() => engine.subscribe(onEvent))
    .catch(() => {});
  void Promise.resolve()
    .then(() => engine.getJob())
    .then(
      (j) => {
        if (j && !job) {
          job = j;
          notify();
        }
      },
      () => {},
    );

  return {
    justNow: () => justNow,
    dismissed: () => dismissed,
    dismiss(jobId) {
      dismissed = new Set(dismissed).add(jobId);
      notify();
    },
    job: () => job,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function liveDealsFor(engine: EngineApi): LiveDeals {
  let live = registry.get(engine);
  if (!live) {
    live = create(engine);
    registry.set(engine, live);
  }
  return live;
}

/** Deals that arrived during the latest check, with their arrival times. */
export function useJustNow(engine: EngineApi): ReadonlyMap<string, number> {
  const live = liveDealsFor(engine);
  return useSyncExternalStore(live.subscribe, live.justNow, live.justNow);
}

/** True while a deal that arrived during a check is still recent enough to read "Just now". */
export function isJustNow(arrivals: ReadonlyMap<string, number>, id: string, now: number): boolean {
  const at = arrivals.get(id);
  return at !== undefined && now - at < JUST_NOW_MS;
}

/** Dismissed run warnings, and a way to dismiss one. */
export function useDismissedWarnings(engine: EngineApi): [ReadonlySet<string>, (jobId: string) => void] {
  const live = liveDealsFor(engine);
  return [useSyncExternalStore(live.subscribe, live.dismissed, live.dismissed), live.dismiss];
}

/** The current job; re-renders on every snapshot, so use it in small components. */
export function useLiveJob(engine: EngineApi): JobSnapshot | null {
  const live = liveDealsFor(engine);
  return useSyncExternalStore(live.subscribe, live.job, live.job);
}
