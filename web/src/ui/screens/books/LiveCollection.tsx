import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import {
  BookCollection,
  clearCollectionCache,
  useIsDesktop,
  type CollectionSlots,
  type CollectionView,
  type PageRequest,
  type PageResult,
  type RenderMode,
} from "../../components";
import styles from "./books.module.css";

const MAX_WINDOW = 500; // the engine's Window limit

interface Loaded {
  offset: number;
  keys: string[];
}

export interface LiveCollectionProps<T> extends CollectionSlots {
  label: string;
  /** One page of the current query (filters come from the URL). */
  query: (req: PageRequest) => Promise<PageResult<T>>;
  getKey: (item: T) => string;
  renderItem: (item: T, mode: RenderMode) => ReactNode;
  /** The screen's URL filters (data identity). A change starts the list again. */
  filterKey: string;
  /** Bump to refresh in place (engine data events, a finished sync). */
  rev: number;
  /** "Your wishlist changed." — shown on the Refresh pill when the list can't be swapped under the reader. */
  changedText: string;
  onTotal?: (total: number) => void;
  estimateSize?: number;
  gridMinWidth?: number;
  defaultView?: CollectionView;
  mode?: "auto" | "paged" | "infinite";
}

/** True while book details is open as a sheet over this list. */
function sheetOpen(): boolean {
  return typeof window !== "undefined" && window.location.hash.startsWith("#/book/");
}

/**
 * The shared BookCollection, kept fresh without losing the reader's place.
 *
 * BookCollection reloads only when its query key changes, and a new key would reset the desktop page and restart the
 * phone list (losing the scroll position kept for "back from a book"). So a refresh re-reads the rows already loaded
 * and swaps them in place. If the set or order of rows changed, the list is rebuilt when that is invisible (desktop
 * with no sheet open, or the phone near the top); otherwise a "Refresh" pill lets the reader choose the moment.
 */
export function LiveCollection<T>({
  label,
  query,
  getKey,
  renderItem,
  filterKey,
  rev,
  changedText,
  onTotal,
  estimateSize,
  gridMinWidth,
  defaultView,
  mode = "auto",
  ...slots
}: LiveCollectionProps<T>) {
  const isDesktop = useIsDesktop();
  const paged = mode === "paged" || (mode === "auto" && isDesktop);
  const { pathname } = useLocation();
  const [epoch, setEpoch] = useState(0);
  const [fresh, setFresh] = useState<ReadonlyMap<string, T>>(() => new Map());
  const [stale, setStale] = useState(false);

  // What is on screen: the windows fetched for this query (phone: appended pages; desktop: the current page).
  const identity = `${filterKey}|${epoch}|${paged}`;
  const loaded = useRef<{ identity: string; windows: Loaded[]; total: number | null }>({
    identity,
    windows: [],
    total: null,
  });
  const queryRef = useRef(query);
  const getKeyRef = useRef(getKey);
  const onTotalRef = useRef(onTotal);
  useLayoutEffect(() => {
    queryRef.current = query;
    getKeyRef.current = getKey;
    onTotalRef.current = onTotal;
  });

  const fetchPage = useCallback(
    async (req: PageRequest): Promise<PageResult<T>> => {
      // `query` itself, not the ref: a remounted list fetches in its first effect, before ours would update a ref.
      const res = await query(req);
      const l = loaded.current;
      if (l.identity !== identity) {
        loaded.current = { identity, windows: [], total: null };
      }
      const w: Loaded = { offset: req.offset, keys: res.items.map((i) => getKeyRef.current(i)) };
      const cur = loaded.current;
      cur.windows = paged || req.offset === 0 ? [w] : [...cur.windows, w];
      cur.total = res.total;
      // Rows that just arrived are already current.
      setFresh((prev) => {
        if (!w.keys.some((k) => prev.has(k))) return prev;
        const next = new Map(prev);
        for (const k of w.keys) next.delete(k);
        return next;
      });
      return res;
    },
    [identity, paged, query],
  );

  const rebuild = useCallback(() => {
    clearCollectionCache(`${pathname}?${filterKey}`);
    setFresh(new Map());
    setStale(false);
    setEpoch((e) => e + 1);
  }, [pathname, filterKey]);

  // Filter changes start a fresh list: no pill left over from the old one.
  const [seenFilter, setSeenFilter] = useState(filterKey);
  if (seenFilter !== filterKey) {
    setSeenFilter(filterKey);
    setStale(false);
    setFresh(new Map());
  }

  const seenRev = useRef(rev);
  const seq = useRef(0);
  useEffect(() => {
    if (seenRev.current === rev) return;
    seenRev.current = rev;
    const run = ++seq.current;
    const canRebuild = () => !sheetOpen() && (paged || window.scrollY < 240);
    const l = loaded.current;
    const ws = l.identity === identity ? l.windows : [];
    const before = ws.flatMap((w) => w.keys);
    const total = l.total;

    (async () => {
      if (ws.length === 0) {
        // Nothing fetched by this instance (e.g. restored from the back/forward snapshot): rebuild or offer to.
        await Promise.resolve();
        if (run !== seq.current) return;
        if (canRebuild()) rebuild();
        else setStale(true);
        return;
      }
      const start = ws[0].offset;
      const last = ws[ws.length - 1];
      const end = Math.max(last.offset + last.keys.length, start + 1);
      const items: T[] = [];
      let newTotal = 0;
      for (let offset = start; offset < end; offset += MAX_WINDOW) {
        const res = await queryRef.current({ offset, limit: Math.min(MAX_WINDOW, end - offset) });
        items.push(...res.items);
        newTotal = res.total;
        if (res.items.length < Math.min(MAX_WINDOW, end - offset)) break;
      }
      if (run !== seq.current) return;
      const after = items.map((i) => getKeyRef.current(i));
      const same = newTotal === total && after.length === before.length && after.every((k, i) => k === before[i]);
      setFresh(new Map(items.map((i) => [getKeyRef.current(i), i])));
      onTotalRef.current?.(newTotal);
      if (same) return;
      if (canRebuild()) rebuild();
      else setStale(true);
    })().catch(() => {
      // A failed refresh leaves the rows as they were; the next event or visit tries again.
    });
  }, [rev, identity, paged, rebuild]);

  const render = useCallback(
    (item: T, m: RenderMode) => renderItem(fresh.get(getKey(item)) ?? item, m),
    [fresh, renderItem, getKey],
  );

  return (
    <>
      <BookCollection<T>
        key={epoch}
        label={label}
        mode={mode}
        fetchPage={fetchPage}
        getKey={getKey}
        renderItem={render}
        onTotal={onTotal}
        estimateSize={estimateSize}
        gridMinWidth={gridMinWidth}
        defaultView={defaultView}
        {...slots}
      />
      {stale && (
        <div className={styles.stalePill}>
          <button
            type="button"
            onClick={() => {
              rebuild();
              window.scrollTo({ top: 0 });
            }}
          >
            <RefreshCw aria-hidden="true" />
            <span>{changedText}</span>
            <b>Refresh</b>
          </button>
        </div>
      )}
    </>
  );
}
