import { useEffect, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { useAppNavigationType } from "../navigationType";
import { useIsDesktop } from "../useMediaQuery";
import { InfiniteCollection } from "./InfiniteCollection";
import { PagedCollection } from "./PagedCollection";
import type { CollectionCoreProps } from "./types";
import { filterKey, withPage, type CollectionView } from "./urlState";

export interface BookCollectionProps<T> extends Omit<CollectionCoreProps<T>, "queryKey"> {
  /**
   * Data identity. Defaults to the URL's own search params minus page/size/view, so screens that keep filters,
   * sort and search in the URL (they must) reload automatically. Pass extra identity (e.g. the tab) if needed.
   * A change starts again: page 1 on desktop, a fresh list from the top on phone.
   */
  queryKey?: string;
  /**
   * Bump to refetch in place when the data (not the query) changed, e.g. useEngineRefresh's counter. Desktop
   * refetches the current page and keeps it (clamped to the last page if the list got shorter), with the grid left
   * on screen; phone re-reads every loaded row, visible rows first, keeping the list, its pages and the reader's
   * place. No remount, no skeleton.
   */
  revision?: number;
  /** auto = infinite below 900px, paged at or above. Force one for tests or special screens. */
  mode?: "auto" | "paged" | "infinite";
  /** Desktop default layout. Default grid. */
  defaultView?: CollectionView;
  /** Desktop grid tile minimum width in px. Default 168. */
  gridMinWidth?: number;
  /** Phone: items per fetch. Default 48. */
  phonePageSize?: number;
  /** Phone: estimated card height in px. Default 132. */
  estimateSize?: number;
}

/**
 * The shared book list for Wishlist, Latest deals, All deals and Owned books.
 * Phone: infinite virtualized scroller. Desktop: paginated grid/list with page and size in the URL.
 */
export function BookCollection<T>({
  queryKey,
  mode = "auto",
  defaultView,
  gridMinWidth,
  phonePageSize,
  estimateSize,
  revision,
  ...core
}: BookCollectionProps<T>) {
  const isDesktop = useIsDesktop();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navType = useAppNavigationType();
  const key = queryKey ?? filterKey(searchParams);
  const paged = mode === "paged" || (mode === "auto" && isDesktop);

  // Safety net: a filter/sort change made without setFilters (which resets the page itself) still lands on page 1.
  // It is decided during render, so the paged list fetches page 1 straight away instead of fetching the stale page
  // first; the URL catches up in an effect. Back/forward (POP) keeps whatever page the history entry had.
  const hasPage = searchParams.has("page");
  const [seenKey, setSeenKey] = useState(key);
  const [resetKey, setResetKey] = useState<string | null>(null);
  // The phone list mounted for a new query goes back to the top, once: cleared when that list has mounted, so a later
  // remount (a resize from desktop) doesn't.
  const [topKey, setTopKey] = useState<string | null>(null);
  if (seenKey !== key) {
    setSeenKey(key);
    setResetKey(navType !== "POP" && hasPage ? key : null);
    setTopKey(navType !== "POP" ? key : null);
  } else if (resetKey !== null && !hasPage) {
    setResetKey(null);
  }
  const resetPending = resetKey === key && hasPage;
  useEffect(() => {
    if (resetPending) setSearchParams((p) => withPage(p, 1), { replace: true });
  }, [resetPending, setSearchParams]);

  if (paged) {
    return (
      <PagedCollection
        {...core}
        queryKey={key}
        defaultView={defaultView}
        gridMinWidth={gridMinWidth}
        pageOverride={resetPending ? 1 : undefined}
        revision={revision}
      />
    );
  }
  return (
    <InfiniteCollection
      key={key}
      {...core}
      queryKey={key}
      cacheKey={`${location.pathname}?${key}`}
      pageSize={phonePageSize}
      estimateSize={estimateSize}
      revision={revision}
      startAtTop={topKey === key}
      onStartedAtTop={() => setTopKey(null)}
    />
  );
}
