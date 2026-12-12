import { useCallback, useEffect, useRef, useState } from "react";
import type { DataTopic, EngineApi } from "../../../engine/api";
import { useEngineRefresh } from "../../engine/events";
import { useEngine } from "../../engine/provider";

export interface EngineQuery<T> {
  data: T | undefined;
  error: unknown;
  /** True until the first load settles. Later reloads keep the old data on screen. */
  loading: boolean;
  reload: () => void;
}

/**
 * Runs `fetcher` now, again whenever a `data` event names one of `topics` (throttled by the shared
 * useEngineRefresh), and on `reload()`. Stale responses (an older request finishing after a newer one) are dropped.
 * A new `key` is a different query: the old answer isn't shown for it (it reads as loading until its own arrives).
 */
export function useEngineQuery<T>(fetcher: (engine: EngineApi) => Promise<T>, topics: readonly DataTopic[], key = ""): EngineQuery<T> {
  const engine = useEngine();
  const [state, setState] = useState<{ key: string; data: T | undefined; error: unknown; loading: boolean }>({
    key,
    data: undefined,
    error: null,
    loading: true,
  });
  const [tick, setTick] = useState(0);
  const revision = useEngineRefresh(topics);
  const fetchRef = useRef(fetcher);
  useEffect(() => {
    fetchRef.current = fetcher;
  });
  const seq = useRef(0);

  useEffect(() => {
    const mine = ++seq.current;
    Promise.resolve()
      .then(() => fetchRef.current(engine))
      .then((data) => {
        if (mine === seq.current) setState({ key, data, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (mine === seq.current) setState((s) => ({ key, data: s.key === key ? s.data : undefined, error, loading: false }));
      });
  }, [engine, tick, key, revision]);

  const reload = useCallback(() => {
    setState((s) => (s.error ? { ...s, error: null, loading: s.data === undefined } : s));
    setTick((n) => n + 1);
  }, []);
  if (state.key !== key) return { data: undefined, error: null, loading: true, reload };
  return { data: state.data, error: state.error, loading: state.loading, reload };
}

/** The current time, refreshed every `everyMs` while `active`. Keeps Date.now() out of render. */
export function useNow(everyMs: number, active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, everyMs);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [everyMs, active]);
  return now;
}
