import { describe, expect, it } from "vitest";
import type { Settings } from "../../core";
import type { Database } from "../../db";
import { T0, fixedClock, makeRunContext, makeServiceEnv, recordingEvents, recordingProgress, scriptedRunOp } from "./fakes";

// Neither helper touches the db when settings are passed, so these tests need no database.
const noDb = {} as Database;

describe("engine test fakes", () => {
  it("scriptedRunOp plays tokens, items and an outcome, per call", async () => {
    const run = scriptedRunOp({ "kobo.library": [{ tokens: [["kobo", { accessToken: "a" }]], items: [{ n: 1 }], checkpoints: ["c1"] },
                                                 { outcome: { ok: false, code: "auth_expired", retryable: false } }] });
    const seen: string[] = [];
    const h = { item: async () => { seen.push("item"); }, tokens: async () => { seen.push("tokens"); } };
    expect(await run({ op: "kobo.library", retailer: "kobo_ebook", args: {} }, h)).toMatchObject({ ok: true, items: 1, cursor: "c1" });
    expect(await run({ op: "kobo.library", retailer: "kobo_ebook", args: {} }, h)).toMatchObject({ ok: false, code: "auth_expired" });
    expect(seen).toEqual(["tokens", "item"]); expect(run.calls).toHaveLength(2);
  });
  it("scriptedRunOp repeats the last array entry, resolves functions per call and rejects unscripted ops", async () => {
    const run = scriptedRunOp({
      "chirp.search": [{ items: [{ n: 1 }] }, (call) => ({ items: [{ args: call.args }] })],
    });
    const progress: [number, number | null][] = [];
    const items: unknown[] = [];
    const h = { item: (d: Record<string, unknown>) => { items.push(d); }, progress: (d: number, t: number | null) => { progress.push([d, t]); } };
    await run({ op: "chirp.search", retailer: "chirp", args: {} }, h);
    await run({ op: "chirp.search", retailer: "chirp", args: { a: 1 } }, h);
    await run({ op: "chirp.search", retailer: "chirp", args: { a: 2 } }, h);
    expect(items).toEqual([{ n: 1 }, { args: { a: 1 } }, { args: { a: 2 } }]);
    expect(progress).toEqual([[1, null], [1, null], [1, null]]);
    expect(await run({ op: "kobo.search", retailer: "kobo_ebook", args: {} })).toEqual(
      { ok: false, code: "unknown_op", retryable: false, cursor: null, items: 0, warnings: [] });
  });
  it("scriptedRunOp returns a success by default that, like the proxy's done line, leaves state and retryAfterMs out", async () => {
    const out = await scriptedRunOp({ "system.ping": {} })({ op: "system.ping", retailer: null, args: {} });
    expect(out).toStrictEqual({ ok: true, cursor: null, items: 0, warnings: [] });
    expect(out).not.toHaveProperty("retryAfterMs");
    expect(await scriptedRunOp({ "system.ping": { outcome: { retryAfterMs: 0, state: null } } })({ op: "system.ping", retailer: null, args: {} }))
      .toStrictEqual({ ok: true, state: null, retryAfterMs: 0, cursor: null, items: 0, warnings: [] });
  });
  it("recording sinks merge progress and collect topics", () => {
    const p = recordingProgress();
    p.retailer("kindle", { phase: "prices", done: 1 }); p.retailer("kindle", { done: 2, note: "n" });
    expect(p.byRetailer.get("kindle")).toEqual({ phase: "prices", done: 2, note: "n" });
    const e = recordingEvents();
    e.data("prefs", "wishlist"); e.data("wishlist", "prices"); e.emit({ type: "proxy", disabled: true });
    expect(e.topics()).toEqual(["prefs", "wishlist", "prices"]);
    expect(e.events).toContainEqual({ type: "proxy", disabled: true });
  });
  it("fixedClock starts at T0 and advances", () => {
    const c = fixedClock(); c.advance(500);
    expect(c.now()).toBe(T0 + 500);
    expect(new Date(T0).toISOString()).toBe("2026-12-11T12:00:00.000Z");
  });
  it("scriptedRunOp keeps only the chosen variant's fields", async () => {
    const run = scriptedRunOp({ "system.ping": [{ outcome: { ok: false, code: "throttled", retryable: true } },
      { outcome: { ok: true, state: { more: false } } }, { outcome: { code: "auth_expired" } }] });
    const call = { op: "system.ping" as const, retailer: null, args: {} };
    expect(await run(call)).toStrictEqual({ ok: false, code: "throttled", retryable: true, cursor: null, items: 0, warnings: [] });
    expect(await run(call)).toStrictEqual({ ok: true, state: { more: false }, cursor: null, items: 0, warnings: [] });
    expect(await run(call)).toMatchObject({ ok: false, code: "auth_expired", retryable: false });
  });
  it("makeRunContext counts calls on its ledger, like production, and keeps the script's calls", async () => {
    const ctx = makeRunContext(noDb, { settings: {} as Settings, runOp: scriptedRunOp({ "kindle.price": {} }) });
    await ctx.runOp({ op: "kindle.price", retailer: "kindle", args: {} });
    expect(ctx.ledger.summary({ durationMs: 0, tbrCount: 0, dealsFound: 0 }).retailers.kindle?.proxyCalls).toBe(1);
    expect((ctx.runOp as ReturnType<typeof scriptedRunOp>).calls).toHaveLength(1);
  });
  it("makeServiceEnv's default sleep moves its default clock, so deadline loops end", async () => {
    const env = makeServiceEnv(noDb);
    expect(env.now()).toBe(T0);
    let polls = 0;
    while (env.now() < T0 + 600_000) { polls++; await env.sleep(5_000); }
    expect(polls).toBe(120);
    const ac = new AbortController(); ac.abort();
    await env.sleep(1_000, ac.signal); expect(env.now()).toBe(T0 + 600_000);
  });
});
