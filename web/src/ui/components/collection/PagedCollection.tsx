import * as ToggleGroup from "@radix-ui/react-toggle-group";
import { LayoutGrid, List } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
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

  useEffect(() => {
    fetchRef.current = fetchPage;
    onTotalRef.current = onTotal;
  });

  useEffect(() => {
    let live = true;
    fetchRef.current({ offset: pageOffset(page, size), limit: size }).then(
      (result) => {
        if (!live) return;
        setLoaded({ key: requestKey, result });
        // A page past the end comes back empty with a non-zero total: keep showing the last good page (or the
        // loading state) while the clamp below fetches the last page, instead of flashing an empty grid.
        if (result.items.length > 0 || result.total === 0) setShown(result);
        onTotalRef.current?.(result.total);
      },
      (err: unknown) => {
        if (live) setLoaded({ key: requestKey, error: err });
      },
    );
    return () => {
      live = false;
    };
  }, [requestKey, page, size]);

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
  // Past the end: show the loading state (not an empty grid) while the clamp above fetches the last page.
  const outOfRange = !isLoading && total !== undefined && total > 0 && page > pageCount(total, size);
  const isEmpty = !failed && shown?.total === 0;

  let body;
  if (failed) body = error ? error(retry, loaded?.error) : <DefaultError retry={retry} />;
  else if (!shown || outOfRange) body = loading ?? <DefaultLoading />;
  else if (shown.total === 0) body = empty ?? <DefaultEmpty />;
  else {
    const style = gridMinWidth ? ({ "--grid-min": `${gridMinWidth}px` } as CSSProperties) : undefined;
    body = (
      <ul
        aria-label={label}
        aria-busy={isLoading || undefined}
        className={cx(view === "grid" ? styles.grid : styles.list, isLoading && styles.busy)}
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
      {shown && shown.total > 0 && !failed && !outOfRange && (
        <div className={styles.footer}>
          <span className={styles.showing}>{showing}</span>
          <Pagination page={Math.min(page, count)} count={count} onPageChange={goTo} label={`${label} pages`} />
        </div>
      )}
    </div>
  );
}
