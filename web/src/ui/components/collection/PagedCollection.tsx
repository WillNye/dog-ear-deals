import * as ToggleGroup from "@radix-ui/react-toggle-group";
import { LayoutGrid, List } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Segmented } from "../Segmented/Segmented";
import { cx } from "../cx";
import styles from "./BookCollection.module.css";
import { DefaultEmpty, DefaultError, DefaultLoading } from "./defaults";
import { Pagination } from "./Pagination";
import { PAGE_SIZES, pageCount, pageOffset, showingText, type PageSize } from "./pageMath";
import type { CollectionCoreProps, PageResult } from "./types";
import { useCollectionParams, type CollectionView } from "./urlState";

export interface PagedCollectionProps<T> extends CollectionCoreProps<T> {
  defaultView?: CollectionView;
  /** Minimum grid tile width in px. Default 168. */
  gridMinWidth?: number;
  /** Page to show instead of the URL's while a reset to page 1 is on its way to the URL. */
  pageOverride?: number;
  /** Bump to refetch the current page in place (see BookCollection). */
  revision?: number;
}

interface Loaded<T> {
  key: string;
  result?: PageResult<T>;
  error?: unknown;
}

/** Desktop: paginated cover grid or list, page and size in the URL. */
export function PagedCollection<T>({
  fetchPage,
  renderItem,
  getKey,
  queryKey,
  label,
  onTotal,
  empty,
  loading,
  error,
  defaultView = "grid",
  gridMinWidth,
  pageOverride,
  revision = 0,
}: PagedCollectionProps<T>) {
  const { page: urlPage, size, view, setPage, setSize, setView } = useCollectionParams(defaultView);
  const page = pageOverride ?? urlPage;
  const [attempt, setAttempt] = useState(0);
  const requestKey = `${queryKey}|${page}|${size}|${attempt}`;
  const [loaded, setLoaded] = useState<Loaded<T> | null>(null);
  // The last good page stays on screen (dimmed) while the next one loads.
  const [shown, setShown] = useState<PageResult<T> | null>(null);
  const fetchRef = useRef(fetchPage);
  const onTotalRef = useRef(onTotal);
  const topRef = useRef<HTMLDivElement>(null);

  // Layout effects run before any passive effect, so every fetch below sees this render's props.
  const currentKey = useRef(requestKey);
  useLayoutEffect(() => {
    fetchRef.current = fetchPage;
    onTotalRef.current = onTotal;
    currentKey.current = requestKey;
  });

  // Every fetch (a page change or a refresh) is numbered; an answer older than one already shown is dropped.
  const started = useRef(0);
  const applied = useRef(0);
  const apply = (n: number, key: string, result: PageResult<T>) => {
    if (n < applied.current || key !== currentKey.current) return;
    applied.current = n;
    setLoaded({ key, result });
    // A page past the end comes back empty with a non-zero total: keep showing the last good page (or the
    // loading state) while the clamp below fetches the last page, instead of flashing an empty grid.
    if (result.items.length > 0 || result.total === 0) setShown(result);
    onTotalRef.current?.(result.total);
  };
  const applyRef = useRef(apply);
  useLayoutEffect(() => {
    applyRef.current = apply;
  });

  useEffect(() => {
    let live = true;
    const n = ++started.current;
    // Fetch after this commit's effects have all run, parents' included: a fetchPage that reads filters from a ref
    // its screen updates in an effect then sees the new filters on the very first fetch.
    Promise.resolve()
      .then(() => (live ? fetchRef.current({ offset: pageOffset(page, size), limit: size }) : null))
      .then(
        (result) => {
          if (live && result) applyRef.current(n, requestKey, result);
        },
        (err: unknown) => {
          // Like an answer: an error from a fetch older than what is shown is dropped.
          if (!live || n < applied.current || requestKey !== currentKey.current) return;
          applied.current = n;
          setLoaded({ key: requestKey, error: err });
        },
      );
    return () => {
      live = false;
    };
  }, [requestKey, page, size]);

  // A new revision refetches this page in place: the grid stays as it is (not dimmed, no skeleton) until the answer
  // arrives, and the page is kept. A failed refresh leaves the page as it was.
  const seenRevision = useRef(revision);
  useEffect(() => {
    if (seenRevision.current === revision) return;
    seenRevision.current = revision;
    const n = ++started.current;
    const key = requestKey;
    Promise.resolve()
      .then(() => fetchRef.current({ offset: pageOffset(page, size), limit: size }))
      .then(
        (result) => applyRef.current(n, key, result),
        () => {},
      );
  }, [revision, requestKey, page, size]);

  const isLoading = loaded?.key !== requestKey;
  const total = loaded?.result?.total ?? shown?.total;

  // A page past the end (stale link, items removed): go to the last page.
  useEffect(() => {
    if (!isLoading && total !== undefined && page > pageCount(total, size)) {
      setPage(pageCount(total, size), { replace: true });
    }
  }, [isLoading, total, page, size, setPage]);

  const goTo = (p: number) => {
    const top = topRef.current;
    if (top && top.getBoundingClientRect().top < 0) top.scrollIntoView({ block: "start" });
    setPage(p);
  };

  const retry = () => setAttempt((a) => a + 1);
  const failed = !isLoading && loaded?.error !== undefined;
  // Past the end (a stale link, or a refresh that found fewer books): the clamp above fetches the last page. Until it
  // arrives, the last good page stays on screen, dimmed; with nothing shown yet, the loading state (not an empty grid).
  const outOfRange = !isLoading && total !== undefined && total > 0 && page > pageCount(total, size);
  const busy = isLoading || outOfRange;
  const isEmpty = !failed && shown?.total === 0;

  let body;
  if (failed) body = error ? error(retry, loaded?.error) : <DefaultError retry={retry} />;
  else if (!shown || (outOfRange && shown.items.length === 0)) body = loading ?? <DefaultLoading />;
  else if (shown.total === 0) body = empty ?? <DefaultEmpty />;
  else {
    const style = gridMinWidth ? ({ "--grid-min": `${gridMinWidth}px` } as CSSProperties) : undefined;
    body = (
      <ul
        aria-label={label}
        aria-busy={busy || undefined}
        className={cx(view === "grid" ? styles.grid : styles.list, busy && styles.busy)}
        style={style}
      >
        {shown.items.map((item) => (
          <li key={getKey(item)} style={{ minWidth: 0 }}>
            {renderItem(item, view)}
          </li>
        ))}
      </ul>
    );
  }

  const count = total === undefined ? 1 : pageCount(total, size);
  const showing = !shown || total === undefined || outOfRange ? "" : showingText(Math.min(page, count), size, total);

  return (
    <div className={styles.root} ref={topRef} style={{ scrollMarginTop: "calc(var(--topnav-h) + 16px)" }}>
      {!failed && !isEmpty && (
        <div className={styles.toolbar}>
          <span className={styles.showing} aria-live="polite">
            {showing}
          </span>
          <div className={styles.tools}>
            <span className={styles.perPage}>
              Per page
              <Segmented
                size="sm"
                label="Books per page"
                value={String(size)}
                onValueChange={(v) => setSize(Number(v) as PageSize)}
                options={PAGE_SIZES.map((s) => ({ value: String(s), label: String(s) }))}
              />
            </span>
            <ToggleGroup.Root
              type="single"
              value={view}
              onValueChange={(v) => v && setView(v as CollectionView)}
              aria-label="Layout"
              className={styles.viewToggle}
            >
              <ToggleGroup.Item value="grid" aria-label="Grid view">
                <LayoutGrid aria-hidden="true" />
              </ToggleGroup.Item>
              <ToggleGroup.Item value="list" aria-label="List view">
                <List aria-hidden="true" />
              </ToggleGroup.Item>
            </ToggleGroup.Root>
          </div>
        </div>
      )}
      {body}
      {shown && shown.total > 0 && !failed && (
        <div className={styles.footer}>
          <span className={styles.showing}>{showing}</span>
          <Pagination page={Math.min(page, count)} count={count} onPageChange={goTo} label={`${label} pages`} />
        </div>
      )}
    </div>
  );
}
