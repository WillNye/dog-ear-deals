// @vitest-environment node
import * as Comlink from "comlink";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openTestDatabase } from "../db/testing/testDb";
import { E2E_FX, scenarios } from "../transport/fakeScenarios";
import { FakeTransport } from "../transport/fakeTransport";
import type { EngineApi, EngineEvent, EngineListener } from "./api";
import { EngineError } from "./env";
import { asEngineApi, createEngineClient, WORKER_NAME, workerName } from "./client";
import { createEngine } from "./engine";
import { exposeEngine } from "./expose";

const ports: MessagePort[] = [];
function channel(): MessageChannel {
  const c = new MessageChannel();
  ports.push(c.port1, c.port2);
  return c;
}

afterEach(() => {
  for (const p of ports.splice(0)) p.close();
  vi.unstubAllGlobals();
});

/** Lets messages already posted on the channels be delivered. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

describe("createEngineClient", () => {
  it("wraps the worker with Comlink, including proxied listeners", async () => {
    const { port1, port2 } = channel();
    let opts: WorkerOptions | undefined;
    const listeners: EngineListener[] = [];
    Comlink.expose({ status: async () => ({ ready: true }), subscribe: async (l: EngineListener) => { listeners.push(l); return 1; } }, port2);
    vi.stubGlobal("Worker", class { constructor(_u: URL, o: WorkerOptions) { opts = o; return Object.assign(port1, { terminate() {} }); } });
    const { api, terminate } = createEngineClient();
    expect(await api.status()).toEqual({ ready: true });
    expect(opts).toEqual({ type: "module", name: "dogear-engine" });
    const got = vi.fn();
    await api.subscribe(Comlink.proxy(got));
    await listeners[0]({ type: "data", topics: ["tbr"] });
    expect(got).toHaveBeenCalledWith({ type: "data", topics: ["tbr"] });
    terminate();
  });

  it("terminate releases the proxy and terminates the worker", async () => {
    const { port1, port2 } = channel();
    Comlink.expose({ status: async () => ({ ready: true }) }, port2);
    const terminated = vi.fn();
    let url: URL | undefined;
    vi.stubGlobal("Worker", class { constructor(u: URL) { url = u; return Object.assign(port1, { terminate: terminated }); } });
    const { api, terminate } = createEngineClient();
    await api.status();
    terminate();
    expect(terminated).toHaveBeenCalledOnce();
    expect(() => api.status()).toThrow(/released/);
    expect(url?.pathname).toMatch(/worker\.ts$/);
  });

  it("a worker that fails to load rejects pending and later calls at once, instead of leaving them waiting", async () => {
    const { port1 } = channel(); // nothing serves the other end: the worker's script never ran
    vi.stubGlobal("Worker", class { constructor() { return Object.assign(port1, { terminate() {} }); } });
    const { engine } = createEngineClient();
    const pending = engine.status().catch((e: unknown) => e);
    port1.dispatchEvent(new Event("error"));
    const err = await pending;
    expect(err).toBeInstanceOf(EngineError);
    expect(err).toMatchObject({ name: "EngineError", code: "worker_failed", message: "worker_failed" });
    await expect(engine.init({ getTurnstileToken: async () => "t" })).rejects.toThrow(/^worker_failed$/);
  });

  it("an error event after the worker has answered doesn't fail the engine", async () => {
    const { port1, port2 } = channel();
    Comlink.expose({ status: async () => ({ ready: true }) }, port2);
    vi.stubGlobal("Worker", class { constructor() { return Object.assign(port1, { terminate() {} }); } });
    const { engine } = createEngineClient();
    expect(await engine.status()).toEqual({ ready: true });
    port1.dispatchEvent(new Event("error"));
    expect(await engine.status()).toEqual({ ready: true });
  });

  it("names the worker without a scenario outside e2e builds", () => {
    expect(WORKER_NAME).toBe("dogear-engine");
    expect(workerName()).toBe("dogear-engine");
  });
});

/** A worker endpoint serving `api` the way worker.ts does, and the UI's EngineApi over it. */
function overChannel(api: EngineApi): EngineApi {
  const { port1, port2 } = channel();
  exposeEngine(api, port2);
  return asEngineApi(Comlink.wrap<EngineApi>(port1));
}

describe("asEngineApi and exposeEngine", () => {
  it("passes plain listeners and init's getTurnstileToken across as proxies", async () => {
    let stored: EngineListener | null = null;
    const stub = {
      async init(o: { getTurnstileToken: () => Promise<string> }) {
        return { ready: (await o.getTurnstileToken()) === "tok" };
      },
      async subscribe(l: EngineListener) {
        stored = l;
        return 7;
      },
      async unsubscribe() {},
    } as unknown as EngineApi;
    const engine = overChannel(stub);

    expect(await engine.init({ getTurnstileToken: async () => "tok" })).toEqual({ ready: true });
    const got = vi.fn();
    expect(await engine.subscribe(got)).toBe(7);
    await stored!({ type: "proxy", disabled: true });
    expect(got).toHaveBeenCalledWith({ type: "proxy", disabled: true });
  });

  it("releases a listener's proxy when it is unsubscribed", async () => {
    let stored: EngineListener | null = null;
    const unsubscribed: number[] = [];
    const stub = {
      async subscribe(l: EngineListener) {
        stored = l;
        return 3;
      },
      async unsubscribe(id: number) {
        unsubscribed.push(id);
      },
    } as unknown as EngineApi;
    const engine = overChannel(stub);
    const got = vi.fn();
    const id = await engine.subscribe(got);
    await engine.unsubscribe(id);
    expect(unsubscribed).toEqual([3]);
    // The worker's handle on the listener is gone: calling it throws instead of posting to a dead port.
    expect(() => stored!({ type: "data", topics: ["tbr"] })).toThrow(/released/);
    await settle();
    expect(got).not.toHaveBeenCalled();
  });

  it("is not a thenable, so it can be resolved from a promise as a value", async () => {
    const engine = overChannel({ status: async () => ({ ready: true }) } as unknown as EngineApi);
    expect((engine as unknown as { then?: unknown }).then).toBeUndefined();
    const resolved = await Promise.resolve(engine);
    expect(await resolved.status()).toEqual({ ready: true });
  });

  it("an error that isn't an engine error crosses as pipeline_error, never with its own text", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const engine = overChannel({
      deals: async () => {
        throw new TypeError("Cannot read properties of undefined (reading 'fake-secret-x')");
      },
      book: () => {
        throw new Error("SQLITE_CORRUPT: fake-secret-y");
      },
      status: async () => {
        throw Object.assign(new Error("busy"), { name: "EngineError" });
      },
    } as unknown as EngineApi);
    for (const call of [() => engine.deals({} as never), () => engine.book({ title: "t", authors: "a" }, { range: "90d" } as never)]) {
      const e = await call().catch((x: unknown) => x);
      expect(e).toBeInstanceOf(Error);
      expect((e as Error).name).toBe("EngineError");
      expect((e as Error).message).toBe("pipeline_error");
    }
    // An engine error passes through unchanged.
    await expect(engine.status()).rejects.toThrow(/^busy$/);
    expect(JSON.stringify(spy.mock.calls)).not.toMatch(/fake-secret/);
    expect(spy.mock.calls).toEqual([[{ op: "deals", code: "pipeline_error" }], [{ op: "book", code: "pipeline_error" }]]);
    spy.mockRestore();
  });

  it("runs the real engine over the channel: events, init, results and coded errors", async () => {
    const db = await openTestDatabase();
    const api = createEngine({
      openDb: async () => db,
      transport: () => new FakeTransport(scenarios.happy),
      fetchFx: async () => E2E_FX,
      now: () => Date.now(),
      sleep: () => Promise.resolve(),
      siteVersion: "9.9.9",
      tuning: { resumeSaveMs: 0, jobEventMinMs: 0 },
    });
    const engine = overChannel(api);

    // Before init: a coded EngineError crosses as an Error named EngineError.
    const before = await engine.about().catch((e: unknown) => e);
    expect(before).toBeInstanceOf(Error);
    expect((before as Error).name).toBe("EngineError");
    expect((before as Error).message.split(":")[0]).toBe("not_ready");

    const events: EngineEvent[] = [];
    await engine.subscribe((e) => {
      events.push(e);
    });
    const status = await engine.init({ getTurnstileToken: async () => "tok" });
    expect(status).toMatchObject({ ready: true, error: null });
    expect(await engine.about()).toMatchObject({ siteVersion: "9.9.9" });
    expect(await engine.getRunGate()).toMatchObject({ state: expect.any(String), retailers: expect.any(Array) });

    // A data event emitted in the worker reaches the plain listener.
    const settings = await engine.updateSettings({ onboarding: { status: "in_progress" } });
    expect(settings.onboarding.status).toBe("in_progress");
    await settle();
    expect(events).toContainEqual({ type: "data", topics: expect.arrayContaining(["settings"]) });

    // A refusal from inside a method crosses as a coded error too.
    const bad = await engine
      .updateSettings({ criteria: { ...settings.criteria, minDiscountPct: -5 } })
      .catch((e: unknown) => e);
    expect(bad).toBeInstanceOf(Error);
    expect((bad as Error).name).toBe("EngineError");
    expect((bad as Error).message.split(":")[0]).toBe("invalid_criteria");
    db.close();
  });
});
