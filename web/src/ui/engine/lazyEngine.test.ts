import { describe, expect, it, vi } from "vitest";
import type { EngineApi } from "../../engine/api";
import { lazyEngine } from "./lazyEngine";

describe("lazyEngine", () => {
  it("loads the engine on the first call only, and forwards every call", async () => {
    const real = { getSettings: vi.fn(async () => ({ region: "us" })), setVisible: vi.fn(async (v: boolean) => v) };
    const load = vi.fn(async () => real as unknown as EngineApi);
    const engine = lazyEngine(load);
    expect(load).not.toHaveBeenCalled();
    await expect(engine.getSettings()).resolves.toEqual({ region: "us" });
    await engine.setVisible(false);
    expect(real.setVisible).toHaveBeenCalledWith(false);
    expect(load).toHaveBeenCalledTimes(1);
    expect(engine.getSettings).toBe(engine.getSettings);
  });

  it("is not a promise itself, so it can be resolved or awaited as a value", async () => {
    const engine = lazyEngine(async () => ({}) as EngineApi);
    expect((engine as unknown as { then?: unknown }).then).toBeUndefined();
    await expect(Promise.resolve(engine)).resolves.toBe(engine);
  });

  it("rejects every call when the engine can't load", async () => {
    const engine = lazyEngine(() => Promise.reject(new Error("offline")));
    await expect(engine.init({ getTurnstileToken: async () => "" } as never)).rejects.toThrow("offline");
  });
});
