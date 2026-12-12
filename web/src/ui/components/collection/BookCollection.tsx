import { useEffect, useRef } from "react";
import { useLocation, useNavigationType, useSearchParams } from "react-router-dom";
import { useIsDesktop } from "../useMediaQuery";
import { InfiniteCollection } from "./InfiniteCollection";
import { PagedCollection } from "./PagedCollection";
import type { CollectionCoreProps } from "./types";
import { filterKey, withPage, type CollectionView } from "./urlState";

export interface BookCollectionProps<T> extends Omit<CollectionCoreProps<T>, "queryKey"> {
  /**
   * Data identity. Defaults to the URL's own search params minus page/size/view, so screens that keep filters,
   * sort and search in the URL (they must) reload automatically. Pass extra identity (e.g. the tab) if needed.
   */
  queryKey?: string;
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
  ...core
}: BookCollectionProps<T>) {
  const isDesktop = useIsDesktop();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navType = useNavigationType();
  const key = queryKey ?? filterKey(searchParams);
  const paged = mode === "paged" || (mode === "auto" && isDesktop);

  // Safety net: a filter/sort change made without setFilters (which resets the page itself) still lands on page 1.
  // Back/forward (POP) keeps whatever page the history entry had.
  const prevKey = useRef(key);
  useEffect(() => {
    if (prevKey.current === key) return;
    prevKey.current = key;
    if (navType !== "POP" && searchParams.has("page")) {
      setSearchParams((p) => withPage(p, 1), { replace: true });
    }
  }, [key, navType, searchParams, setSearchParams]);

  if (paged) {
    return <PagedCollection {...core} queryKey={key} defaultView={defaultView} gridMinWidth={gridMinWidth} />;
  }
  return (
    <InfiniteCollection
      key={key}
      {...core}
      queryKey={key}
      cacheKey={`${location.pathname}?${key}`}
      pageSize={phonePageSize}
      estimateSize={estimateSize}
    />
  );
}
