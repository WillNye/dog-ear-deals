/**
 * The worker side of the engine's Comlink connection. Used by `worker.ts`; tests pass a MessagePort.
 */
import * as Comlink from "comlink";
import type { EngineApi, EngineListener } from "./api";
import { EngineError } from "./env";

type Method = (...args: unknown[]) => unknown;

/**
 * What crosses the worker boundary when a call fails: an engine error as it is; anything else (a TypeError from a
 * malformed argument, a database error) as `pipeline_error`, so its text, which may quote stored values, never does.
 * Only `{ op, code }` is logged.
 */
function boundaryError(op: string, e: unknown): Error {
  if (e instanceof Error && e.name === "EngineError") return e;
  console.error({ op, code: "pipeline_error" });
  return new EngineError("pipeline_error");
}

/** `api` with every method's failure mapped by boundaryError. */
function guarded(api: EngineApi): EngineApi {
  const out: Record<string, Method> = {};
  for (const [op, fn] of Object.entries(api as unknown as Record<string, unknown>)) {
    if (typeof fn !== "function") continue;
    const method = fn as Method;
    out[op] = async (...args) => {
      try {
        return await method(...args);
      } catch (e) {
        throw boundaryError(op, e);
      }
    };
  }
  return out as unknown as EngineApi;
}

/**
 * Serves `api` on `endpoint` (the worker's global scope by default). Each listener arrives as a Comlink proxy with a
 * message channel of its own; `unsubscribe` releases it, so screens that subscribe on every mount don't leave a channel
 * open on both sides each time. A call that fails with anything but an engine error rejects `pipeline_error` (decision
 * 3: errors cross RPC as codes).
 */
export function exposeEngine(raw: EngineApi, endpoint?: Comlink.Endpoint): void {
  const api = guarded(raw);
  const held = new Map<number, EngineListener>();
  const served: EngineApi = {
    ...api,
    async subscribe(listener) {
      const id = await api.subscribe(listener);
      held.set(id, listener);
      return id;
    },
    async unsubscribe(id) {
      await api.unsubscribe(id);
      const listener = held.get(id);
      held.delete(id);
      const release = (listener as Partial<Comlink.Remote<EngineListener>> | undefined)?.[Comlink.releaseProxy];
      release?.();
    },
  };
  Comlink.expose(served, endpoint);
}
