import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { DEFAULT_PAGE_SIZE, pageForOffset, pageOffset, parsePage, parseSize, type PageSize } from "./pageMath";

export type CollectionView = "grid" | "list";

/** Search params the collection owns. Everything else (filters, sort, search) belongs to the screen. */
export const COLLECTION_PARAMS = ["page", "size", "view"] as const;

export interface CollectionParams {
  page: number;
  size: PageSize;
  view: CollectionView;
}

export function readCollectionParams(params: URLSearchParams, defaultView: CollectionView = "grid"): CollectionParams {
  const v = params.get("view");
  return {
    page: parsePage(params.get("page")),
    size: parseSize(params.get("size")),
    view: v === "grid" || v === "list" ? v : defaultView,
  };
}

/** A stable string for the screen's own params (filters, sort, search): the data identity of the collection. */
export function filterKey(params: URLSearchParams): string {
  const rest = [...params.entries()].filter(([k]) => !(COLLECTION_PARAMS as readonly string[]).includes(k));
  rest.sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)));
  return new URLSearchParams(rest).toString();
}

/** Go to a page. Page 1 is the default, so it is dropped from the URL. */
export function withPage(params: URLSearchParams, page: number): URLSearchParams {
  const next = new URLSearchParams(params);
  if (page <= 1) next.delete("page");
  else next.set("page", String(page));
  return next;
}

/** Change the page size, keeping the first item of the current page on screen. */
export function withSize(params: URLSearchParams, size: PageSize): URLSearchParams {
  const { page, size: old } = readCollectionParams(params);
  const next = withPage(params, pageForOffset(pageOffset(page, old), size));
  if (size === DEFAULT_PAGE_SIZE) next.delete("size");
  else next.set("size", String(size));
  return next;
}

export function withView(params: URLSearchParams, view: CollectionView, defaultView: CollectionView = "grid"): URLSearchParams {
  const next = new URLSearchParams(params);
  if (view === defaultView) next.delete("view");
  else next.set("view", view);
  return next;
}

export type FilterUpdate = Record<string, string | string[] | null | undefined>;

/**
 * Apply filter / sort / search changes and reset to page 1. null, undefined, "" and [] remove the param;
 * an array writes repeated params (?origin=a&origin=b).
 */
export function withFilters(params: URLSearchParams, updates: FilterUpdate): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(updates)) {
    next.delete(key);
    if (Array.isArray(value)) value.filter(Boolean).forEach((v) => next.append(key, v));
    else if (value) next.set(key, value);
  }
  next.delete("page");
  return next;
}

export interface NavOptions {
  /** Replace the history entry instead of pushing one (use for search-as-you-type). */
  replace?: boolean;
}

/**
 * URL state for a collection screen. Use setFilters for every filter / sort / search change: it resets to page 1
 * in the same navigation. Page changes push history entries so back / forward walk through pages.
 */
export function useCollectionParams(defaultView: CollectionView = "grid") {
  const [searchParams, setSearchParams] = useSearchParams();
  const state = useMemo(() => readCollectionParams(searchParams, defaultView), [searchParams, defaultView]);
  const key = useMemo(() => filterKey(searchParams), [searchParams]);

  const setPage = useCallback(
    (page: number, opts?: NavOptions) => setSearchParams((p) => withPage(p, page), opts),
    [setSearchParams],
  );
  const setSize = useCallback(
    (size: PageSize, opts?: NavOptions) => setSearchParams((p) => withSize(p, size), opts),
    [setSearchParams],
  );
  const setView = useCallback(
    (view: CollectionView) => setSearchParams((p) => withView(p, view, defaultView), { replace: true }),
    [setSearchParams, defaultView],
  );
  const setFilters = useCallback(
    (updates: FilterUpdate, opts?: NavOptions) => setSearchParams((p) => withFilters(p, updates), opts),
    [setSearchParams],
  );

  return { ...state, filterKey: key, searchParams, setPage, setSize, setView, setFilters };
}
