/**
 * Starting the engine: engine.init() runs once per engine, before any screen asks it for data. init opens the
 * database and resumes what a reload interrupted (a running check, a Kobo pairing code waiting for Kobo).
 */
import { useCallback, useSyncExternalStore } from "react";
import type { EngineApi } from "../../engine/api";
import { getTurnstileToken } from "./challenge";
import { useEngine } from "./provider";

export type EngineStartState =
  | { status: "starting" }
  | { status: "ready" }
  | { status: "failed"; message: string };

interface Start {
  state: EngineStartState;
  listeners: Set<() => void>;
}

const starts = new WeakMap<EngineApi, Start>();

/** How long starting may take before the Reload card shows. A start that finishes later still recovers. */
export const START_TIMEOUT_MS = 20_000;

const STARTING: EngineStartState = { status: "starting" };

/**
 * Starts `engine` (once; later calls get the same start). If init hasn't answered after START_TIMEOUT_MS the start
 * counts as failed (the Reload card); if it then succeeds after all, the start becomes ready and the app opens.
 */
export function startEngine(engine: EngineApi): Start {
  const existing = starts.get(engine);
  if (existing) return existing;
  const start: Start = { state: STARTING, listeners: new Set() };
  starts.set(engine, start);
  const set = (state: EngineStartState) => {
    start.state = state;
    start.listeners.forEach((l) => l());
  };
  const timer = setTimeout(() => {
    if (start.state.status === "starting") set({ status: "failed", message: "timeout" });
  }, START_TIMEOUT_MS);
  Promise.resolve()
    .then(() => engine.init({ getTurnstileToken }))
    .then(
      (status) => set(status.error ? { status: "failed", message: status.error } : { status: "ready" }),
      (err: unknown) => set({ status: "failed", message: err instanceof Error ? err.message : String(err) }),
    )
    .finally(() => clearTimeout(timer));
  return start;
}

/**
 * Starts the provided engine (after the first commit) and reports how that went. An engine that has already started
 * reports "ready" on the very first render, so moving between frames never flashes the splash.
 */
export function useEngineStart(): EngineStartState {
  const engine = useEngine();
  const subscribe = useCallback(
    (onChange: () => void) => {
      const start = startEngine(engine);
      start.listeners.add(onChange);
      return () => {
        start.listeners.delete(onChange);
      };
    },
    [engine],
  );
  return useSyncExternalStore(subscribe, () => starts.get(engine)?.state ?? STARTING);
}
