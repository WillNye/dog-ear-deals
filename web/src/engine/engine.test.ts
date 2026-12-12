// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { RESUME_WINDOW_MS, RETAILERS, RUN_COOLDOWN_MS } from "../core";
import type { RetailerCode, RetailerRunSummary, RunSummary } from "../core";
import { DbOpenError } from "../db";
import { openTestDatabase } from "../db/testing/testDb";
import { E2E_FX, scenarios } from "../transport/fakeScenarios";
import { FAKE_TOKENS, FakeTransport, line, type FakeRoute } from "../transport/fakeTransport";
import type { EngineEvent, JobSnapshot } from "./api";
import { createEngine } from "./engine";
import { cooldownAnchor, recentRuns } from "./gate";
import { JobRunner } from "./jobs";
import { newRunState } from "./pipeline/context";
import { emptySummary } from "./pipeline/ledger";
import { serializeState } from "./pipeline/resume";
import { fixedClock, seedTbr, T0 } from "./testing/fakes";
import { createTestEngine } from "./testing/testEngine";

const waitJob = (events: EngineEvent[]) => vi.waitFor(() => {
  const last = events.filter((e) => e.type === "job").at(-1); if (!last || last.type !== "job" || ["running", "resuming", "cancelling"].includes(last.job.status)) throw new Error("running");
  return last.job;
});

/** The terminal snapshot of job `id`, once it has been sent. */
const waitFor = (events: EngineEvent[], id: string) => vi.waitFor(() => {
  const last = events.filter((e): e is Extract<EngineEvent, { type: "job" }> => e.type === "job" && e.job.id === id).at(-1);
  if (!last || ["running", "resuming", "cancelling"].includes(last.job.status)) throw new Error("running");
  return last.job;
});

const hang: FakeRoute = () => [{ hang: true }];
/** A route that answers with `steps` (default: the happy route for `op`) only once `release()` is called; `started`
 *  resolves when the op has been called. */
function held(op: string, steps?: FakeRoute) {
  let release = () => {};
  let started = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const called = new Promise<void>((r) => { started = r; });
  const route: FakeRoute = async (req, i) => {
    started();
    await gate;
    return (steps ?? scenarios.happy[op])(req, i);
  };
  return { route, release: () => release(), started: called };
}

it("init never starts a check; methods before init throw not_ready", async () => {
  const api = createEngine({ openDb: () => openTestDatabase(), transport: () => new FakeTransport(scenarios.happy), fetchFx: async () => E2E_FX,
    now: () => T0, sleep: async () => {}, siteVersion: "t" });
  await expect(api.getSettings()).rejects.toThrow(/^not_ready/);
  expect(await api.init({ getTurnstileToken: async () => "t" })).toMatchObject({ ready: true, job: null });
  expect(await api.getJob()).toBeNull();
});
it("a DB open failure emits fatal", async () => {
  const api = createEngine({ openDb: async () => { throw new Error("x"); }, transport: () => new FakeTransport({}), fetchFx: async () => E2E_FX, now: () => T0, sleep: async () => {}, siteVersion: "t" });
  const seen: EngineEvent[] = []; await api.subscribe((e) => { seen.push(e); });
  expect(await api.init({ getTurnstileToken: async () => "t" })).toMatchObject({ ready: false, error: "db_open_failed" });
  await vi.waitFor(() => expect(seen).toContainEqual({ type: "fatal", message: "db_open_failed" }));
});
it.each([
  ["locked", "open_elsewhere"],
  ["newer_schema", "newer_schema"],
  ["failed", "db_open_failed"],
  ["unsupported", "db_open_failed"],
] as const)("a database that won't open with %s reports %s, as status and as fatal", async (code, error) => {
  const api = createEngine({ openDb: async () => { throw new DbOpenError(code, `detail ${code}`); }, transport: () => new FakeTransport({}),
    fetchFx: async () => E2E_FX, now: () => T0, sleep: async () => {}, siteVersion: "t" });
  const seen: EngineEvent[] = []; await api.subscribe((e) => { seen.push(e); });
  expect(await api.init({ getTurnstileToken: async () => "t" })).toMatchObject({ ready: false, error });
  await vi.waitFor(() => expect(seen).toContainEqual({ type: "fatal", message: error }));
  await expect(api.getSettings()).rejects.toThrow(/^not_ready/);
});
it("startCheck needs a connection or a skip, then enforces the 8 h cooldown; syncNow ignores it", async () => {
  const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp", "kobo_ebook"] } });
  seedTbr(db, [{ title: "Salt Road", authors: "Ines Varga" }]);
  const { api, events } = await createTestEngine({ db, now: clock.now });
  expect(await api.startCheck({ skip: [] })).toEqual({ ok: false, reason: "needs_connection", retailers: ["kobo_ebook"] });
  expect(await api.startCheck({ skip: ["kobo_ebook"] })).toMatchObject({ ok: true }); expect((await waitJob(events)).status).toBe("succeeded");
  clock.advance(RUN_COOLDOWN_MS - 1);
  expect(await api.startCheck({ skip: ["kobo_ebook"] })).toEqual({ ok: false, reason: "cooldown" });
  expect(await api.syncNow()).toMatchObject({ ok: true });
  clock.advance(1); await waitJob(events); expect((await api.getRunGate()).state).toBe("ready");
});
it("an empty TBR is nothing to check (no run, no cooldown) until a list brings books", async () => {
  const db = await openTestDatabase({ settings: { trackedRetailers: ["chirp"] } });
  const { api } = await createTestEngine({ db });
  expect(await api.getRunGate()).toMatchObject({ state: "nothing_to_check", nothingToCheck: "no_books" });
  expect(await api.startCheck({ skip: [] })).toEqual({ ok: false, reason: "nothing_to_check", nothingToCheck: "no_books" });
  expect(db.runs.list({ offset: 0, limit: 10 }).total).toBe(0);
  seedTbr(db, [{ title: "Salt Road", authors: "Ines Varga" }]);
  expect((await api.getRunGate()).state).toBe("ready");
});
it("a check that found no books (an empty wishlist, no list) never starts the cooldown", async () => {
  const clock = fixedClock();
  const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp"] } });
  await db.connections.saveTokens("chirp", FAKE_TOKENS.chirp);
  const { api, events } = await createTestEngine({
    db, now: clock.now, routes: { ...scenarios.happy, "chirp.wishlist": () => [line.done({ onlyOnSale: true })] },
  });
  // The gate lets it run: a connected Chirp's wishlist could have brought books.
  expect((await api.getRunGate()).state).toBe("ready");
  const r = await api.startCheck({ skip: [] });
  if (!r.ok) throw new Error(`refused: ${r.reason}`);
  await waitFor(events, r.jobId);
  const [run] = db.runs.list({ offset: 0, limit: 1 }).items;
  // It keeps the status it recorded (a run over zero books prices nothing, so every store reads ok).
  expect(run).toMatchObject({ status: "succeeded", summary: { tbrCount: 0 } });
  clock.advance(60_000);
  expect((await api.getRunGate()).state).not.toBe("cooldown");
  seedTbr(db, [{ title: "Salt Road", authors: "Ines Varga" }]);
  expect(await api.getRunGate()).toMatchObject({ state: "ready", nextCheckAt: null });
  expect(await api.startCheck({ skip: [] })).toMatchObject({ ok: true });
});
it("a disabled line pauses the gate and emits the proxy event", async () => {
  const db = await openTestDatabase({ settings: { trackedRetailers: ["chirp"] } }); seedTbr(db, [{ title: "A", authors: "B" }]);
  const { api, events } = await createTestEngine({ db, routes: scenarios.disabled });
  await api.startCheck({ skip: [] }); await waitJob(events);
  expect(events).toContainEqual({ type: "proxy", disabled: true });
  expect((await api.getRunGate()).state).toBe("paused"); expect(await api.startCheck({ skip: [] })).toEqual({ ok: false, reason: "paused" });
});
it("hidden longer than the resume window cancels the job as interrupted", async () => {
  const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp"] } });
  seedTbr(db, [{ title: "A", authors: "B" }]);
  const { api, events } = await createTestEngine({ db, now: clock.now, routes: { ...scenarios.happy, "chirp.search": () => [{ hang: true }] } });
  const r = await api.startCheck({ skip: [] }); await api.setVisible(false); clock.advance(RESUME_WINDOW_MS + 1); await api.setVisible(true);
  expect((await waitJob(events)).status).toBe("cancelled");
  expect(db.runs.list({ offset: 0, limit: 1 }).items[0]).toMatchObject({ status: "cancelled", error: "interrupted" });
  expect(r.ok).toBe(true);
});
it("about reports versions", async () => {
  const { api } = await createTestEngine({});
  expect(await api.about()).toEqual({ siteVersion: "test", proxyApiVersion: 1, ratesDate: null });
});

describe("lifecycle", () => {
  it("before init: status, subscribe and setVisible work, every other method throws not_ready", async () => {
    const api = createEngine({ openDb: () => openTestDatabase(), transport: () => new FakeTransport(scenarios.happy),
      fetchFx: async () => E2E_FX, now: () => T0, sleep: async () => {}, siteVersion: "t" });
    expect(await api.status()).toMatchObject({ ready: false, job: null, error: null, proxyDisabled: false });
    const id = await api.subscribe(() => {});
    await api.unsubscribe(id);
    await api.setVisible(false);
    for (const call of [() => api.getRunGate(), () => api.startCheck({ skip: [] }), () => api.syncNow(), () => api.getJob(),
      () => api.about(), () => api.listConnections(), () => api.deleteAllData(), () => api.cancelJob()]) {
      await expect(call()).rejects.toMatchObject({ name: "EngineError", message: "not_ready" });
    }
  });

  it("init is idempotent: a second call opens nothing and returns the status", async () => {
    const openDb = vi.fn(() => openTestDatabase());
    const api = createEngine({ openDb, transport: () => new FakeTransport(scenarios.happy), fetchFx: async () => E2E_FX,
      now: () => T0, sleep: async () => {}, siteVersion: "t" });
    const [a, b] = await Promise.all([api.init({ getTurnstileToken: async () => "t" }), api.init({ getTurnstileToken: async () => "t" })]);
    expect(await api.init({ getTurnstileToken: async () => "t" })).toEqual(a);
    expect(b).toEqual(a);
    expect(openDb).toHaveBeenCalledTimes(1);
    expect(a).toMatchObject({ ready: true, driver: "memory", proxyDisabled: false, error: null });
    expect(a.schemaVersion).toBeGreaterThan(0);
  });

  it("a DB open failure leaves every method not_ready", async () => {
    const api = createEngine({ openDb: async () => { throw new Error("x"); }, transport: () => new FakeTransport({}),
      fetchFx: async () => E2E_FX, now: () => T0, sleep: async () => {}, siteVersion: "t" });
    await api.init({ getTurnstileToken: async () => "t" });
    await expect(api.getSettings()).rejects.toThrow(/^not_ready/);
    expect(await api.status()).toMatchObject({ ready: false, error: "db_open_failed" });
  });

  it("a set-up failure after the database opened reports init_failed, and a later init retries", async () => {
    const openDb = vi.fn(() => openTestDatabase());
    let fail = true;
    const api = createEngine({
      openDb,
      transport: () => {
        if (fail) throw new Error("x");
        return new FakeTransport(scenarios.happy);
      },
      fetchFx: async () => E2E_FX, now: () => T0, sleep: async () => {}, siteVersion: "t",
    });
    const seen: EngineEvent[] = [];
    await api.subscribe((e) => { seen.push(e); });
    expect(await api.init({ getTurnstileToken: async () => "t" })).toMatchObject({ ready: false, error: "init_failed" });
    await vi.waitFor(() => expect(seen).toContainEqual({ type: "fatal", message: "init_failed" }));
    await expect(api.getSettings()).rejects.toThrow(/^not_ready/);
    fail = false;
    expect(await api.init({ getTurnstileToken: async () => "t" })).toMatchObject({ ready: true, error: null });
    expect(openDb).toHaveBeenCalledTimes(1); // the open database is kept
    expect(await api.getSettings()).toBeTruthy();
  });

  it("resumes a run interrupted inside the resume window, as resuming, then running", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db, [{ title: "A", authors: "B" }]);
    const run = db.runs.start(T0);
    db.runs.saveProgress(run.id, { resume: serializeState(newRunState("old", [])) }, T0);
    const { api, events } = await createTestEngine({ db, now: () => T0 + 60_000 });
    const jobs = events.filter((e): e is Extract<EngineEvent, { type: "job" }> => e.type === "job").map((e) => e.job);
    expect(jobs[0]).toMatchObject({ kind: "check", runId: run.id, status: "resuming", startedAt: T0 });
    const done = await waitJob(events);
    expect(done).toMatchObject({ runId: run.id, status: "succeeded" });
    await vi.waitFor(async () => expect(await api.getJob()).toMatchObject({ id: done.id, status: "succeeded" }));
    const statuses = events.filter((e) => e.type === "job").map((e) => (e as { job: JobSnapshot }).job.status);
    expect(statuses).toContain("running");
    expect(db.runs.get(run.id)?.status).toBe("succeeded");
    expect(db.runs.list({ offset: 0, limit: 10 }).total).toBe(1); // never a new check
  });

  it("cancels a run interrupted too long ago, and starts nothing", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["chirp"] } });
    const run = db.runs.start(T0);
    db.runs.saveProgress(run.id, { resume: serializeState(newRunState("old", [])) }, T0);
    const { api, events } = await createTestEngine({ db, now: () => T0 + RESUME_WINDOW_MS + 1 });
    expect(db.runs.get(run.id)).toMatchObject({ status: "cancelled", error: "interrupted" });
    await vi.waitFor(() => expect(events).toContainEqual({ type: "data", topics: ["runs"] }));
    expect(await api.getJob()).toBeNull();
    expect(events.some((e) => e.type === "job")).toBe(false);
  });

  it("init picks up a pending Kobo sign-in", async () => {
    const db = await openTestDatabase();
    await db.connections.setPending("kobo", {
      provider: "kobo", code: "ABC123", activationUrl: "https://example.test/activate", pollUrl: "https://example.test/poll",
      deviceId: "d", serialNumber: "s", createdAt: T0, expiresAt: T0 + 600_000,
    });
    const { transport } = await createTestEngine({ db });
    await vi.waitFor(() => expect(transport.calls.some((c) => c.req.op === "kobo.activatePoll")).toBe(true));
  });
});

describe("jobs", () => {
  it("a check that can't get the job slot leaves no run running", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db, [{ title: "A", authors: "B" }]);
    const { api } = await createTestEngine({ db });
    const start = vi.spyOn(JobRunner.prototype, "start").mockReturnValueOnce(null);
    try {
      expect(await api.startCheck({ skip: [] })).toEqual({ ok: false, reason: "busy" });
    } finally {
      start.mockRestore();
    }
    expect(db.runs.running()).toBeNull();
    const rows = db.runs.list({ offset: 0, limit: 10 }).items;
    expect(rows.every((x) => x.status !== "running")).toBe(true);
  });

  it("refuses a check and a sync with busy while Delete all runs", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db, [{ title: "A", authors: "B" }]);
    const { api } = await createTestEngine({ db });
    let release = () => {};
    let entered = () => {};
    const inside = new Promise<void>((r) => { entered = r; });
    const deleteAll = db.maintenance.deleteAll.bind(db.maintenance);
    vi.spyOn(db.maintenance, "deleteAll").mockImplementation(async () => {
      entered();
      await new Promise<void>((r) => { release = r; });
      await deleteAll();
    });
    const deleting = api.deleteAllData();
    await inside;
    expect(await api.startCheck({ skip: [] })).toEqual({ ok: false, reason: "busy" });
    expect(await api.syncNow()).toEqual({ ok: false, reason: "busy" });
    expect((await api.getRunGate()).state).toBe("busy");
    release();
    await deleting;
    expect((await api.getRunGate()).state).toBe("nothing_to_check");
    expect(db.runs.list({ offset: 0, limit: 10 }).total).toBe(0);
  });

  it("getJob and status().job keep the last finished job until the next one starts (I7)", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db, [{ title: "A", authors: "B" }]);
    const { api, events } = await createTestEngine({ db });
    const r = await api.startCheck({ skip: [] });
    if (!r.ok) throw new Error("refused");
    const done = await waitFor(events, r.jobId);
    await vi.waitFor(async () => expect((await api.getJob())?.status).toBe("succeeded"));
    expect(await api.getJob()).toEqual(done);
    expect((await api.status()).job).toEqual(done);
    const s = await api.syncNow();
    if (!s.ok) throw new Error("refused");
    expect((await api.getJob())?.id).toBe(s.jobId);
    await waitFor(events, s.jobId);
    await vi.waitFor(async () => expect(await api.getJob()).toMatchObject({ id: s.jobId, kind: "sync", status: "succeeded" }));
  });

  it("a job's first snapshot goes out at once, listing every tracked store in RETAILERS order", async () => {
    const tracked: RetailerCode[] = ["kobo_ebook", "chirp", "audible"];
    const db = await openTestDatabase({ settings: { trackedRetailers: tracked } });
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon);
    seedTbr(db, [{ title: "A", authors: "B" }]);
    const { api, events } = await createTestEngine({ db, tuning: { jobEventMinMs: 60_000 } });
    const s = await api.syncNow();
    if (!s.ok) throw new Error("refused");
    const order = RETAILERS.filter((r) => tracked.includes(r));
    await vi.waitFor(() => expect(events.find((e) => e.type === "job")).toMatchObject({ job: { id: s.jobId, kind: "sync", runId: null, status: "running" } }));
    expect((await api.getJob())?.retailers.map((p) => p.retailer)).toEqual(order);
    const done = await waitFor(events, s.jobId);
    expect(done.retailers.map((p) => p.retailer)).toEqual(order);
    const c = await api.startCheck({ skip: [] });
    if (!c.ok) throw new Error("refused");
    expect((await api.getJob())?.retailers.map((p) => p.retailer)).toEqual(order);
    await waitFor(events, c.jobId);
  });

  it("a check refuses busy while a job runs; Sync now refuses busy and paused only", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db, [{ title: "A", authors: "B" }]);
    const { api, events } = await createTestEngine({ db, routes: { ...scenarios.happy, "chirp.search": hang } });
    const r = await api.startCheck({ skip: [] });
    expect(r.ok).toBe(true);
    expect(await api.startCheck({ skip: [] })).toEqual({ ok: false, reason: "busy" });
    expect(await api.syncNow()).toEqual({ ok: false, reason: "busy" });
    expect((await api.getRunGate()).state).toBe("busy");
    await api.cancelJob();
    expect((await waitJob(events)).status).toBe("cancelled");
    expect((await api.getRunGate()).state).toBe("ready");
  });

  it("Sync now runs with nothing to check, and while paused it refuses", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: [] } });
    const { api, events } = await createTestEngine({ db, routes: scenarios.disabled });
    expect((await api.getRunGate()).state).toBe("nothing_to_check");
    expect(await api.syncNow()).toMatchObject({ ok: true });
    await waitJob(events);
    const db2 = await openTestDatabase({ settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db2, [{ title: "A", authors: "B" }]);
    const t2 = await createTestEngine({ db: db2, routes: scenarios.disabled });
    await t2.api.startCheck({ skip: [] });
    await waitJob(t2.events);
    expect(await t2.api.syncNow()).toEqual({ ok: false, reason: "paused" });
  });

  it("cancelJob moves the job through cancelling to cancelled", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db, [{ title: "A", authors: "B" }]);
    const { api, events } = await createTestEngine({ db, routes: { ...scenarios.happy, "chirp.search": hang } });
    await api.startCheck({ skip: [] });
    await api.cancelJob();
    const statuses = events.filter((e) => e.type === "job").map((e) => (e as { job: JobSnapshot }).job.status);
    await vi.waitFor(() => expect(events.filter((e) => e.type === "job").at(-1)).toMatchObject({ job: { status: "cancelled" } }));
    expect(statuses).toContain("cancelling");
    expect(db.runs.list({ offset: 0, limit: 1 }).items[0]).toMatchObject({ status: "cancelled", error: null });
  });

  it("a page hidden for less than the resume window keeps the job", async () => {
    const clock = fixedClock();
    const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db, [{ title: "A", authors: "B" }]);
    const { api, events } = await createTestEngine({ db, now: clock.now });
    await api.setVisible(false);
    const r = await api.startCheck({ skip: [] });
    if (!r.ok) throw new Error("refused");
    clock.advance(RESUME_WINDOW_MS);
    await api.setVisible(true);
    expect((await waitFor(events, r.jobId)).status).toBe("succeeded");
  });
});

describe("retry during the cooldown", () => {
  /** Chirp (anonymous) and Kobo eBooks (connected); Kobo's prices fail on the first call only. */
  async function setUp() {
    const clock = fixedClock();
    const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp", "kobo_ebook"] } });
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    seedTbr(db, [{ title: "Salt Road", authors: "Ines Varga" }]);
    const kobo = scenarios.happy["kobo.search"];
    const routes = { ...scenarios.happy, "kobo.search": ((req, i) => (i === 0 ? [line.error("upstream_error")] : kobo(req, i))) as FakeRoute };
    const t = await createTestEngine({ db, now: clock.now, routes });
    const r = await t.api.startCheck({ skip: [] });
    if (!r.ok) throw new Error("refused");
    const first = await waitFor(t.events, r.jobId);
    return { ...t, clock, first };
  }

  it("allows one check of only the failed stores, and it doesn't move the cooldown", async () => {
    const { api, events, db, clock, first } = await setUp();
    expect(first.status).toBe("succeeded");
    expect(db.runs.get(first.runId!)?.summary?.retailers.kobo_ebook?.status).toBe("failed");
    // The UI's Retry skips every store whose phase isn't "failed".
    const skip = first.retailers.filter((p) => p.phase !== "failed").map((p) => p.retailer);
    expect(skip).toEqual(["chirp"]);
    clock.advance(60_000);
    const gate = await api.getRunGate();
    expect(gate).toMatchObject({ state: "cooldown", nextCheckAt: T0 + RUN_COOLDOWN_MS });
    // A check that also prices Chirp (which answered) is a full re-check: refused.
    expect(await api.startCheck({ skip: [] })).toEqual({ ok: false, reason: "cooldown" });
    const retry = await api.startCheck({ skip });
    if (!retry.ok) throw new Error("refused");
    const done = await waitFor(events, retry.jobId);
    expect(done.status).toBe("succeeded");
    expect(done.retailers.find((p) => p.retailer === "kobo_ebook")?.phase).toBe("done");
    // Once per run: the retry used it up. The cooldown still ends when the first check's does.
    expect(await api.startCheck({ skip: ["chirp"] })).toEqual({ ok: false, reason: "cooldown" });
    expect(await api.getRunGate()).toMatchObject({ state: "cooldown", nextCheckAt: T0 + RUN_COOLDOWN_MS, lastSucceededAt: T0 + 60_000 });
    clock.advance(RUN_COOLDOWN_MS - 60_000);
    expect((await api.getRunGate()).state).toBe("ready");
  });

  it("a retry that is cancelled still uses up the run's retry", async () => {
    const { api, events, clock } = await setUp();
    clock.advance(1);
    const retry = await api.startCheck({ skip: ["chirp"] });
    if (!retry.ok) throw new Error("refused");
    await api.cancelJob();
    await waitFor(events, retry.jobId);
    expect(await api.startCheck({ skip: ["chirp"] })).toEqual({ ok: false, reason: "cooldown" });
  });

  it("a retry still needs a connection or a skip for the stores it doesn't price", async () => {
    const { api, db, clock } = await setUp();
    db.settings.save({ ...db.settings.get(), trackedRetailers: ["chirp", "kobo_ebook", "audible"] });
    clock.advance(1);
    expect(await api.startCheck({ skip: ["chirp"] })).toEqual({ ok: false, reason: "needs_connection", retailers: ["audible"] });
    expect(await api.startCheck({ skip: ["chirp", "audible"] })).toMatchObject({ ok: true });
  });

  it("a long chain of checks and retries keeps the cooldown on the last full check", async () => {
    const H = 3_600_000;
    const clock = fixedClock();
    const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp", "kobo_ebook"] } });
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    seedTbr(db, [{ title: "Salt Road", authors: "Ines Varga" }]);
    const store = (status: RetailerRunSummary["status"]): RetailerRunSummary => ({
      status, skipReason: status === "skipped" ? "user_skipped" : null, library: null, wishlist: null, priced: 0, unknown: 0,
      skipped: 0, deals: 0, proxyCalls: 0, error: null,
    });
    const full: RunSummary = { ...emptySummary(), tbrCount: 1, retailers: { chirp: store("ok"), kobo_ebook: store("failed") } };
    const retry: RunSummary = { ...emptySummary(), tbrCount: 1, retailers: { chirp: store("skipped"), kobo_ebook: store("ok") } };
    // Full checks at 0, 8, 16 and 24 h (Kobo failed each time); a successful retry of Kobo 1 h after the first three.
    for (const [at, summary] of [[0, full], [1, retry], [8, full], [9, retry], [16, full], [17, retry], [24, full]] as const) {
      const run = db.runs.start(T0 + at * H);
      db.runs.finish(run.id, { status: "succeeded", error: null, summary }, T0 + at * H + 60_000);
    }
    const { api, events } = await createTestEngine({ db, now: clock.now });
    clock.advance(24.5 * H);
    expect(await api.getRunGate()).toMatchObject({ state: "cooldown", nextCheckAt: T0 + 32 * H });
    const r = await api.startCheck({ skip: ["chirp"] });
    if (!r.ok) throw new Error(`refused: ${r.reason}`);
    expect((await waitFor(events, r.jobId)).status).toBe("succeeded");
    clock.advance(0.5 * H);
    expect(await api.startCheck({ skip: [] })).toEqual({ ok: false, reason: "cooldown" });
    expect(await api.getRunGate()).toMatchObject({ state: "cooldown", nextCheckAt: T0 + 32 * H });
  });

  it("after the device clock jumps back more than 8 h, the retry is still once per run and the cooldown holds", async () => {
    const H = 3_600_000;
    const clock = fixedClock();
    const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp", "kobo_ebook"] } });
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    seedTbr(db, [{ title: "Salt Road", authors: "Ines Varga" }]);
    const store = (status: RetailerRunSummary["status"]): RetailerRunSummary => ({
      status, skipReason: null, library: null, wishlist: null, priced: 0, unknown: 0, skipped: 0, deals: 0, proxyCalls: 0, error: null,
    });
    const full = db.runs.start(T0 + 24 * H);
    db.runs.finish(full.id, { status: "succeeded", error: null,
      summary: { ...emptySummary(), tbrCount: 1, retailers: { chirp: store("ok"), kobo_ebook: store("failed") } } }, T0 + 24 * H + 60_000);
    // The clock now reads 9 h before that check started.
    clock.advance(15 * H);
    const { api, events } = await createTestEngine({ db, now: clock.now });
    expect(await api.getRunGate()).toMatchObject({ state: "cooldown", nextCheckAt: T0 + 32 * H });
    const r = await api.startCheck({ skip: ["chirp"] });
    if (!r.ok) throw new Error(`refused: ${r.reason}`);
    expect((await waitFor(events, r.jobId)).status).toBe("succeeded");
    clock.advance(0.5 * H);
    // The retry recorded an earlier start than the check it retried, but it was made after it: it used the retry up.
    expect(await api.startCheck({ skip: ["chirp"] })).toEqual({ ok: false, reason: "cooldown" });
    expect(await api.startCheck({ skip: [] })).toEqual({ ok: false, reason: "cooldown" });
    expect(await api.getRunGate()).toMatchObject({ state: "cooldown", nextCheckAt: T0 + 32 * H });
  });
});

describe("gate read-back", () => {
  it("reads and walks runs in one order, by start time then id, even when ids disagree with start times", async () => {
    const H = 3_600_000;
    const db = await openTestDatabase();
    // Created in this order (ids 1..4), but the clock ran backwards between them.
    for (const at of [20, 10, 30, 25]) {
      const run = db.runs.start(T0 + at * H);
      db.runs.finish(run.id, { status: "failed", error: null, summary: { ...emptySummary(), tbrCount: 1 } }, T0 + at * H + 1);
    }
    const runs = recentRuns(db);
    expect(runs.runs.map((r) => (r.startedAt - T0) / H)).toEqual([20, 25, 30]); // 10 h is a cooldown before 20 h: cut
    expect(runs.latestId).toBe(4);
    expect(runs.runs.map((r) => r.id)).toEqual([1, 4, 3]);
  });
});

describe("gate fuzz: runs that checked no books", () => {
  /** A small seeded PRNG (mulberry32), so a failure replays. */
  const prng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const H = 3_600_000;
  const STATUSES = ["succeeded", "failed", "cancelled"] as const;

  it("adding zero-book runs anywhere never moves the cooldown anchor, and never anchors it themselves", async () => {
    for (let seed = 1; seed <= 40; seed++) {
      const rand = prng(seed);
      const books: { at: number; status: (typeof STATUSES)[number] }[] = [];
      let at = 0;
      for (let i = 0; i < 2 + Math.floor(rand() * 7); i++) {
        at += rand() < 0.15 ? -rand() * 10 * H : rand() * 12 * H; // the clock sometimes runs backwards
        books.push({ at, status: STATUSES[Math.floor(rand() * 3)]! });
      }
      const empty = books.map(() => (rand() < 0.5 ? { at: at - rand() * 30 * H + rand() * 30 * H, status: STATUSES[Math.floor(rand() * 3)]! } : null));

      const plain = await openTestDatabase();
      const mixed = await openTestDatabase();
      const ids = new Map<number, number>(); // mixed id → plain id, for the runs that checked books
      books.forEach((b, i) => {
        const p = plain.runs.start(T0 + b.at);
        plain.runs.finish(p.id, { status: b.status, error: null, summary: { ...emptySummary(), tbrCount: 3 } }, T0 + b.at + 1);
        const z = empty[i];
        if (z) {
          const e = mixed.runs.start(T0 + z.at);
          mixed.runs.finish(e.id, { status: z.status, error: null, summary: { ...emptySummary(), tbrCount: 0 } }, T0 + z.at + 1);
        }
        const m = mixed.runs.start(T0 + b.at);
        mixed.runs.finish(m.id, { status: b.status, error: null, summary: { ...emptySummary(), tbrCount: 3 } }, T0 + b.at + 1);
        ids.set(m.id, p.id);
      });
      const plainAnchor = cooldownAnchor(recentRuns(plain).runs);
      const mixedRuns = recentRuns(mixed);
      const mixedAnchor = cooldownAnchor(mixedRuns.runs);
      expect(mixedRuns.runs.every((r) => r.summary?.tbrCount !== 0), `seed ${seed}`).toBe(true);
      expect(mixedAnchor === null ? null : ids.get(mixedAnchor.id), `seed ${seed}`).toBe(plainAnchor?.id ?? null);
      // Every run still counts for latestId (the once-per-run retry).
      expect(mixedRuns.latestId, `seed ${seed}`).toBe(Math.max(...mixed.runs.list({ offset: 0, limit: 100 }).items.map((r) => r.id)));
    }
  });
});

describe("proxy kill switch", () => {
  it("while paused, the gate probes with system.ping once proxyProbeMs has passed; a success clears it", async () => {
    const clock = fixedClock();
    const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db, [{ title: "A", authors: "B" }]);
    const routes: Record<string, FakeRoute> = { ...scenarios.disabled, "system.ping": (_req, i) => (i === 0 ? [line.error("disabled")] : [line.done()]) };
    const { api, events, transport } = await createTestEngine({ db, now: clock.now, routes, tuning: { proxyProbeMs: 1_000 } });
    await api.startCheck({ skip: [] });
    await waitJob(events);
    expect((await api.status()).proxyDisabled).toBe(true);
    const pings = () => transport.calls.filter((c) => c.req.op === "system.ping");
    expect((await api.getRunGate()).state).toBe("paused");
    expect(pings()).toHaveLength(0); // the disabled line itself counts as the latest probe
    clock.advance(1_000);
    expect((await api.getRunGate()).state).toBe("paused");
    expect(pings()).toHaveLength(1);
    expect(pings()[0].req.args).toEqual({ count: 0 });
    expect((await api.getRunGate()).state).toBe("paused");
    expect(pings()).toHaveLength(1);
    clock.advance(1_000);
    expect((await api.getRunGate()).state).toBe("ready");
    expect(pings()).toHaveLength(2);
    expect((await api.status()).proxyDisabled).toBe(false);
    await vi.waitFor(() => expect(events).toContainEqual({ type: "proxy", disabled: false }));
  });

  it("a probe that never answers times out: the gate stays paused and doesn't block", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db, [{ title: "A", authors: "B" }]);
    const routes: Record<string, FakeRoute> = { ...scenarios.disabled, "system.ping": () => [{ hang: true }] };
    const { api, events, transport } = await createTestEngine({ db, routes, tuning: { proxyProbeMs: 0, proxyProbeTimeoutMs: 20 } });
    await api.startCheck({ skip: [] });
    await waitJob(events);
    expect((await api.getRunGate()).state).toBe("paused");
    const ping = transport.calls.find((c) => c.req.op === "system.ping");
    expect(ping?.opts?.signal?.aborted).toBe(true);
    expect(await api.syncNow()).toEqual({ ok: false, reason: "paused" });
  });

  it("the whole probe is raced against the timeout, even a session renewal that ignores the signal", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db, [{ title: "A", authors: "B" }]);
    // Never settles and never looks at the signal: a Turnstile wait or a session renewal that hangs.
    const routes: Record<string, FakeRoute> = { ...scenarios.disabled, "system.ping": () => new Promise<never>(() => {}) };
    const { api, events } = await createTestEngine({ db, routes, tuning: { proxyProbeMs: 0, proxyProbeTimeoutMs: 20 } });
    await api.startCheck({ skip: [] });
    await waitJob(events);
    const started = Date.now();
    expect((await api.getRunGate()).state).toBe("paused");
    expect(await api.startCheck({ skip: [] })).toEqual({ ok: false, reason: "paused" });
    expect(await api.syncNow()).toEqual({ ok: false, reason: "paused" });
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe("sign-in", () => {
  it("sign-in ops never wait for the scheduler: they run while the page is hidden", async () => {
    const { api, events } = await createTestEngine({});
    await api.setVisible(false);
    const res = await api.signInChirp({ email: "reader@example.test", password: "fake-secret-password" });
    expect(res).toMatchObject({ ok: true, connection: { provider: "chirp", state: "connected" } });
    await vi.waitFor(() => expect(events).toContainEqual({ type: "data", topics: ["connections"] }));
  });

  it("an auth_expired line during a check marks the provider expired and refreshes connections", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["kobo_ebook"] } });
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    seedTbr(db, [{ title: "A", authors: "B" }]);
    const { api, events } = await createTestEngine({ db, routes: scenarios.authExpired });
    await api.startCheck({ skip: [] });
    await waitJob(events);
    expect(db.connections.get("kobo")?.state).toBe("expired");
    expect(events).toContainEqual({ type: "data", topics: ["connections"] });
  });
});

describe("data replaced under a job", () => {
  it("Delete all cancels the running check and waits for it, then forgets the job", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db, [{ title: "A", authors: "B" }]);
    const { api, events } = await createTestEngine({ db, routes: { ...scenarios.happy, "chirp.search": hang } });
    const r = await api.startCheck({ skip: [] });
    if (!r.ok) throw new Error("refused");
    await api.deleteAllData();
    const jobs = events.filter((e): e is Extract<EngineEvent, { type: "job" }> => e.type === "job" && e.job.id === r.jobId);
    expect(jobs.at(-1)?.job.status).toBe("cancelled");
    expect(db.runs.list({ offset: 0, limit: 10 }).total).toBe(0);
    expect(await api.getJob()).toBeNull();
    expect((await api.status()).job).toBeNull();
    expect((await api.getRunGate()).state).toBe("nothing_to_check");
  });

  it("restore refuses with busy while a job runs", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db, [{ title: "A", authors: "B" }]);
    const { api } = await createTestEngine({ db, routes: { ...scenarios.happy, "chirp.search": hang } });
    const { blob, filename } = await api.exportBackup();
    await api.startCheck({ skip: [] });
    await expect(api.restoreBackup(new File([blob], filename))).rejects.toMatchObject({ name: "EngineError", message: "busy" });
    await api.cancelJob();
  });

  it("a check whose data was replaced under it writes nothing back (every write goes through its epoch)", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db, [{ title: "A", authors: "B" }]);
    const search = held("chirp.search");
    const { api, events } = await createTestEngine({ db, routes: { ...scenarios.happy, "chirp.search": search.route } });
    const r = await api.startCheck({ skip: [] });
    if (!r.ok) throw new Error("refused");
    await search.started;
    await db.maintenance.deleteAll();
    search.release();
    expect((await waitFor(events, r.jobId)).status).toBe("cancelled");
    expect(db.runs.list({ offset: 0, limit: 10 }).total).toBe(0);
    expect(db.prices.active({ includeInternal: true }).size).toBe(0);
    expect(db.fx.latest()).toBeNull();
  });

  it("a job's ops mark sign-ins expired through its epoch too: nothing after the data was replaced", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["kobo_ebook"] } });
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    seedTbr(db, [{ title: "A", authors: "B" }]);
    const library = held("kobo.library", () => [line.error("auth_expired")]);
    const { api, events } = await createTestEngine({ db, routes: { ...scenarios.happy, "kobo.library": library.route } });
    const r = await api.startCheck({ skip: [] });
    if (!r.ok) throw new Error("refused");
    await library.started;
    await db.maintenance.deleteAll();
    library.release();
    expect((await waitFor(events, r.jobId)).status).toBe("cancelled");
    expect(events).not.toContainEqual({ type: "data", topics: ["connections"] });
  });

  it("a sync whose data was replaced under it writes nothing back", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["kobo_ebook"] } });
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    const library = held("kobo.library");
    const { api, events } = await createTestEngine({ db, routes: { ...scenarios.happy, "kobo.library": library.route } });
    const s = await api.syncNow();
    if (!s.ok) throw new Error("refused");
    await library.started;
    await db.maintenance.deleteAll();
    library.release();
    expect((await waitFor(events, s.jobId)).status).toBe("cancelled");
    expect(db.owned.listFor(["kobo_ebook", "kobo_audiobook"])).toEqual([]);
    expect(db.connections.list()).toEqual([]);
  });
});
