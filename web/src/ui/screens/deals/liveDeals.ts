/**
 * Live state for the Deals screen that the shared refresh counter doesn't carry, one per engine: the current job
 * (for "Checking… 2 of 6" and run warnings) and the deals that arrived during this session's checks ("Just now").
 *
 * It subscribes once and stays subscribed for the engine's lifetime, so deals that arrive while Deals isn't on screen
 * are still marked when the reader comes back. Data refetches go through `useEngineRefresh` (ui/engine/events.ts).
 */
import { useSyncExternalStore } from "react";
import type { DataTopic, EngineApi, EngineEvent, JobSnapshot } from "../../../engine/api";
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

export interface LiveDeals {
  /** Deal ids (book + format) that arrived during this session's checks. */
  justNow(): ReadonlySet<string>;
  /** The running job, or the last one finished in this session. Updates up to 4 times a second during a check. */
  job(): JobSnapshot | null;
  subscribe(listener: () => void): () => void;
}

const registry = new WeakMap<EngineApi, LiveDeals>();

function create(engine: EngineApi): LiveDeals {
  let justNow: ReadonlySet<string> = new Set();
  let job: JobSnapshot | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of [...listeners]) l();
  };

  const onEvent = (e: EngineEvent) => {
    if (e.type === "deal") {
      justNow = new Set(justNow).add(dealId(e.deal));
      notify();
    } else if (e.type === "job") {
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

/** Deals that arrived during this session's checks. */
export function useJustNow(engine: EngineApi): ReadonlySet<string> {
  const live = liveDealsFor(engine);
  return useSyncExternalStore(live.subscribe, live.justNow, live.justNow);
}

/** The current job; re-renders on every snapshot, so use it in small components. */
export function useLiveJob(engine: EngineApi): JobSnapshot | null {
  const live = liveDealsFor(engine);
  return useSyncExternalStore(live.subscribe, live.job, live.job);
}
