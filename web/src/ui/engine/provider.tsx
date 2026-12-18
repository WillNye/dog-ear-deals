import { createContext, useContext, useMemo, type ReactNode } from "react";

import type { EngineApi } from "../../engine/api";
import { lazyEngine } from "./lazyEngine";

export type { EngineApi };

export type EngineKind = "worker" | "sample";

/** The slice of `import.meta.env` that picks the engine. */
export interface EngineEnv {
  MODE: string;
  DEV: boolean;
  PROD: boolean;
  VITE_ENGINE?: unknown;
}

/**
 * Which engine the app runs: the real engine in its worker, or the sample engine (made-up books, no network).
 * - A production build (`PROD`) always runs the worker: nothing in its env or address can ship made-up deals to
 *   readers. `vite build` also refuses `VITE_ENGINE=sample` outright (vite.config.ts).
 * - Otherwise `VITE_ENGINE=worker|sample` decides (`VITE_ENGINE=sample pnpm dev`).
 * - Otherwise tests (vitest's mode "test") get the sample engine, and the dev server gets the worker.
 * - On the dev server, `?sample` in the address (before the `#`) switches to the sample engine.
 */
export function defaultEngineKind(env: EngineEnv = import.meta.env, search: string = globalThis.location?.search ?? ""): EngineKind {
  if (env.PROD) return "worker";
  if (env.VITE_ENGINE === "worker" || env.VITE_ENGINE === "sample") return env.VITE_ENGINE;
  if (env.MODE === "test") return "sample";
  if (env.DEV && new URLSearchParams(search).has("sample")) return "sample";
  return "worker";
}

/**
 * The one switch that chooses the engine (see defaultEngineKind). Either engine's code loads on its first call, so
 * neither is in the main bundle; the worker starts then too. `import.meta.env.PROD` is a build-time constant, so a
 * production build drops the sample engine entirely (no chunk, nothing precached).
 */
function createDefaultEngine(): EngineApi {
  if (!import.meta.env.PROD && defaultEngineKind() === "sample") {
    return lazyEngine(() => import("./sample").then((m) => m.createSampleEngine()));
  }
  return lazyEngine(() => import("../../engine/client").then((m) => m.createEngineClient().engine));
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
