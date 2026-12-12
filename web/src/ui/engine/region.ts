/** The reader's region, for screens that only need it to write dates (one date style everywhere). */
import { useCallback, useSyncExternalStore } from "react";
import type { EngineApi, RegionCode } from "../../engine/api";
import { ask } from "./events";
import { useEngine } from "./provider";

interface Store {
  region: RegionCode | null;
  listeners: Set<() => void>;
}
const stores = new WeakMap<EngineApi, Store>();

/**
 * One store per engine: it reads the region once, and again when settings change (a region change emits
 * "settings"). Every screen shares it, so writing a date costs no extra engine call or subscription.
 */
function storeFor(engine: EngineApi): Store {
  const existing = stores.get(engine);
  if (existing) return existing;
  const store: Store = { region: null, listeners: new Set() };
  stores.set(engine, store);
  const load = () =>
    void ask(() => engine.getSettings()).then(
      (s) => {
        if (s.region === store.region) return;
        store.region = s.region;
        store.listeners.forEach((l) => l());
      },
      () => {},
    );
  load();
  void ask(() =>
    engine.subscribe((e) => {
      if (e.type === "data" && e.topics.includes("settings")) load();
    }),
  ).catch(() => {});
  return store;
}

/** The region from settings (null until known; dates then use the US style). Follows a region change. */
export function useRegion(): RegionCode | null {
  const engine = useEngine();
  const subscribe = useCallback(
    (onChange: () => void) => {
      const store = storeFor(engine);
      store.listeners.add(onChange);
      return () => {
        store.listeners.delete(onChange);
      };
    },
    [engine],
  );
  return useSyncExternalStore(subscribe, () => stores.get(engine)?.region ?? null);
}
