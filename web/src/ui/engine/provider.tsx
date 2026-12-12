import { createContext, useContext, useMemo, type ReactNode } from "react";

// TODO(contract): replace with the EngineApi interface from docs/superpowers/plans/2026-12-11-web-contracts.md.
export type EngineApi = unknown;

/**
 * The one switch that chooses the engine. Lane S points this at `new SampleEngine()`; Plan 5 swaps in the real
 * engine-worker client.
 */
function createDefaultEngine(): EngineApi {
  return undefined; // TODO(contract): return new SampleEngine();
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
