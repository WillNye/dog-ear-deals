import { useCallback, useEffect, useRef, useState } from "react";

export interface AsyncState<T> {
  /** The newest result. Kept while a newer key loads, so the screen doesn't flicker on live updates. */
  data: T | undefined;
  error: unknown;
  /** True until the first result (or error) for the current key. */
  loading: boolean;
  retry: () => void;
}

/**
 * Runs `load` whenever `key` changes (or retry is called) and keeps the latest answer. Stale answers from an older
 * key are ignored.
 */
export function useAsync<T>(load: () => Promise<T>, key: string): AsyncState<T> {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; data?: T; error?: unknown; settled: boolean }>({ key: "", settled: false });
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });

  const requestKey = `${key}|${attempt}`;
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => loadRef.current())
      .then(
        (data) => {
          if (live) setState({ key: requestKey, data, settled: true });
        },
        (error: unknown) => {
          if (live) setState((s) => ({ key: requestKey, data: s.data, error: error ?? new Error("failed"), settled: true }));
        },
      );
    return () => {
      live = false;
    };
  }, [requestKey]);

  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  const current = state.key === requestKey;
  return {
    data: state.data,
    error: current ? state.error : undefined,
    loading: !current && state.data === undefined,
    retry,
  };
}
