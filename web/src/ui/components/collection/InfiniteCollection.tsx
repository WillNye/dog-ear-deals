import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAppNavigationType } from "../navigationType";
import { Button } from "../Button/Button";
import { ErrorCard } from "../ErrorCard/ErrorCard";
import { formatCount } from "../format";
import { Skeleton } from "../Skeleton/Skeleton";
import styles from "./BookCollection.module.css";
import { readSnapshot, writeSnapshot } from "./collectionCache";
import { DefaultEmpty, DefaultError, DefaultLoading } from "./defaults";
import type { CollectionCoreProps } from "./types";

export interface InfiniteCollectionProps<T> extends CollectionCoreProps<T> {
  /** Items per fetch. Default 48. */
  pageSize?: number;
  /** Estimated row height in px including nothing but the card (the 14px gap is added). Default 132. */
  estimateSize?: number;
  /** Where the scroll snapshot is kept; defaults to the queryKey. Include the route so screens don't collide. */
  cacheKey: string;
  /** Bump to re-read the loaded rows in place (see BookCollection). */
  revision?: number;
  /** Mounted for a new query (not a first visit or Back): if the reader was deep in the old list, go back to the top. */
  startAtTop?: boolean;
  /** Called once a startAtTop mount has been handled. */
  onStartedAtTop?: () => void;
}

const SKELETON_ROWS = 3;
const PREFETCH_ROWS = 10;
/** The engine's largest window per query. */
const MAX_WINDOW = 500;

interface Data<T> {
  items: T[];
  total: number | null;
  error?: unknown;
}

/**
 * Phone: an infinite, window-scrolled, virtualized list. Fetches the next page as you near the end, shows skeleton
 * rows while it loads, and restores items and scroll position when you come back (in-memory snapshot).
 * Mount it with key={queryKey} so a filter change starts a fresh list.
 */
export function InfiniteCollection<T>({
  fetchPage,
  renderItem,
  getKey,
  label,
  onTotal,
  empty,
  loading,
  error,
  pageSize = 48,
  estimateSize = 132,
  cacheKey,
  revision = 0,
  startAtTop = false,
  onStartedAtTop,
}: InfiniteCollectionProps<T>) {
  // Restore only on back/forward: a fresh visit (tab bar, link) starts at the top with fresh data.
  const navType = useAppNavigationType();
  const [snapshot] = useState(() => (navType === "POP" ? readSnapshot(cacheKey) : undefined));
  const [data, setData] = useState<Data<T>>(() =>
    snapshot ? { items: snapshot.items as T[], total: snapshot.total } : { items: [], total: null },
  );
  const [busy, setBusy] = useState(false);
  const inflight = useRef(false);
  const dataRef = useRef(data);
  const fetchRef = useRef(fetchPage);
  const onTotalRef = useRef(onTotal);
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);

  // Layout effects run before any passive effect, so every fetch sees this render's props.
  const getKeyRef = useRef(getKey);
  useLayoutEffect(() => {
    dataRef.current = data;
    fetchRef.current = fetchPage;
    onTotalRef.current = onTotal;
    getKeyRef.current = getKey;
  });

  const hasMore = data.total === null || data.items.length < data.total;
  // A refresh replaces the rows: page loads begun before it are dropped, and none start while it runs.
  const generation = useRef(0);
  const refreshing = useRef(false);
  // Bumped when a refresh ends, so a page load it held back runs then.
  const [settled, setSettled] = useState(0);

  const loadMore = useCallback(() => {
    const cur = dataRef.current;
    if (inflight.current || refreshing.current || (cur.total !== null && cur.items.length >= cur.total)) return;
    inflight.current = true;
    setBusy(true);
    const gen = generation.current;
    const offset = cur.items.length;
    // Fetch after this commit's effects have all run, parents' included: a fetchPage that reads filters from a ref
    // its screen updates in an effect then sees the new filters on the very first fetch.
    Promise.resolve()
      .then(() => fetchRef.current({ offset, limit: pageSize }))
      .then(
        (res) => {
          inflight.current = false;
          setBusy(false);
          // Overtaken by a refresh: drop it, and let the load effect ask for this page again from the fresh rows
          // (otherwise skeleton rows at the end could wait for a scroll that never comes).
          if (gen !== generation.current) return setSettled((n) => n + 1);
          // An empty page while the total still promises more (items removed between fetches under offset paging,
          // which can also skip or repeat an item) ends the list instead of leaving skeleton rows forever.
          setData((d) =>
            res.items.length === 0
              ? { items: d.items, total: d.items.length }
              : { items: [...d.items, ...res.items], total: res.total },
          );
          onTotalRef.current?.(res.total);
        },
        (err: unknown) => {
          inflight.current = false;
          setBusy(false);
          if (gen !== generation.current) return setSettled((n) => n + 1);
          setData((d) => ({ ...d, error: err }));
        },
      );
  }, [pageSize]);

  // Clearing the error lets the fetch effect below run again.
  const retry = useCallback(() => setData((d) => ({ ...d, error: undefined })), []);

  const isEmpty = data.items.length === 0;
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el) setScrollMargin(el.getBoundingClientRect().top + window.scrollY);
  }, [isEmpty]);

  // A new query starts at the top when the reader was deep in the old list (its top above the viewport).
  useLayoutEffect(() => {
    if (!startAtTop) return;
    onStartedAtTop?.();
    if (snapshot) return;
    const top = listRef.current?.getBoundingClientRect().top;
    if (top !== undefined && top < 0) window.scrollTo(0, Math.max(0, top + window.scrollY - 16));
    // On mount only: the list is keyed by its query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const count = data.items.length + (hasMore && !data.error ? SKELETON_ROWS : 0);
  const virtualizer = useWindowVirtualizer({
    count,
    estimateSize: () => estimateSize,
    overscan: 6,
    gap: 14,
    scrollMargin,
    getItemKey: (i) => (i < data.items.length ? getKey(data.items[i]) : `skeleton-${i}`),
    initialMeasurementsCache: snapshot?.measurements,
    initialOffset: snapshot?.scrollY,
  });
  const vItems = virtualizer.getVirtualItems();

  // When a refresh moves rows above the viewport, the first visible row is kept where it was on screen.
  const anchor = useRef<{ key: string; offset: number } | null>(null);
  useLayoutEffect(() => {
    const a = anchor.current;
    anchor.current = null;
    if (!a) return;
    const index = data.items.findIndex((item) => getKeyRef.current(item) === a.key);
    const m = index < 0 ? undefined : virtualizer.measurementsCache[index];
    if (!m) return;
    const y = Math.max(0, m.start - a.offset);
    if (Math.abs(y - window.scrollY) >= 1) window.scrollTo(0, y);
  }, [data, virtualizer]);

  /**
   * Re-reads the rows already loaded, in place: the visible ones first (patched at once when they are the same
   * books), then the whole loaded range in windows the engine accepts. No remount, no skeleton, the same scroll.
   */
  const refresh = useCallback(async () => {
    const cur = dataRef.current;
    const loaded = cur.items.length;
    if (loaded === 0 && cur.total !== 0) {
      // The first page is still loading: drop that answer (it may predate the change) and ask again. After an error,
      // Try again reads fresh rows anyway.
      if (cur.error === undefined && inflight.current) generation.current++;
      return;
    }
    const gen = ++generation.current;
    refreshing.current = true;
    const keyOf = (item: T) => getKeyRef.current(item);
    const read = (offset: number, limit: number) => fetchRef.current({ offset, limit });
    try {
      if (loaded === 0) {
        const res = await read(0, pageSize);
        if (gen !== generation.current) return;
        setData({ items: res.items, total: res.items.length === 0 ? 0 : res.total });
        onTotalRef.current?.(res.total);
        return;
      }

      // The rows on screen now.
      const visible = virtualizer.getVirtualItems().filter((v) => v.index < loaded);
      const from = visible.length ? visible[0].index : 0;
      const to = Math.min(loaded, Math.max(from + 1, visible.length ? visible[visible.length - 1].index + 1 : 1));
      const first = await read(from, Math.min(MAX_WINDOW, to - from));
      if (gen !== generation.current) return;
      const before = cur.items.slice(from, from + first.items.length);
      if (first.items.length === before.length && first.items.every((item, i) => keyOf(item) === keyOf(before[i]))) {
        setData((d) => {
          if (d.items !== cur.items) return d;
          const items = d.items.slice();
          items.splice(from, first.items.length, ...first.items);
          return { ...d, items };
        });
      }

      // Everything else that was loaded.
      const head: T[] = [];
      const tail: T[] = [];
      let total = first.total;
      // A newer refresh takes over: stop reading as soon as this one is superseded.
      for (let offset = 0; offset < from; offset += MAX_WINDOW) {
        const res = await read(offset, Math.min(MAX_WINDOW, from - offset));
        if (gen !== generation.current) return;
        head.push(...res.items);
        total = res.total;
      }
      const tailStart = from + Math.min(MAX_WINDOW, to - from);
      for (let offset = tailStart; offset < loaded; offset += MAX_WINDOW) {
        const res = await read(offset, Math.min(MAX_WINDOW, loaded - offset));
        if (gen !== generation.current) return;
        tail.push(...res.items);
        total = res.total;
        if (res.items.length === 0) break;
      }

      const seen = new Set<string>();
      const items = [...head, ...first.items, ...tail].filter((item) => {
        const k = keyOf(item);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      // Keep the first visible row in place if rows above it came or went (only once the reader is past the top).
      const top = visible[0];
      if (top && window.scrollY > virtualizer.options.scrollMargin) {
        anchor.current = { key: keyOf(cur.items[top.index]), offset: top.start - window.scrollY };
      }
      setData((d) => ({ items, total: items.length === 0 ? 0 : Math.max(total, items.length), error: d.error }));
      onTotalRef.current?.(total);
    } catch {
      // A failed refresh leaves the rows as they were; the next revision tries again.
    } finally {
      if (gen === generation.current) {
        refreshing.current = false;
        setSettled((n) => n + 1);
      }
    }
  }, [pageSize, virtualizer]);

  const seenRevision = useRef(revision);
  useEffect(() => {
    if (seenRevision.current === revision) return;
    seenRevision.current = revision;
    void refresh();
  }, [revision, refresh]);

  // The restored scroll position on return.
  useEffect(() => {
    if (!snapshot) return;
    window.scrollTo(0, snapshot.scrollY);
    if (snapshot.total !== null) onTotalRef.current?.(snapshot.total);
  }, [snapshot]);

  // The first page, and the next one as the end comes near (also re-runs after Try again clears the error).
  const lastIndex = vItems.length ? vItems[vItems.length - 1].index : -1;
  useEffect(() => {
    if (data.error !== undefined || !hasMore) return;
    if (isEmpty || lastIndex >= data.items.length - PREFETCH_ROWS) loadMore();
  }, [lastIndex, isEmpty, data.items.length, data.error, hasMore, loadMore, settled]);

  // The scroll position is tracked as it changes: by the time a route change unmounts the list, the browser has
  // already clamped window.scrollY to the (shorter) new page.
  const lastScrollY = useRef(snapshot?.scrollY ?? 0);
  useEffect(() => {
    const onScroll = () => {
      lastScrollY.current = window.scrollY;
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Keep a snapshot for the way back. A layout-effect cleanup runs before the list's DOM is removed.
  useLayoutEffect(() => {
    return () => {
      const d = dataRef.current;
      if (d.items.length === 0) return;
      writeSnapshot(cacheKey, {
        items: d.items,
        total: d.total,
        scrollY: lastScrollY.current,
        measurements: virtualizer.takeSnapshot(),
      });
    };
  }, [cacheKey, virtualizer]);

  if (data.items.length === 0) {
    if (data.error !== undefined) return <>{error ? error(retry, data.error) : <DefaultError retry={retry} />}</>;
    if (data.total === 0) return <>{empty ?? <DefaultEmpty />}</>;
    return <div ref={listRef}>{loading ?? <DefaultLoading />}</div>;
  }

  return (
    <div className={styles.root}>
      <div
        ref={listRef}
        role="list"
        aria-label={label}
        aria-busy={busy || undefined}
        className={styles.vlist}
        style={{ height: virtualizer.getTotalSize() }}
      >
        {vItems.map((vi) => (
          <div
            key={vi.key}
            role="listitem"
            data-index={vi.index}
            ref={virtualizer.measureElement}
            className={styles.vrow}
            style={{ transform: `translateY(${vi.start - virtualizer.options.scrollMargin}px)` }}
          >
            {vi.index < data.items.length ? (
              renderItem(data.items[vi.index], "card")
            ) : (
              <Skeleton label="Loading more books" />
            )}
          </div>
        ))}
      </div>
      {data.error !== undefined && (
        <div className={styles.more}>
          <ErrorCard
            title="We couldn't load more books."
            actions={
              <Button variant="primary" size="sm" onClick={retry}>
                Try again
              </Button>
            }
          />
        </div>
      )}
      {!hasMore && data.total !== null && data.total > pageSize && (
        <p className={styles.end}>That's all {formatCount(data.total)}</p>
      )}
    </div>
  );
}
