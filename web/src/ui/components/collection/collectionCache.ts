import type { VirtualItem } from "@tanstack/react-virtual";

/** What the phone scroller keeps between visits, so returning from book details lands where you left. */
export interface InfiniteSnapshot {
  items: unknown[];
  total: number | null;
  scrollY: number;
  measurements: VirtualItem[];
}

const MAX_ENTRIES = 8;
const cache = new Map<string, InfiniteSnapshot>();

export function readSnapshot(key: string): InfiniteSnapshot | undefined {
  return cache.get(key);
}

export function writeSnapshot(key: string, snap: InfiniteSnapshot): void {
  cache.delete(key);
  cache.set(key, snap);
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
}

/** Drop every snapshot (tests; or after data changes that make cached pages stale). */
export function clearCollectionCache(key?: string): void {
  if (key === undefined) cache.clear();
  else cache.delete(key);
}
