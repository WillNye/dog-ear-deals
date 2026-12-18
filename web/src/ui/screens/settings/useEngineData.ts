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
  // Each answer remembers the key it was loaded for: a new key never shows the previous key's data or error.
  const [state, setState] = useState<{ data: T | undefined; error: unknown; key: string }>({ data: undefined, error: null, key });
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
          if (alive) setState({ data, error: null, key });
        },
        (error: unknown) => {
          if (!alive) return;
          // A failed refetch keeps the data already shown; a failed first load (for this key) reports the error.
          setState((s) => (s.key === key && s.data !== undefined ? s : { data: undefined, error: error ?? new Error("failed"), key }));
        },
      );
    return () => {
      alive = false;
    };
  }, [engine, tick, revision, key]);
  const reload = useCallback(() => {
    setState((s) => ({ ...s, error: null }));
    setTick((v) => v + 1);
  }, []);
  const data = state.key === key ? state.data : undefined;
  const error = state.key === key ? state.error : null;
  return { data, error, loading: data === undefined && !error, reload };
}
