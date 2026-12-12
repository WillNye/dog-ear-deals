import { useCallback, useEffect, useRef, useState } from "react";
import type { DataTopic, EngineApi } from "../../../engine/api";
import { useEngineRefresh } from "../../engine/events";
import { useEngine } from "../../engine/provider";

export interface Query<T> {
  /** Last loaded value. Kept while a refetch runs, so screens don't flash back to skeletons. */
  data: T | undefined;
  /** Set when the last load failed and there is nothing to show. */
  error: unknown;
  loading: boolean;
  reload: () => void;
}

/**
 * Loads `load(engine)` on mount and again when the engine reports a change to one of `topics` (throttled, through
 * the shared useEngineRefresh). `key` reloads when it changes (e.g. a draft region to preview).
 */
export function useEngineQuery<T>(load: (e: EngineApi) => Promise<T>, topics: readonly DataTopic[], key = ""): Query<T> {
  const engine = useEngine();
  const [state, setState] = useState<{ data: T | undefined; error: unknown }>({ data: undefined, error: null });
  const [tick, setTick] = useState(0);
  const revision = useEngineRefresh(topics);
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  useEffect(() => {
    let alive = true;
    Promise.resolve()
      .then(() => loadRef.current(engine))
      .then(
        (data) => {
          if (alive) setState({ data, error: null });
        },
        (error: unknown) => {
          if (alive) setState((s) => ({ data: s.data, error: s.data === undefined ? error ?? new Error("failed") : null }));
        },
      );
    return () => {
      alive = false;
    };
  }, [engine, tick, revision, key]);
  const reload = useCallback(() => {
    setState((s) => ({ data: s.data, error: null }));
    setTick((v) => v + 1);
  }, []);
  return { data: state.data, error: state.error, loading: state.data === undefined && !state.error, reload };
}
