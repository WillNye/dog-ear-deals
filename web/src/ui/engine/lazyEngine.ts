import type { EngineApi } from "../../engine/api";

/**
 * An engine whose code loads on its first call, so it stays out of the main bundle. Every EngineApi method is async
 * (the contract crosses a worker boundary), so a call simply waits for the load. If the code can't load, every call
 * rejects, and the start shows its Reload card.
 */
export function lazyEngine(load: () => Promise<EngineApi>): EngineApi {
  let loading: Promise<EngineApi> | null = null;
  const methods = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  return new Proxy({} as EngineApi, {
    get(_target, name) {
      // Not a thenable: `then` stays undefined, so the engine can be passed through promises as a value.
      if (typeof name !== "string" || name === "then") return undefined;
      let method = methods.get(name);
      if (!method) {
        method = (...args) => {
          loading ??= load();
          return loading.then((e) => (e[name as keyof EngineApi] as (...a: unknown[]) => Promise<unknown>)(...args));
        };
        methods.set(name, method);
      }
      return method;
    },
  });
}
