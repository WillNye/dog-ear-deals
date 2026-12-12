import { createContext, useContext, useMemo, type ReactNode } from "react";

import type { EngineApi } from "../../engine/api";
import { lazyEngine } from "./lazyEngine";

export type { EngineApi };

/**
 * The one switch that chooses the engine. Lane S points this at the sample engine, loaded on its first call so it
 * stays out of the main bundle; Plan 5 swaps in the real engine-worker client.
 */
function createDefaultEngine(): EngineApi {
  return lazyEngine(() => import("./sample").then((m) => m.createSampleEngine()));
}

const NO_PROVIDER = Symbol("no EngineProvider");
const EngineContext = createContext<EngineApi | typeof NO_PROVIDER>(NO_PROVIDER);

export interface EngineProviderProps {
  /** Inject an engine (tests, gallery). Defaults to createDefaultEngine(). */
  engine?: EngineApi;
  children?: ReactNode;
}

export function EngineProvider({ engine, children }: EngineProviderProps) {
  const value = useMemo(() => (engine !== undefined ? engine : createDefaultEngine()), [engine]);
  return <EngineContext.Provider value={value}>{children}</EngineContext.Provider>;
}

/** The engine RPC surface. Throws outside <EngineProvider>. */
export function useEngine(): EngineApi {
  const engine = useContext(EngineContext);
  if (engine === NO_PROVIDER) throw new Error("useEngine must be used inside <EngineProvider>");
  return engine;
}
