/**
 * The UI side of the engine worker (contract §4): starts `worker.ts` and talks to it over Comlink.
 *
 * `createEngineClient().api` is the raw `Comlink.Remote<EngineApi>`: callbacks must be passed with `Comlink.proxy`.
 * The UI calls the engine with plain callbacks, so it uses `asEngineApi(api)`, which proxies them itself.
 */
import * as Comlink from "comlink";
import type { EngineApi, EngineListener } from "./api";
import { EngineError } from "./env";

export const WORKER_NAME = "dogear-engine";

/** The e2e scenario reaches the worker through its name (decision 8): workers have no localStorage. */
const E2E_SCENARIO_KEY = "dogear-e2e-scenario";

export function workerName(): string {
  return __DOGEAR_E2E__ ? `${WORKER_NAME}:${localStorage[E2E_SCENARIO_KEY] ?? "happy"}` : WORKER_NAME;
}

/**
 * Starts the engine worker. `api` is the raw Comlink remote; `engine` is the UI's EngineApi over it (asEngineApi), whose
 * calls reject at once with `worker_failed` if the worker fails to load, instead of waiting for an answer that never
 * comes.
 */
export function createEngineClient(): { api: Comlink.Remote<EngineApi>; engine: EngineApi; terminate(): void } {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: workerName() });
  const api = Comlink.wrap<EngineApi>(worker);
  return {
    api,
    engine: asEngineApi(api, { failed: loadFailure(worker) }),
    terminate() {
      api[Comlink.releaseProxy]();
      worker.terminate();
    },
  };
}

/** The code a call rejects with when the worker never started: a script that failed to load, or no module workers. */
export const WORKER_FAILED = "worker_failed" satisfies EngineError["code"];

/**
 * Rejects with an EngineError `worker_failed` when the worker raises `error` before it has sent a single
 * message: its script never ran. An error after it has answered is the engine's own to report (`fatal`), so it is
 * ignored here. Never rejects unhandled.
 */
function loadFailure(worker: Pick<Worker, "addEventListener" | "removeEventListener">): Promise<never> {
  let answered = false;
  const onMessage = () => {
    answered = true;
    worker.removeEventListener("message", onMessage);
  };
  worker.addEventListener("message", onMessage);
  const failed = new Promise<never>((_, reject) => {
    worker.addEventListener("error", () => {
      if (answered) return;
      reject(new EngineError(WORKER_FAILED));
    });
  });
  failed.catch(() => {});
  return failed;
}

type Method = (...args: unknown[]) => Promise<unknown>;

/**
 * `remote` as a plain EngineApi: `subscribe`'s listener and `init`'s options (which hold `getTurnstileToken`) cross as
 * Comlink proxies, so callers pass ordinary functions. Every other call and its result is structured-cloned. Engine
 * errors arrive as an `Error` keeping the engine's `name` and coded `message` (decision 3).
 *
 * Not a thenable (`then` is undefined), so the engine can be resolved from a promise as a value.
 *
 * `failed`, when given, rejects every call made before or after it does (createEngineClient's worker load failure).
 */
export function asEngineApi(remote: Comlink.Remote<EngineApi>, o: { failed?: Promise<never> } = {}): EngineApi {
  const methods = new Map<string, Method>();
  const callable = remote as unknown as Record<string, Method>;
  const special: Partial<Record<keyof EngineApi, Method>> = {
    subscribe: (listener) => remote.subscribe(Comlink.proxy(listener as EngineListener)),
    // Only a top-level argument can be proxied, so the whole options object crosses as one proxy.
    init: (o) => remote.init(Comlink.proxy(o as Parameters<EngineApi["init"]>[0])),
  };
  return new Proxy({} as EngineApi, {
    get(_target, name) {
      if (typeof name !== "string" || name === "then") return undefined;
      let method = methods.get(name);
      if (!method) {
        const call: Method = special[name as keyof EngineApi] ?? ((...args) => callable[name](...args));
        const { failed } = o;
        method = failed ? (...args) => Promise.race([call(...args), failed]) : call;
        methods.set(name, method);
      }
      return method;
    },
  });
}
