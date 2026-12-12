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
  | { status: "ready"; data: BookData; /** A range or format switch is in flight. */ refreshing: boolean };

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
  const [result, setResult] = useState<{ key: string; view: string; identity: string; data: BookData | null; error?: unknown } | null>(null);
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
        if (live) setResult({ key: requestKey, view, identity, data: detail ? { detail, settings, connections } : null });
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
  if (!key) state = { status: "notFound" };
  else if (!result || result.identity !== identity) state = { status: "loading" };
  else {
    const current = result.key === requestKey;
    if (result.error !== undefined && current) state = { status: "error", error: result.error };
    else if (!result.data && current) state = { status: "notFound" };
    else if (!result.data) state = { status: "loading" };
    // Background reloads (data events during a check) keep the screen as it is; only a range or format switch dims it.
    else state = { status: "ready", data: result.data, refreshing: result.view !== view };
  }
  return { state, retry };
}
