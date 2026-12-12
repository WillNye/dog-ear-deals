/**
 * A small promise cache in front of engine.deals(). Keys carry the live revision, so a new revision is a new key.
 * It lets the screen fetch the next revision's page before showing it (no flash of skeletons on live updates), and
 * lets the deal sheet show a card it already has.
 */
import type { DealCard, DealsPage, DealsQuery, EngineApi } from "../../../engine/api";
import { dealId } from "./format";

interface Entry {
  promise: Promise<DealsPage>;
  result?: DealsPage;
}

const MAX_ENTRIES = 24;
const caches = new WeakMap<EngineApi, Map<string, Entry>>();

function cacheOf(engine: EngineApi): Map<string, Entry> {
  let c = caches.get(engine);
  if (!c) {
    c = new Map();
    caches.set(engine, c);
  }
  return c;
}

/** engine.deals(q), shared by key. A failed request is dropped from the cache so Try again refetches. */
export function loadDeals(engine: EngineApi, q: DealsQuery, key: string): Promise<DealsPage> {
  const cache = cacheOf(engine);
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit.promise;
  }
  const entry: Entry = {
    promise: Promise.resolve()
      .then(() => engine.deals(q))
      .then(
        (page) => {
          entry.result = page;
          return page;
        },
        (err: unknown) => {
          if (cache.get(key) === entry) cache.delete(key);
          throw err;
        },
      ),
  };
  cache.set(key, entry);
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  return entry.promise;
}

/** A page that has already arrived, or undefined. */
export function peekDeals(engine: EngineApi, key: string): DealsPage | undefined {
  return caches.get(engine)?.get(key)?.result;
}

/** The newest cached card with this id (book + format), for opening its sheet straight away. */
export function findCachedCard(engine: EngineApi, id: string): DealCard | undefined {
  const cache = caches.get(engine);
  if (!cache) return undefined;
  const entries = [...cache.values()].reverse();
  for (const e of entries) {
    const card = e.result?.items.find((c) => dealId(c) === id);
    if (card) return card;
  }
  return undefined;
}

export function dealsCacheKey(filtersKey: string, rev: number, mode: string, offset: number, limit: number): string {
  return `${filtersKey}#${rev}|${mode}|${offset}|${limit}`;
}

/** Tests only. */
export function clearDealsCache(engine: EngineApi): void {
  caches.delete(engine);
}
