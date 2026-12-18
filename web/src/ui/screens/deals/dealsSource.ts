/**
 * A small promise cache in front of engine.deals(), owned by one mounted Deals screen (it is created in the screen's
 * state and dropped when the screen unmounts). Within a visit it lets the counts and the list share their first
 * page, and lets the deal sheet show a card the list already has. Keys carry the live revision, so a data change is a
 * new key. Nothing carries over to the next visit: a change made while Deals wasn't on screen is always fetched.
 */
import type { DealCard, DealsPage, DealsQuery, EngineApi } from "../../../engine/api";
import { dealId } from "./format";

interface Entry {
  promise: Promise<DealsPage>;
  result?: DealsPage;
}

const MAX_ENTRIES = 24;

export interface DealsSource {
  /** engine.deals(q), shared by key. A failed request is dropped so Try again refetches. */
  load(q: DealsQuery, key: string): Promise<DealsPage>;
  /** The newest loaded card with this id (book + format), for opening its sheet straight away. */
  findCard(id: string): DealCard | undefined;
}

export function createDealsSource(engine: EngineApi): DealsSource {
  const cache = new Map<string, Entry>();
  return {
    load(q, key) {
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
    },
    findCard(id) {
      for (const e of [...cache.values()].reverse()) {
        const card = e.result?.items.find((c) => dealId(c) === id);
        if (card) return card;
      }
      return undefined;
    },
  };
}

export function dealsCacheKey(filtersKey: string, rev: number, mode: string, offset: number, limit: number): string {
  return `${filtersKey}#${rev}|${mode}|${offset}|${limit}`;
}
