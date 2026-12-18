// @vitest-environment node
import { beforeEach, expect, it } from "vitest";
import { KINDLE_PACING } from "../core";
import { openTestDatabase } from "../db/testing/testDb";
import { FAKE_TOKENS, FakeTransport, line } from "../transport/fakeTransport";
import { PRICE_OP } from "./ops/catalog";
import { createOpRunner } from "./ops/consume";
import type { OpCall, OpErrorCode, OpOutcome, RunOp } from "./ops/types";
import { createScheduler, createVisibility, MAX_OP_RETRIES } from "./scheduler";

const ok = (o: Partial<OpOutcome> = {}): OpOutcome => ({ ok: true, state: null, retryAfterMs: null, cursor: null, items: 0, warnings: [], ...o } as OpOutcome);
const fail = (code: OpErrorCode, retryable: boolean, cursor: string | null = null): OpOutcome => ({ ok: false, code, retryable, cursor, items: 0, warnings: [] });
function controlled() {   // each call parks until released
  const pending: { call: OpCall; resolve(o: OpOutcome): void }[] = [];
  const runOp: RunOp = (call) => new Promise((resolve) => pending.push({ call, resolve }));
  return { runOp, pending };
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const sleeps: number[] = []; const sleep = async (ms: number) => { sleeps.push(ms); };
beforeEach(() => { sleeps.length = 0; });

it("caps two per retailer and four overall", async () => {
  const c = controlled(); const s = createScheduler(c.runOp, { sleep, now: () => 0, visibility: createVisibility(() => 0) });
  for (const r of ["chirp", "chirp", "chirp", "librofm", "librofm", "kobo_ebook"] as const) void s({ op: PRICE_OP[r], retailer: r, args: {} });
  await flush();
  expect(c.pending.map((p) => p.call.retailer)).toEqual(["chirp", "chirp", "librofm", "librofm"]);
  // Releasing a librofm slot: the third chirp is still lane-capped, so the kobo call behind it starts.
  c.pending[2].resolve(ok()); await flush();
  expect(c.pending.map((p) => p.call.retailer)).toContain("kobo_ebook");
});
it("hands a freed slot to the oldest eligible call", async () => {
  const c = controlled(); const s = createScheduler(c.runOp, { sleep, now: () => 0, visibility: createVisibility(() => 0) });
  for (const r of ["chirp", "chirp", "chirp", "librofm", "librofm", "kobo_ebook"] as const) void s({ op: PRICE_OP[r], retailer: r, args: {} });
  await flush();
  c.pending[0].resolve(ok()); await flush();
  expect(c.pending.map((p) => p.call.retailer)).toEqual(["chirp", "chirp", "librofm", "librofm", "chirp"]);
});
it("never runs two kobo ops at once", async () => {
  const c = controlled(); const s = createScheduler(c.runOp, { sleep, now: () => 0, visibility: createVisibility(() => 0) });
  void s({ op: "kobo.search", retailer: "kobo_ebook", args: {} }); void s({ op: "kobo.search", retailer: "kobo_audiobook", args: {} });
  await flush(); expect(c.pending).toHaveLength(1);
});
it("starts nothing while hidden", async () => {
  const c = controlled(); const v = createVisibility(() => 0); v.set(false);
  const s = createScheduler(c.runOp, { sleep, now: () => 0, visibility: v });
  void s({ op: "chirp.search", retailer: "chirp", args: {} }); await flush(); expect(c.pending).toHaveLength(0);
  v.set(true); await flush(); expect(c.pending).toHaveLength(1);
});
it("retries a retryable failure from its cursor once visible", async () => {
  const calls: OpCall[] = []; const v = createVisibility(() => 0);
  const s = createScheduler(async (call) => { calls.push(call); if (calls.length === 1) { v.set(false); return fail("upstream_error", true, "c3"); } return ok(); },
    { sleep, now: () => 0, visibility: v });
  const p = s({ op: "chirp.search", retailer: "chirp", args: {} }); await flush();
  expect(calls).toHaveLength(1); v.set(true);
  expect(await p).toMatchObject({ ok: true }); expect(calls[1].cursor).toBe("c3");
});
it("gives up after MAX_OP_RETRIES and never retries rate_limited", async () => {
  let n = 0; const s = createScheduler(async () => { n++; return fail("upstream_error", true); }, { sleep, now: () => 0, visibility: createVisibility(() => 0) });
  expect(await s({ op: "chirp.search", retailer: "chirp", args: {} })).toMatchObject({ code: "upstream_error" }); expect(n).toBe(1 + MAX_OP_RETRIES);
  expect(sleeps).toEqual([1000, 2000]);
  n = 0; const r = createScheduler(async () => { n++; return fail("rate_limited", true); }, { sleep, now: () => 0, visibility: createVisibility(() => 0) });
  await r({ op: "chirp.search", retailer: "chirp", args: {} }); expect(n).toBe(1);
});
it("Kindle backs off 500→1000→2000→4000 on throttling, then gives up for the run", async () => {
  let n = 0; let t = 0; const s = createScheduler(async () => { n++; return fail("throttled", true); },
    { sleep: async (ms) => { sleeps.push(ms); t += ms; }, now: () => t, visibility: createVisibility(() => t) });
  expect(await s({ op: "kindle.price", retailer: "kindle", args: {} })).toMatchObject({ code: "throttled" });
  expect(n).toBe(KINDLE_PACING.attempts);
  expect(sleeps.filter((ms) => ms > 0)).toEqual([500, 1000, 2000]);
  expect(await s({ op: "kindle.price", retailer: "kindle", args: {} })).toMatchObject({ code: "throttled", retryable: false });
  expect(n).toBe(KINDLE_PACING.attempts);
});
it("honours done.retryAfterMs before the next Kindle op", async () => {
  let t = 0; const s = createScheduler(async () => ok({ retryAfterMs: 3000 }),
    { sleep: async (ms) => { sleeps.push(ms); t += ms; }, now: () => t, visibility: createVisibility(() => t) });
  await s({ op: "kindle.price", retailer: "kindle", args: {} }); await s({ op: "kindle.price", retailer: "kindle", args: {} });
  expect(sleeps.at(-1)).toBe(3000);
});
it("keeps the Kindle pacing after a success whose outcome has no retryAfterMs at all", async () => {
  let t = 0; const s = createScheduler(async () => ({ ok: true, cursor: null, items: 0, warnings: [] }) as unknown as OpOutcome,
    { sleep: async (ms) => { sleeps.push(ms); t += ms; }, now: () => t, visibility: createVisibility(() => t) });
  await s({ op: "kindle.price", retailer: "kindle", args: {} }); await s({ op: "kindle.price", retailer: "kindle", args: {} });
  expect(sleeps).toEqual([KINDLE_PACING.startMs]);
});
it("keeps the Kindle pacing between consecutive ops through the real op runner, when done carries no retryAfterMs", async () => {
  const db = await openTestDatabase();
  await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon);
  const transport = new FakeTransport({ "kindle.price": () => [line.done()] });
  let t = 0;
  const s = createScheduler(createOpRunner({ transport, db, locale: () => "us" }),
    { sleep: async (ms) => { sleeps.push(ms); t += ms; }, now: () => t, visibility: createVisibility(() => t) });
  expect(await s({ op: "kindle.price", retailer: "kindle", args: {} })).toMatchObject({ ok: true, retryAfterMs: null });
  await s({ op: "kindle.price", retailer: "kindle", args: {} });
  expect(transport.calls).toHaveLength(2);
  expect(sleeps).toEqual([KINDLE_PACING.startMs]);
});
it("Audible backs off but never gives up", async () => {
  let n = 0; const s = createScheduler(async () => (++n <= KINDLE_PACING.attempts ? fail("throttled", true) : ok()), { sleep, now: () => 0, visibility: createVisibility(() => 0) });
  await s({ op: "audible.search", retailer: "audible", args: {} });
  expect(await s({ op: "audible.search", retailer: "audible", args: {} })).toMatchObject({ ok: true });
});
it("aborts a queued call without running it", async () => {
  const c = controlled(); const s = createScheduler(c.runOp, { sleep, now: () => 0, visibility: createVisibility(() => 0) });
  void s({ op: "kobo.search", retailer: "kobo_ebook", args: {} });
  const ac = new AbortController();
  const p = s({ op: "kobo.search", retailer: "kobo_audiobook", args: {}, signal: ac.signal });
  await flush(); ac.abort();
  expect(await p).toMatchObject({ ok: false, code: "aborted", retryable: false });
  c.pending[0].resolve(ok()); await flush();
  expect(c.pending).toHaveLength(1);
});
it("the Kindle call that gives up is itself non-retryable", async () => {
  const s = createScheduler(async () => fail("throttled", true), { sleep, now: () => 0, visibility: createVisibility(() => 0) });
  expect(await s({ op: "kindle.price", retailer: "kindle", args: {} })).toMatchObject({ code: "throttled", retryable: false });
});
it("propagates runOp errors, and reports aborted only when the signal aborted", async () => {
  const s = createScheduler(async () => { throw new Error("boom"); }, { sleep, now: () => 0, visibility: createVisibility(() => 0) });
  await expect(s({ op: "chirp.search", retailer: "chirp", args: {} })).rejects.toThrow("boom");
  const ac = new AbortController();
  const a = createScheduler(async () => { ac.abort(); throw new Error("x"); }, { sleep, now: () => 0, visibility: createVisibility(() => 0) });
  expect(await a({ op: "chirp.search", retailer: "chirp", args: {}, signal: ac.signal })).toMatchObject({ code: "aborted" });
});
