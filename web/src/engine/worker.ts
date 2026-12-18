/// <reference lib="webworker" />
/**
 * The engine worker's entry (contract §4): serves `createEngine` over Comlink with the production deps
 * (`workerDeps.ts`). `vite build --mode e2e` (`__DOGEAR_E2E__`) swaps in FakeTransport with the scenario in the worker's
 * name (decision 8); the branch is constant-false in other builds, so the fakes are dropped.
 *
 * The engine is served synchronously (no top-level await), so the UI's first calls can't arrive before the listener.
 */
import { createEngine } from "./engine";
import { exposeEngine } from "./expose";
import { e2eDeps, productionDeps } from "./workerDeps";

declare const self: DedicatedWorkerGlobalScope;

const deps = productionDeps({ proxyUrl: import.meta.env.VITE_PROXY_URL ?? "", siteVersion: __DOGEAR_VERSION__ });
exposeEngine(createEngine(__DOGEAR_E2E__ ? e2eDeps(deps, self.name) : deps));
