import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAppNavigationType } from "../navigationType";
import { Button } from "../Button/Button";
import { ErrorCard } from "../ErrorCard/ErrorCard";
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
}

const SKELETON_ROWS = 3;
const PREFETCH_ROWS = 10;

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

  useEffect(() => {
    dataRef.current = data;
    fetchRef.current = fetchPage;
    onTotalRef.current = onTotal;
  });

  const hasMore = data.total === null || data.items.length < data.total;

  const loadMore = useCallback(() => {
    const cur = dataRef.current;
    if (inflight.current || (cur.total !== null && cur.items.length >= cur.total)) return;
    inflight.current = true;
    setBusy(true);
    fetchRef.current({ offset: cur.items.length, limit: pageSize }).then(
      (res) => {
        inflight.current = false;
        setBusy(false);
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
  }, [lastIndex, isEmpty, data.items.length, data.error, hasMore, loadMore]);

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
        <p className={styles.end}>That's all {data.total.toLocaleString("en")}</p>
      )}
    </div>
  );
}
