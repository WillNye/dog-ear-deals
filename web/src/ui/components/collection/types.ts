import type { ReactNode } from "react";

export interface PageRequest {
  /** Zero-based index of the first item. */
  offset: number;
  limit: number;
}

export interface PageResult<T> {
  items: T[];
  /** Total items matching the current filters (drives page counts and "Showing … of N"). */
  total: number;
}

/** How an item is being shown: phone list card, desktop cover-grid tile, or desktop list row. */
export type RenderMode = "card" | "grid" | "list";

export interface CollectionSlots {
  /** Shown when the collection has no items. Default a generic EmptyState. */
  empty?: ReactNode;
  /** Shown while the first page loads. Default skeleton cards. */
  loading?: ReactNode;
  /** Shown when a fetch fails. Call retry to try again. Default an ErrorCard with Retry. */
  error?: (retry: () => void, error: unknown) => ReactNode;
}

export interface CollectionCoreProps<T> extends CollectionSlots {
  fetchPage: (req: PageRequest) => Promise<PageResult<T>>;
  renderItem: (item: T, mode: RenderMode) => ReactNode;
  getKey: (item: T) => string;
  /** Data identity: when it changes, the collection reloads from the start. */
  queryKey: string;
  /** Accessible name for the list, e.g. "Wishlist". */
  label: string;
  /** Reports the total whenever a page arrives (for the header count, "252 books"). */
  onTotal?: (total: number) => void;
}
