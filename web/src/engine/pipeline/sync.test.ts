// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { LIBRARY_REUSE_MS, RETAILERS } from "../../core";
import type { RetailerCode } from "../../core";
import { anOwnedBook } from "../../db/testing/builders";
import { openTestDatabase, type TestDatabase } from "../../db/testing/testDb";
import { E2E_FX, LIBRARY_FIXTURE, scenarios } from "../../transport/fakeScenarios";
import { FAKE_TOKENS, FakeTransport, line, type FakeRoute } from "../../transport/fakeTransport";
import type { RunGate } from "../api";
import { JobRunner } from "../jobs";
import { createOpRunner } from "../ops/consume";
import { createEventBus } from "../progress";
import { emptySummary } from "./ledger";
import { fixedClock, recordingEvents, T0 } from "../testing/fakes";
import { runSync, syncBlock, syncRetailers, type SyncEnv } from "./sync";

afterEach(() => {
  vi.restoreAllMocks();
});

it("syncs only what is past its window and never prices", async () => {
  const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["audible", "kobo_ebook"] } });
  await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon); await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
  db.wishlist.recordSync({ retailer: "audible", at: T0 - 1, ok: true, kind: "full", count: 1, details: null });
  const transport = new FakeTransport(scenarios.happy); const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) }); let st: string | undefined;
  const h = jobs.start({ kind: "sync", runId: null, startedAt: T0, retailers: [] }, async (job) => {
    st = await runSync({ db, runOp: createOpRunner({ transport, db, locale: () => "us" }), schedule: (r) => r, now: clock.now, fetchFx: async () => E2E_FX, job }); })!;
  await h.done; const ops = transport.calls.map((c) => c.req.op);
  expect(st).toBe("succeeded"); expect(ops).toContain("kobo.wishlist"); expect(ops).not.toContain("audible.wishlist");
  expect(ops.some((o) => o.endsWith(".search") || o.endsWith(".price"))).toBe(false); expect(db.runs.list({ offset: 0, limit: 5 }).total).toBe(0);
});

it("fails when every op failed", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["kobo_ebook"] } }); await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
  const transport = new FakeTransport(scenarios.authExpired); const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) }); let st: string | undefined;
  const h = jobs.start({ kind: "sync", runId: null, startedAt: T0, retailers: [] }, async (job) => {
    st = await runSync({ db, runOp: createOpRunner({ transport, db, locale: () => "us" }), schedule: (r) => r, now: () => T0, fetchFx: async () => E2E_FX, job }); })!;
  await h.done; expect(st).toBe("failed");
});

async function setup(o: {
  routes?: Record<string, FakeRoute>; tracked?: RetailerCode[]; connect?: ("amazon" | "kobo" | "chirp")[];
  seed?(db: TestDatabase): void; env?: Partial<SyncEnv>; db?: TestDatabase; clock?: ReturnType<typeof fixedClock>;
} = {}) {
  const clock = o.clock ?? fixedClock();
  const db = o.db ?? await openTestDatabase({ now: clock.now, settings: { trackedRetailers: o.tracked ?? ["audible", "kindle", "kobo_ebook"] } });
  if (!o.db) for (const p of o.connect ?? ["amazon", "kobo"]) await db.connections.saveTokens(p, FAKE_TOKENS[p]);
  o.seed?.(db);
  const transport = new FakeTransport(o.routes ?? scenarios.happy); const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) });
  const events = recordingEvents();
  let status: string | undefined;
  const h = jobs.start({ kind: "sync", runId: null, startedAt: clock.now(), retailers: RETAILERS.filter((r) => db.settings.get().trackedRetailers.includes(r)) }, async (job) => {
    status = await runSync({ db, runOp: createOpRunner({ transport, db, locale: () => "us" }), schedule: (r) => r, now: clock.now,
      fetchFx: async () => E2E_FX, job, events, ...o.env });
  })!;
  const ops = () => transport.calls.map((c) => c.req.op);
  return { db, clock, transport, jobs, h, events, ops, status: async () => { await h.done; return status; } };
}

it("refreshes libraries, wishlists, the TBR and enrichment, and ends with every topic but settings", async () => {
  const s = await setup();
  expect(await s.status()).toBe("succeeded");
  expect(s.ops()).toEqual(expect.arrayContaining(["audible.library", "kindle.library", "kobo.library", "audible.wishlist", "kobo.wishlist", "kindle.findAsins"]));
  expect(s.ops().filter((o) => o.endsWith(".search") || o.endsWith(".price"))).toEqual([]);
  expect(s.db.owned.listFor(["kindle"]).length).toBe(LIBRARY_FIXTURE.kindle.length);
  expect(s.db.tbr.list().length).toBeGreaterThan(0);
  expect(s.db.tbr.needingEnrichment()).toEqual([]);
  expect(s.db.runs.list({ offset: 0, limit: 5 }).total).toBe(0);
  const snap = s.h.tracker.snapshot();
  expect(snap).toMatchObject({ kind: "sync", runId: null, status: "succeeded", dealsFound: 0 });
  expect(snap.summary).toMatchObject({ proxyCalls: s.transport.calls.length, dealsFound: 0, tbrCount: s.db.tbr.list().length });
  expect(snap.retailers.map((r) => r.phase)).toEqual(["done", "done", "done"]);
  const last = s.events.events.filter((e) => e.type === "data").at(-1);
  expect(last).toEqual({ type: "data", topics: ["exports", "wishlist", "tbr", "library", "prices", "runs", "connections", "prefs", "fx"] });
});

it("a library inside its reuse window isn't fetched again", async () => {
  const s = await setup({ tracked: ["kobo_ebook"], connect: ["kobo"], seed: (db) => {
    for (const r of ["kobo_ebook", "kobo_audiobook"] as const) {
      db.owned.recordSync({ retailer: r, at: T0 - 1, ok: true, kind: "full", count: 0, details: null });
    }
  } });
  expect(await s.status()).toBe("succeeded");
  expect(s.ops()).toEqual(["kobo.wishlist"]);
});

it("isn't held back by the check cooldown", async () => {
  const s = await setup({ tracked: ["kobo_ebook"], connect: ["kobo"], seed: (db) => {
    const run = db.runs.start(T0 - 1000);
    db.runs.finish(run.id, { status: "succeeded", error: null, summary: emptySummary() }, T0 - 500);
  } });
  expect(await s.status()).toBe("succeeded");
  expect(s.ops()).toEqual(expect.arrayContaining(["kobo.library", "kobo.wishlist"]));
});

it("syncBlock refuses only when busy or paused, never over the cooldown", () => {
  const gate = (state: RunGate["state"]): RunGate => ({ state, nextCheckAt: null, lastSucceededAt: null, retailers: [] });
  expect(syncBlock(gate("busy"))).toEqual({ ok: false, reason: "busy" });
  expect(syncBlock(gate("paused"))).toEqual({ ok: false, reason: "paused" });
  expect(syncBlock(gate("cooldown"))).toBeNull();
  expect(syncBlock(gate("ready"))).toBeNull();
  expect(syncBlock(gate("nothing_to_check"))).toBeNull();
});

it("syncRetailers lists the tracked retailers whose readiness is ready", async () => {
  const db = await openTestDatabase({ settings: { trackedRetailers: ["chirp", "kindle", "kobo_ebook", "librofm"] } });
  await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon);
  expect(syncRetailers(db.settings.get(), db.connections.list())).toEqual(["kindle"]);
});

it("an anonymous Chirp and unconnected stores are left out, recorded as skipped, and Chirp warns it has no sign-in", async () => {
  const s = await setup({ tracked: ["chirp", "librofm"], connect: [] });
  expect(await s.status()).toBe("succeeded");
  expect(s.ops()).toEqual([]);
  const snap = s.h.tracker.snapshot();
  expect(snap.summary?.retailers).toEqual({
    chirp: expect.objectContaining({ status: "skipped", skipReason: "not_connected", library: null, wishlist: null, proxyCalls: 0 }),
    librofm: expect.objectContaining({ status: "skipped", skipReason: "not_connected", library: null, wishlist: null, proxyCalls: 0 }),
  });
  expect(snap.retailers.map((r) => [r.retailer, r.phase])).toEqual([["chirp", "skipped"], ["librofm", "skipped"]]);
  expect(snap.warnings).toEqual([expect.objectContaining({
    code: "chirp_anonymous", retailer: "chirp", message: "Ownership from Chirp unknown; deals may include books you own there" })]);
});

it("an expired Chirp sign-in is skipped and warns once to reconnect, not ownership unknown", async () => {
  const s = await setup({ tracked: ["chirp", "kobo_ebook"], connect: ["chirp", "kobo"], seed: (db) => db.connections.setState("chirp", "expired") });
  expect(await s.status()).toBe("succeeded");
  expect(s.ops().filter((o) => o.startsWith("chirp."))).toEqual([]);
  const snap = s.h.tracker.snapshot();
  expect(snap.summary?.retailers.chirp).toMatchObject({ status: "skipped", skipReason: "not_connected" });
  expect(snap.retailers.find((r) => r.retailer === "chirp")).toMatchObject({ phase: "skipped" });
  expect(snap.summary?.warnings).toEqual([expect.objectContaining({ code: "chirp_signin_expired", retailer: "chirp",
    message: "Chirp sign-in expired. Prices are still checked; reconnect to hide books you already own." })]);
});

it("the summary has an entry for every tracked store: synced, expired or not connected", async () => {
  const s = await setup({ tracked: ["audible", "kindle", "librofm", "kobo_ebook"], connect: ["kobo", "amazon"],
    seed: (db) => db.connections.setState("kobo", "expired") });
  expect(await s.status()).toBe("succeeded");
  const summary = s.h.tracker.snapshot().summary!;
  expect(Object.keys(summary.retailers).sort()).toEqual(["audible", "kindle", "kobo_ebook", "librofm"]);
  expect(summary.retailers.librofm).toMatchObject({ status: "skipped", skipReason: "not_connected" });
  expect(summary.retailers.kobo_ebook).toMatchObject({ status: "skipped", skipReason: "expired" });
  expect(summary.retailers.audible).toMatchObject({ status: "ok", skipReason: null, library: { source: "full" },
    wishlist: { count: 1, reused: false } });
  expect(summary.retailers.kindle).toMatchObject({ status: "ok", library: { count: LIBRARY_FIXTURE.kindle.length, source: "full" } });
  expect((summary.retailers.audible?.proxyCalls ?? 0) + (summary.retailers.kindle?.proxyCalls ?? 0)).toBe(s.transport.calls.length);
  expect(s.ops().filter((o) => o.startsWith("kobo.") || o.startsWith("librofm."))).toEqual([]);
  expect(s.h.tracker.snapshot().retailers.filter((r) => r.phase === "skipped").map((r) => r.retailer)).toEqual(["librofm", "kobo_ebook"]);
});

it("succeeds when some ops failed and others didn't", async () => {
  const s = await setup({ routes: scenarios.authExpired, tracked: ["audible", "kobo_ebook"] });
  expect(await s.status()).toBe("succeeded");
  expect(s.ops()).toContain("audible.wishlist");
  expect(s.ops()).not.toContain("kobo.wishlist");          // the library step found Kobo's sign-in expired
  expect(s.h.tracker.snapshot().summary?.warnings.map((w) => w.code)).toContain("auth_expired");
});

it("a disabled proxy fails the sync", async () => {
  const s = await setup({ routes: scenarios.disabled });
  expect(await s.status()).toBe("failed");
  expect(s.ops().every((o) => o.endsWith(".library"))).toBe(true);
  expect(s.h.tracker.snapshot().status).toBe("failed");
  expect(s.h.tracker.snapshot().warnings.filter((w) => w.code === "paused")).toHaveLength(1);
});

it("cancel ends the sync cancelled", async () => {
  const s = await setup({ routes: { ...scenarios.happy, "kobo.wishlist": () => [{ hang: true }] } });
  await vi.waitFor(() => expect(s.ops()).toContain("kobo.wishlist"));
  await s.jobs.cancel();
  expect(await s.status()).toBe("cancelled");
  expect(s.h.tracker.snapshot().status).toBe("cancelled");
  expect(s.db.sql.value("SELECT COUNT(*) FROM wishlist_sync WHERE retailer LIKE 'kobo%'")).toBe(0);
});

it("a sync whose data was replaced mid-way writes nothing back and ends cancelled", async () => {
  let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
  const s = await setup({ tracked: ["kobo_ebook"], connect: ["kobo"], routes: { ...scenarios.happy,
    "kobo.wishlist": async (req, i) => { await gate; return scenarios.happy["kobo.wishlist"](req, i); } } });
  await vi.waitFor(() => expect(s.ops()).toContain("kobo.wishlist"));
  await s.db.maintenance.deleteAll();
  release();
  expect(await s.status()).toBe("cancelled");
  expect(s.db.sql.value("SELECT COUNT(*) FROM wishlist_item")).toBe(0);
  expect(s.db.sql.value("SELECT COUNT(*) FROM wishlist_sync")).toBe(0);
  expect(s.db.sql.value("SELECT COUNT(*) FROM tbr_book")).toBe(0);
});

it("a sync whose start epoch is already gone writes nothing", async () => {
  const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["kobo_ebook"] } });
  await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
  const s = await setup({ db, clock, env: { epoch: db.epoch - 1 } });
  expect(await s.status()).toBe("cancelled");
  expect(db.sql.value("SELECT COUNT(*) FROM library_sync")).toBe(0);
});

it("stores the library markers, and the next sync past the window is incremental from them", async () => {
  const routes: Record<string, FakeRoute> = { ...scenarios.happy,
    "audible.library": () => [line.done({ incremental: false, newestPurchaseMs: 1_700_000_000_000 })] };
  const clock = fixedClock();
  const first = await setup({ routes, clock });
  expect(await first.status()).toBe("succeeded");
  const markers = { ...first.db.connections.get("amazon")?.markers, ...first.db.connections.get("kobo")?.markers };
  expect(markers).toMatchObject({ kindleNewestAsin: LIBRARY_FIXTURE.kindle[0].ebookAsin, audibleSince: 1_700_000_000_000, koboSyncToken: "kobo-sync-1" });

  clock.advance(LIBRARY_REUSE_MS);
  const second = await setup({ routes, clock, db: first.db });
  expect(await second.status()).toBe("succeeded");
  const args = (op: string) => second.transport.calls.find((c) => c.req.op === op)?.req.args;
  expect(args("kindle.library")).toEqual({ since: LIBRARY_FIXTURE.kindle[0].ebookAsin });
  expect(args("audible.library")).toEqual({ since: 1_700_000_000_000 });
  expect(args("kobo.library")).toEqual({ syncToken: "kobo-sync-1" });
});

it("a null Kobo sync token clears the stored one", async () => {
  const s = await setup({ tracked: ["kobo_ebook"], connect: ["kobo"], seed: (db) => db.connections.setMarkers("kobo", { koboSyncToken: "old" }),
    routes: { ...scenarios.happy, "kobo.library": () => [line.done({ incremental: false, syncToken: null })] } });
  expect(await s.status()).toBe("succeeded");
  expect(s.db.connections.get("kobo")?.markers.koboSyncToken).toBeNull();
});

it("books removed on a continued call and on the final call both leave the library", async () => {
  const owned = (title: string) => anOwnedBook({ title, retailer: "kobo_ebook", format: "ebook", authors: "A. Writer" });
  const kept = { title: "Kept", authors: "A. Writer", retailer: "kobo_ebook", format: "ebook", ebookAsin: null, audiobookIsbn: null, imageUrl: null };
  const s = await setup({ tracked: ["kobo_ebook"], connect: ["kobo"],
    seed: (db) => db.owned.upsert("kobo_ebook", [owned("Early"), owned("Late"), owned("Kept")], { kind: "full", now: T0 - 1 }),
    routes: { ...scenarios.happy, "kobo.library": () => [
      { continued: { more: true, removed: [{ key: "kobo_ebook", title: "Early", authors: "A. Writer" }] } },
      line.item(kept),
      line.done({ incremental: false, syncToken: "s2", removed: [{ key: "kobo_ebook", title: "Late", authors: "A. Writer" }] }),
    ] } });
  expect(await s.status()).toBe("succeeded");
  expect(s.db.owned.listFor(["kobo_ebook"]).map((b) => b.title)).toEqual(["Kept"]);
});

it("Chirp's on-sale-only wishlist is stored as a partial source", async () => {
  const s = await setup({ tracked: ["chirp"], connect: ["chirp"] });
  expect(await s.status()).toBe("succeeded");
  expect(s.ops()).toContain("chirp.wishlist");
  expect(s.db.sql.value("SELECT MIN(partial_source) FROM wishlist_item WHERE origin = 'retailer:chirp'")).toBe(1);
});

it("warns when exchange rates can't be refreshed", async () => {
  const s = await setup({ tracked: ["kobo_ebook"], connect: ["kobo"], env: { fetchFx: async () => { throw new Error("offline"); } } });
  expect(await s.status()).toBe("succeeded");
  expect(s.h.tracker.snapshot().summary?.warnings.map((w) => w.code)).toContain("fx_unavailable");
});

it("an unexpected error fails the sync and logs only its code", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const s = await setup({ tracked: ["kobo_ebook"], connect: ["kobo"], seed: (db) => {
    vi.spyOn(db.maintenance, "rebuildTbr").mockImplementation(() => { throw new Error("boom"); });
  } });
  expect(await s.status()).toBe("failed");
  expect(log.mock.calls).toEqual([[{ op: "sync", code: "pipeline_error" }]]);
});
