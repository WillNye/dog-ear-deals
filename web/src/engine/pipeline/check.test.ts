// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import type { RetailerCode, RunStatus } from "../../core";
import type { Database } from "../../db";
import { openTestDatabase } from "../../db/testing/testDb";
import { E2E_FX, scenarios } from "../../transport/fakeScenarios";
import { FAKE_TOKENS, FakeTransport, line, type FakeRoute } from "../../transport/fakeTransport";
import type { OpRequest } from "../../schema/generated";
import type { EngineEvent } from "../api";
import { JobRunner } from "../jobs";
import { createOpRunner } from "../ops/consume";
import type { RunOp } from "../ops/types";
import { createEventBus } from "../progress";
import { createScheduler, createVisibility } from "../scheduler";
import { fixedClock, seedTbr, T0 } from "../testing/fakes";
import { runCheck, type CheckEnv } from "./check";
import { newRunState, type CheckPhase } from "./context";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function setup(routes: Record<string, FakeRoute> = scenarios.happy, tracked: RetailerCode[] = ["audible", "kindle", "chirp", "kobo_ebook"],
  o: { env?: Partial<CheckEnv>; wrap?: (inner: RunOp, t: { db: Database; clock: ReturnType<typeof fixedClock>; runId: () => number }) => RunOp } = {}) {
  const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: tracked } });
  await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon); await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
  seedTbr(db, [{ title: "The Lantern Keeper", authors: "Mara Quill" }, { title: "Salt Road", authors: "Ines Varga" }]);
  const transport = new FakeTransport(routes); const bus = createEventBus({ minJobMs: 0 }); const jobs = new JobRunner({ bus });
  const events: EngineEvent[] = []; bus.subscribe((e) => { events.push(e); });
  const run = db.runs.start(clock.now()); let status: RunStatus | undefined;
  const opRunner = createOpRunner({ transport, db, locale: () => "us" });
  const runOp = o.wrap ? o.wrap(opRunner, { db, clock, runId: () => run.id }) : opRunner;
  const schedule = (r: RunOp) => createScheduler(r, { sleep: async () => {}, now: clock.now, visibility: createVisibility(clock.now) });
  const h = jobs.start({ kind: "check", runId: run.id, startedAt: clock.now(), retailers: tracked }, async (job) => {
    status = await runCheck({ db, runOp, schedule, now: clock.now, fetchFx: async () => E2E_FX, job, resumeSaveMs: 0, ...o.env },
      { runId: run.id, state: newRunState(job.id, []), startedAt: clock.now() });
  })!;
  return { db, transport, h, run, jobs, bus, events, clock, status: async () => { await h.done; return status; } };
}

const keysOf = (req: OpRequest) => ((req.args as { books?: { key: string }[] }).books ?? []).map((b) => b.key);
/** Every book priced at 25% of list: a deal under the default criteria. */
const dealRoute = (retailer: RetailerCode, format: "audiobook" | "ebook"): FakeRoute => (req) => [
  ...keysOf(req).map((key) => line.item({ key, retailer, format, status: "priced", reason: null, currency: "USD",
    listPrice: 2000, currentPrice: 500, altPrice: null, plusCatalog: null, imageUrl: null, productUrl: `https://example.com/${key}` })),
  line.done(),
];

it("runs every phase in order and succeeds", async () => {
  const s = await setup(); expect(await s.status()).toBe("succeeded");
  const ops = s.transport.calls.map((c) => c.req.op);
  expect(ops.indexOf("audible.library")).toBeLessThan(ops.indexOf("kindle.findAsins"));
  expect(ops.indexOf("kindle.findAsins")).toBeLessThan(ops.indexOf("kindle.price"));
  expect(ops).not.toContain("chirp.library");                        // chirp is anonymous: priced, no library
  const done = s.db.runs.get(s.run.id)!;
  // Chirp tracked without a sign-in has its own code, so the UI can offer to connect it (a signed-in Chirp whose
  // library failed warns ownership_unknown instead, and is offered nothing).
  expect(done.summary?.warnings.map((w) => w.code)).toContain("chirp_anonymous");
  expect(done.summary?.warnings.map((w) => w.code)).not.toContain("ownership_unknown");
  expect(done.summary?.proxyCalls).toBe(s.transport.calls.length);
  expect(s.h.tracker.snapshot().status).toBe("succeeded");
});

it("cancel records cancelled and writes no observations", async () => {
  const s = await setup({ ...scenarios.happy, "chirp.search": () => [{ hang: true }] });
  await vi.waitFor(() => expect(s.transport.calls.some((c) => c.req.op === "chirp.search")).toBe(true));
  await s.jobs.cancel(); expect(await s.status()).toBe("cancelled");
  expect(s.db.prices.active({ includeInternal: true }).size).toBe(0);
  expect(s.db.runs.get(s.run.id)).toMatchObject({ status: "cancelled", error: null });
});

it("an interrupted cancel records error interrupted", async () => {
  const s = await setup({ ...scenarios.happy, "chirp.search": () => [{ hang: true }] });
  await vi.waitFor(() => expect(s.transport.calls.some((c) => c.req.op === "chirp.search")).toBe(true));
  await s.jobs.cancel("interrupted"); expect(await s.status()).toBe("cancelled");
  expect(s.db.runs.get(s.run.id)).toMatchObject({ status: "cancelled", error: "interrupted" });
});

it("disabled fails the run with error disabled", async () => {
  const s = await setup(scenarios.disabled); expect(await s.status()).toBe("failed");
  expect(s.db.runs.get(s.run.id)).toMatchObject({ error: "disabled" });
  expect(s.h.tracker.snapshot()).toMatchObject({ status: "failed", summary: { proxyCalls: s.transport.calls.length } });
  expect(s.transport.calls.map((c) => c.req.op).every((op) => op.endsWith(".library"))).toBe(true); // nothing after the first phase
  // One run-level `paused` warning: the screens say checks are paused, not that the check broke.
  const paused = s.h.tracker.snapshot().warnings.filter((w) => w.code === "paused");
  expect(paused).toEqual([expect.objectContaining({ retailer: null, message: "Checks are paused for now. Your list is saved." })]);
  expect(s.db.runs.get(s.run.id)?.summary?.warnings.map((w) => w.code)).toContain("paused");
});

it("resumed state skips finished phases", async () => {
  const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp"] } });
  seedTbr(db, [{ title: "Salt Road", authors: "Ines Varga" }]); const run = db.runs.start(T0);
  const transport = new FakeTransport(scenarios.happy); const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) });
  const state = { ...newRunState("j", []), phasesDone: ["libraries", "wishlists", "tbr", "enrich"] as CheckPhase[] };
  const h = jobs.start({ kind: "check", runId: run.id, startedAt: T0, retailers: ["chirp"] }, (job) =>
    runCheck({ db, runOp: createOpRunner({ transport, db, locale: () => "us" }), schedule: (r) => r, now: clock.now, fetchFx: async () => E2E_FX, job, resumeSaveMs: 0 },
      { runId: run.id, state, startedAt: T0 }).then(() => {}))!;
  await h.done; expect(transport.calls.map((c) => c.req.op)).toEqual(["chirp.search"]);
  expect(JSON.parse(db.runs.get(run.id)!.resume ?? "null")).toBeNull();
});

it("a resumed run keeps the stored summary's warnings and calls, and shows them on the job", async () => {
  const s0 = await setup();
  await s0.status();
  const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp"] } });
  seedTbr(db, [{ title: "Salt Road", authors: "Ines Varga" }]); const run = db.runs.start(T0);
  const stored = { ...s0.db.runs.get(s0.run.id)!.summary!, retailers: {}, proxyCalls: 3 };
  db.runs.saveProgress(run.id, { summary: stored, resume: null }, T0);
  const transport = new FakeTransport(scenarios.happy); const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) });
  const state = { ...newRunState("j", []), phasesDone: ["libraries", "wishlists", "tbr", "enrich"] as CheckPhase[] };
  const h = jobs.start({ kind: "check", runId: run.id, startedAt: T0, retailers: ["chirp"] }, (job) =>
    runCheck({ db, runOp: createOpRunner({ transport, db, locale: () => "us" }), schedule: (r) => r, now: clock.now, fetchFx: async () => E2E_FX, job, resumeSaveMs: 0 },
      { runId: run.id, state, startedAt: T0 }).then(() => {}))!;
  await h.done;
  const summary = db.runs.get(run.id)!.summary!;
  expect(summary.proxyCalls).toBe(3 + transport.calls.length);
  expect(h.tracker.snapshot().warnings.map((w) => w.code)).toEqual(summary.warnings.map((w) => w.code));
  expect(summary.warnings.map((w) => w.code)).toContain("chirp_anonymous");
});

it("an expired Chirp sign-in still prices Chirp and warns once to reconnect", async () => {
  const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp"] } });
  await db.connections.saveTokens("chirp", FAKE_TOKENS.chirp); db.connections.setState("chirp", "expired");
  seedTbr(db, [{ title: "Salt Road", authors: "Ines Varga" }]); const run = db.runs.start(T0);
  const transport = new FakeTransport(scenarios.happy); const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) });
  let status: RunStatus | undefined;
  const h = jobs.start({ kind: "check", runId: run.id, startedAt: T0, retailers: ["chirp"] }, async (job) => {
    status = await runCheck({ db, runOp: createOpRunner({ transport, db, locale: () => "us" }), schedule: (r) => r, now: clock.now,
      fetchFx: async () => E2E_FX, job, resumeSaveMs: 0 }, { runId: run.id, state: newRunState(job.id, []), startedAt: T0 });
  })!;
  await h.done;
  expect(status).toBe("succeeded");
  const ops = transport.calls.map((c) => c.req.op);
  expect(ops).toContain("chirp.search"); expect(ops).not.toContain("chirp.library"); expect(ops).not.toContain("chirp.wishlist");
  const warnings = db.runs.get(run.id)!.summary!.warnings;
  expect(warnings.filter((w) => w.code === "chirp_signin_expired")).toEqual([
    expect.objectContaining({ retailer: "chirp", message: "Chirp sign-in expired. Prices are still checked; reconnect to hide books you already own." }),
  ]);
  expect(warnings.map((w) => w.code)).not.toContain("ownership_unknown");
  expect(warnings.map((w) => w.code)).not.toContain("chirp_anonymous");
});

it("a Chirp sign-in found expired by the library step skips Chirp's wishlist but still prices Chirp", async () => {
  const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp"] } });
  await db.connections.saveTokens("chirp", FAKE_TOKENS.chirp);
  seedTbr(db, [{ title: "Salt Road", authors: "Ines Varga" }]); const run = db.runs.start(T0);
  const transport = new FakeTransport({ ...scenarios.happy, "chirp.library": () => [line.error("auth_expired")] });
  const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) });
  const h = jobs.start({ kind: "check", runId: run.id, startedAt: T0, retailers: ["chirp"] }, (job) =>
    runCheck({ db, runOp: createOpRunner({ transport, db, locale: () => "us" }), schedule: (r) => r, now: clock.now, fetchFx: async () => E2E_FX, job, resumeSaveMs: 0 },
      { runId: run.id, state: newRunState(job.id, []), startedAt: T0 }).then(() => {}))!;
  await h.done;
  const ops = transport.calls.map((c) => c.req.op);
  expect(ops).toContain("chirp.library"); expect(ops).not.toContain("chirp.wishlist"); expect(ops).toContain("chirp.search");
  expect(db.runs.get(run.id)).toMatchObject({ status: "succeeded" });
});

it("skipped and unconnected retailers are recorded as skipped and never called", async () => {
  const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp", "kobo_ebook", "librofm"] } });
  await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
  seedTbr(db, [{ title: "Salt Road", authors: "Ines Varga" }]); const run = db.runs.start(T0);
  const transport = new FakeTransport(scenarios.happy); const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) });
  const h = jobs.start({ kind: "check", runId: run.id, startedAt: T0, retailers: ["chirp", "librofm", "kobo_ebook"] }, (job) =>
    runCheck({ db, runOp: createOpRunner({ transport, db, locale: () => "us" }), schedule: (r) => r, now: clock.now, fetchFx: async () => E2E_FX, job, resumeSaveMs: 0 },
      { runId: run.id, state: newRunState(job.id, ["kobo_ebook"]), startedAt: T0 }).then(() => {}))!;
  await h.done;
  expect(transport.calls.map((c) => c.req.op).filter((op) => op.startsWith("kobo") || op.startsWith("librofm"))).toEqual([]);
  const summary = db.runs.get(run.id)!.summary!;
  expect(summary.retailers.kobo_ebook).toMatchObject({ status: "skipped", skipReason: "user_skipped" });
  expect(summary.retailers.librofm).toMatchObject({ status: "skipped", skipReason: "not_connected" });
  expect(h.tracker.snapshot().retailers.filter((r) => r.phase === "skipped").map((r) => r.retailer)).toEqual(["librofm", "kobo_ebook"]);
});

it("emits each store's deals as soon as its pricing finishes, and finishes right after the final deals", async () => {
  let dealSeen!: () => void; const firstDeal = new Promise<void>((r) => { dealSeen = r; });
  const routes = {
    ...scenarios.happy,
    "chirp.search": dealRoute("chirp", "audiobook"),
    // Kobo answers only once Chirp's deals are out: a check that holds deals to the end never finishes.
    "kobo.search": async (req: OpRequest) => { await firstDeal; return dealRoute("kobo_ebook", "ebook")(req, 0); },
  };
  const s = await setup(routes, ["chirp", "kobo_ebook"]);
  s.bus.subscribe((e) => { if (e.type === "deal") dealSeen(); });
  expect(await s.status()).toBe("succeeded");
  const kinds = s.events.map((e) => (e.type === "job" ? `job:${e.job.status}` : e.type === "deal" ? `deal:${e.deal.best.observation.retailer}` : e.type));
  const firstChirp = kinds.indexOf("deal:chirp");
  const koboCalled = s.transport.calls.findIndex((c) => c.req.op === "kobo.search");
  expect(firstChirp).toBeGreaterThanOrEqual(0); expect(koboCalled).toBeGreaterThanOrEqual(0);
  // The last deal event comes right before the terminal snapshot, with no snapshot in between.
  const terminal = kinds.indexOf("job:succeeded");
  expect(kinds.slice(kinds.lastIndexOf(kinds.filter((k) => k.startsWith("deal:")).at(-1)!) + 1, terminal).filter((k) => k.startsWith("job:"))).toEqual([]);
  // Counts are per book and format: a card sent again (provisional, then written) is counted once.
  const snap = s.h.tracker.snapshot();
  const written = s.db.views.offersForRun(s.run.id);
  expect(written.length).toBeGreaterThan(0);
  expect(snap.dealsFound).toBe(written.length);
  expect(snap.summary?.dealsFound).toBe(written.length);
  expect(snap.retailers.find((r) => r.retailer === "chirp")).toMatchObject({ phase: "done" });
});

it("a check cancelled after a store's deals went out ends with no deals: nothing was written", async () => {
  const routes = { ...scenarios.happy, "chirp.search": dealRoute("chirp", "audiobook"), "kobo.search": () => [{ hang: true } as const] };
  const s = await setup(routes, ["chirp", "kobo_ebook"]);
  await vi.waitFor(() => expect(s.events.some((e) => e.type === "deal")).toBe(true));
  expect(s.h.tracker.snapshot().dealsFound).toBeGreaterThan(0);
  await vi.waitFor(() => expect(s.transport.calls.some((c) => c.req.op === "kobo.search")).toBe(true));
  await s.jobs.cancel(); expect(await s.status()).toBe("cancelled");
  const snap = s.h.tracker.snapshot();
  expect(snap).toMatchObject({ status: "cancelled", dealsFound: 0, summary: { dealsFound: 0 } });
  expect(snap.retailers.every((r) => r.deals === 0)).toBe(true);
  expect(s.db.prices.active({ includeInternal: true }).size).toBe(0);
});

it("a failed check also drops the deals it sent", async () => {
  const routes = { ...scenarios.happy, "chirp.search": dealRoute("chirp", "audiobook"),
    "kobo.search": async () => { await vi.waitFor(() => expect(s.events.some((e) => e.type === "deal")).toBe(true)); return [line.error("disabled")]; } };
  const s = await setup(routes, ["chirp", "kobo_ebook"]);
  expect(await s.status()).toBe("failed");
  expect(s.h.tracker.snapshot()).toMatchObject({ dealsFound: 0, summary: { dealsFound: 0 } });
});

it("when finishing the run itself fails, it logs once and still records the run as failed", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const s = await setup(scenarios.happy, ["chirp"]);
  vi.spyOn(s.db.maintenance, "rebuildTbr").mockImplementation(() => { throw new Error("boom"); });
  vi.spyOn(s.db.maintenance, "housekeeping").mockImplementation(() => { throw new Error("boom again"); });
  expect(await s.status()).toBe("failed");
  expect(log.mock.calls).toEqual([[{ op: "check", code: "pipeline_error" }]]);
  expect(s.db.runs.get(s.run.id)).toMatchObject({ status: "failed", error: "pipeline_error" });
  expect(s.h.tracker.snapshot().status).toBe("failed");
});

it("a check whose data was replaced mid-run writes nothing more and ends without a run write", async () => {
  let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
  const routes = { ...scenarios.happy, "chirp.search": async (req: OpRequest) => { await gate; return dealRoute("chirp", "audiobook")(req, 0); } };
  const s = await setup(routes, ["chirp"]);
  await vi.waitFor(() => expect(s.transport.calls.some((c) => c.req.op === "chirp.search")).toBe(true));
  await s.db.maintenance.deleteAll();
  release();
  expect(await s.status()).toBe("cancelled");
  expect(s.db.prices.active({ includeInternal: true }).size).toBe(0);
  expect(s.db.runs.list({ offset: 0, limit: 5 }).total).toBe(0);
  expect(s.h.tracker.snapshot().status).toBe("cancelled");
});

it("warns when exchange rates can't be refreshed, naming the rates in use", async () => {
  const s = await setup(scenarios.happy, ["chirp"], { env: { fetchFx: async () => { throw new Error("offline"); } } });
  await s.status();
  expect(s.db.runs.get(s.run.id)!.summary!.warnings).toContainEqual(expect.objectContaining({
    code: "fx_unavailable", retailer: null, message: "Exchange rates couldn't be updated; prices in other currencies aren't converted",
  }));
  // With stored rates, the warning names their date.
  const clock = fixedClock(T0); const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp"] } });
  db.fx.upsert({ date: "2026-12-01", perEur: { USD: 1.1 } }, T0 - 3 * 86_400_000);
  seedTbr(db, [{ title: "Salt Road", authors: "Ines Varga" }]); const run = db.runs.start(T0);
  const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) });
  const h = jobs.start({ kind: "check", runId: run.id, startedAt: T0, retailers: ["chirp"] }, (job) =>
    runCheck({ db, runOp: createOpRunner({ transport: new FakeTransport(scenarios.happy), db, locale: () => "us" }), schedule: (r) => r, now: clock.now,
      fetchFx: async () => { throw new Error("offline"); }, job, resumeSaveMs: 0 }, { runId: run.id, state: newRunState(job.id, []), startedAt: T0 }).then(() => {}))!;
  await h.done;
  expect(db.runs.get(run.id)!.summary!.warnings).toContainEqual(expect.objectContaining({
    code: "fx_unavailable", message: "Exchange rates couldn't be updated; using rates from 2026-12-01",
  }));
});

it("an unexpected error fails the run with pipeline_error and logs only the code", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const s = await setup(scenarios.happy, ["chirp"]);
  vi.spyOn(s.db.maintenance, "rebuildTbr").mockImplementation(() => { throw new Error("secret row data"); });
  expect(await s.status()).toBe("failed");
  expect(s.db.runs.get(s.run.id)).toMatchObject({ status: "failed", error: "pipeline_error" });
  expect(log.mock.calls).toEqual([[{ op: "check", code: "pipeline_error" }]]);
  expect(s.h.tracker.snapshot().status).toBe("failed");
});

it("never saves resume state after the run ends, even with a save pending when it was cancelled", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const s = await setup({ ...scenarios.happy, "kobo.search": () => [{ hang: true }] }, ["chirp", "kobo_ebook"], { env: { resumeSaveMs: 60_000 } });
  const save = vi.spyOn(s.db.runs, "saveProgress");
  await vi.waitFor(() => expect(s.h.tracker.snapshot().retailers.find((r) => r.retailer === "chirp")?.phase).toBe("done"));
  await s.jobs.cancel(); expect(await s.status()).toBe("cancelled");
  const after = save.mock.calls.length;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(save.mock.calls.length).toBe(after);
  expect(s.db.runs.get(s.run.id)).toMatchObject({ status: "cancelled" });
});

it("keeps the run's last-updated time fresh while a library, wishlist or matching op runs, not only between phases", async () => {
  const seen: Partial<Record<string, number>> = {};
  const s = await setup(scenarios.happy, ["audible", "kindle", "chirp", "kobo_ebook"], {
    wrap: (inner, t) => async (call, h) => {
      if (!["audible.library", "audible.wishlist", "kindle.findAsins"].includes(call.op)) return inner(call, h);
      // A long op: twenty minutes pass before its items arrive. Each item it delivers counts as the run being alive.
      t.clock.advance(20 * 60_000);
      const out = await inner(call, h);
      seen[call.op] = t.db.runs.get(t.runId())!.updatedAt - t.clock.now();
      return out;
    },
  });
  expect(await s.status()).toBe("succeeded");
  expect(seen).toEqual({ "audible.library": 0, "audible.wishlist": 0, "kindle.findAsins": 0 });
});

it("a token update that can't be stored is a run warning for that store, not a failed check", async () => {
  // Kobo rotates its refresh token during the library sync, and the new one can't be stored.
  const routes: Record<string, FakeRoute> = { ...scenarios.happy,
    "kobo.library": async (req, i) => [line.tokens("kobo", { refreshToken: "fake-secret-rotated" }), ...await scenarios.happy["kobo.library"](req, i)] };
  const s = await setup(routes, ["audible", "kindle", "chirp", "kobo_ebook"], {
    wrap: (inner, t) => {
      vi.spyOn(t.db.connections, "mergeTokens").mockRejectedValue(new Error("SQLITE_FULL"));
      return inner;
    },
  });
  expect(await s.status()).toBe("succeeded");
  const run = s.db.runs.get(s.run.id)!;
  expect(run.error).toBeNull();
  const warnings = run.summary?.warnings.filter((w) => w.code === "token_save_failed");
  expect(warnings).toEqual([expect.objectContaining({ retailer: "kobo_ebook", message: expect.stringMatching(/Kobo/) })]);
  expect(JSON.stringify(run.summary)).not.toMatch(/fake-secret|SQLITE/);
});

it("cancelling never waits on an exchange-rate fetch that has stalled", async () => {
  let seen: AbortSignal | undefined;
  const s = await setup(scenarios.happy, ["chirp"], {
    env: { fetchFx: (signal?: AbortSignal) => { seen = signal; return new Promise<never>(() => {}); } },
  });
  await vi.waitFor(() => expect(seen).toBeDefined());
  await s.jobs.cancel();
  expect(await s.status()).toBe("cancelled");
  expect(seen?.aborted).toBe(true);
});

