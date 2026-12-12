/**
 * Test helper: wraps an engine so that, like the real engine, every method except the lifecycle ones rejects with
 * `not_ready` until `init()` has resolved. Calls made too early are recorded, so a test can assert there were none.
 */
import type { EngineApi } from "../../engine/api";
import { engineError } from "./errors";

/** The only methods the contract allows before init resolves. */
export const BEFORE_INIT: ReadonlySet<string> = new Set(["init", "status", "subscribe", "unsubscribe", "setVisible"]);

export function requireInit<E extends EngineApi>(engine: E): { engine: E; early: string[] } {
  const early: string[] = [];
  let ready = false;
  const wrapped = new Proxy(engine, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof prop !== "string" || typeof value !== "function") return value;
      if (prop === "init") {
        return async (...args: unknown[]) => {
          const status = await (value as (...a: unknown[]) => Promise<{ error: string | null }>).apply(target, args);
          if (!status.error) ready = true;
          return status;
        };
      }
      if (BEFORE_INIT.has(prop)) return (value as (...a: unknown[]) => unknown).bind(target);
      return (...args: unknown[]) => {
        if (!ready) {
          early.push(prop);
          return Promise.reject(engineError("not_ready"));
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { engine: wrapped, early };
}
