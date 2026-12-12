// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { FX_REFRESH_MS } from "../core";
import { openTestDatabase } from "../db/testing/testDb";
import type { Database } from "../db";
import { refreshFx } from "./fx";
import { T0 } from "./testing/fakes";

describe("refreshFx", () => {
  it("fetches only when stale and keeps old rates on failure", async () => {
    const db = await openTestDatabase(); const fetchFx = vi.fn(async () => ({ date: "2026-12-10", perEur: { USD: 1.05 } }));
    expect(await refreshFx({ db, fetchFx, now: T0 })).toMatchObject({ refreshed: true, ratesDate: "2026-12-10" });
    expect(await refreshFx({ db, fetchFx, now: T0 + FX_REFRESH_MS - 1 })).toMatchObject({ refreshed: false });
    expect(fetchFx).toHaveBeenCalledTimes(1);
    expect(await refreshFx({ db, fetchFx, now: T0 + 1, force: true })).toMatchObject({ refreshed: true });
    expect(fetchFx).toHaveBeenCalledTimes(2);
    const failing = vi.fn(async () => { throw new Error("offline"); });
    expect(await refreshFx({ db, fetchFx: failing, now: T0 + FX_REFRESH_MS + 1 })).toEqual({ refreshed: false, ratesDate: "2026-12-10", error: "fx_unavailable" });
  });
});

describe("refreshFx and cancellation", () => {
  it("hands the fetch the signal, and stops waiting the moment it aborts, even for a fetch that ignores it", async () => {
    const db = await openTestDatabase();
    const ac = new AbortController();
    let seen: AbortSignal | undefined;
    const stalled = vi.fn((signal?: AbortSignal) => { seen = signal; return new Promise<never>(() => {}); });
    const pending = refreshFx({ db, fetchFx: stalled, now: T0, signal: ac.signal });
    await Promise.resolve();
    expect(seen).toBe(ac.signal);
    ac.abort();
    expect(await pending).toEqual({ refreshed: false, ratesDate: null, error: "fx_unavailable" });
  });
});

describe("refreshFx with an in-memory fx repo", () => {
  it("fetches only when stale and keeps old rates on failure", async () => {
    let stored: { set: { date: string; perEur: Record<string, number> }; at: number } | null = null;
    const db = { fx: {
      upsert: (set: { date: string; perEur: Record<string, number> }, at: number) => { stored = { set, at }; },
      latest: () => stored?.set ?? null,
      lastFetchedAt: () => stored?.at ?? null,
    } } as unknown as Database;
    const fetchFx = vi.fn(async () => ({ date: "2026-12-10", perEur: { USD: 1.05 } }));
    expect(await refreshFx({ db, fetchFx, now: T0 })).toMatchObject({ refreshed: true, ratesDate: "2026-12-10" });
    expect(await refreshFx({ db, fetchFx, now: T0 + FX_REFRESH_MS - 1 })).toMatchObject({ refreshed: false });
    expect(fetchFx).toHaveBeenCalledTimes(1);
    expect(await refreshFx({ db, fetchFx, now: T0 + 1, force: true })).toMatchObject({ refreshed: true });
    const failing = vi.fn(async () => { throw new Error("offline"); });
    expect(await refreshFx({ db, fetchFx: failing, now: T0 + FX_REFRESH_MS + 1 })).toEqual({ refreshed: false, ratesDate: "2026-12-10", error: "fx_unavailable" });
  });
});
