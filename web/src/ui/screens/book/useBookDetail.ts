import { useEffect, useRef, useState } from "react";
import type { BookDetail, BookKey, ConcreteFormat, ConnectionView, DataTopic, HistoryRange, Settings } from "../../../engine/api";
import { useEngineRefresh } from "../../engine/events";
import { useEngine } from "../../engine/provider";

export interface BookData {
  detail: BookDetail;
  settings: Settings;
  connections: ConnectionView[];
}

export type BookState =
  | { status: "loading" }
  | { status: "notFound" }
  | { status: "error"; error: unknown }
  | {
      status: "ready";
      data: BookData;
      /** A range or format switch is in flight. */
      refreshing: boolean;
      /** A background reload failed: `data` is the last good result. */
      stale: boolean;
    };

/** Topics that can change anything on this screen. Criteria changes emit only "settings". */
const TOPICS: readonly DataTopic[] = ["prices", "prefs", "settings", "tbr", "wishlist", "library", "connections", "exports", "fx"];

/**
 * Loads book details plus the settings and connections the price reasons need, and reloads on relevant data
 * events. While a new request runs (a range or format switch), the last good result stays on screen.
 */
export function useBookDetail(key: BookKey | null, format: ConcreteFormat | undefined, range: HistoryRange): { state: BookState; retry: () => void } {
  const engine = useEngine();
  // Data events (throttled by the shared hook) plus Try again.
  const refresh = useEngineRefresh(TOPICS);
  const [retries, setRetries] = useState(0);
  const revision = `${refresh}.${retries}`;
  const identity = key ? JSON.stringify([key.title, key.authors]) : "";
  const view = `${identity}|${format ?? ""}|${range}`;
  const requestKey = `${view}|${revision}`;
  // The last request's outcome, and the last good result (kept on screen when a background reload fails).
  const [result, setResult] = useState<{ key: string; view: string; identity: string; data: BookData | null; error?: unknown } | null>(null);
  const [good, setGood] = useState<{ view: string; identity: string; data: BookData } | null>(null);
  const keyRef = useRef(key);

  useEffect(() => {
    keyRef.current = key;
  });

  useEffect(() => {
    const k = keyRef.current;
    if (!k) return;
    let live = true;
    // Through a resolved promise, so an engine that throws synchronously still lands in the error state.
    Promise.resolve()
      .then(() => Promise.all([engine.book(k, { format, range }), engine.getSettings(), engine.listConnections()]))
      .then(
        ([detail, settings, connections]) => {
          if (!live) return;
          const data = detail ? { detail, settings, connections } : null;
          setResult({ key: requestKey, view, identity, data });
          if (data) setGood({ view, identity, data });
        },
        (error: unknown) => {
          if (live) setResult({ key: requestKey, view, identity, data: null, error: error ?? new Error("failed") });
        },
      );
    return () => {
      live = false;
    };
  }, [engine, requestKey, view, identity, format, range]);

  const retry = () => setRetries((r) => r + 1);

  let state: BookState;
  const kept = good && good.identity === identity ? good : null;
  if (!key) state = { status: "notFound" };
  else if (!result || result.identity !== identity) state = kept ? { status: "ready", data: kept.data, refreshing: true, stale: false } : { status: "loading" };
  else {
    const current = result.key === requestKey;
    if (current && result.error !== undefined) {
      // A failed reload of what's on screen keeps it, with a warning; a failed switch (or first load) is an error.
      state = kept && kept.view === view ? { status: "ready", data: kept.data, refreshing: false, stale: true } : { status: "error", error: result.error };
    } else if (current && !result.data) state = { status: "notFound" };
    else if (!kept) state = { status: "loading" };
    // Background reloads (data events during a check) keep the screen as it is; only a range or format switch dims it.
    else state = { status: "ready", data: kept.data, refreshing: kept.view !== view, stale: false };
  }
  return { state, retry };
}
