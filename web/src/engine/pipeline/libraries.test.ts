// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { defaultCriteria } from "../../core";
import type { RetailerCode, Settings } from "../../core";
import type { ConnectionRepo, Database, OwnedRepo } from "../../db";
import { anOwnedBook } from "../../db/testing/builders";
import { openTestDatabase } from "../../db/testing/testDb";
import { FAKE_TOKENS } from "../../transport/fakeTransport";
import { makeRunContext, recordingProgress, scriptedRunOp, T0 } from "../testing/fakes";
import type { ScriptedOp } from "../testing/fakes";
import type { OpName } from "../ops/catalog";
import { runLibraries, settleAll, type LibraryTask } from "./libraries";

const item = (title: string, retailer = "kobo_ebook", extra = {}) => ({ title, authors: "A. Writer", retailer,
  format: retailer === "kobo_audiobook" ? "audiobook" : "ebook", ebookAsin: null, audiobookIsbn: null, imageUrl: null, ...extra });
const kobo = (kind: "full" | "incremental" = "full"): LibraryTask =>
  ({ provider: "kobo", op: "kobo.library", retailers: ["kobo_ebook", "kobo_audiobook"], kind, args: {} });

it("full sync upserts per retailer, records a full sync and stores the next sync token", async () => {
  const db = await openTestDatabase({ now: () => T0 });
  await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo); // markers live on the connection row
  const ctx = makeRunContext(db, { runOp: scriptedRunOp({ "kobo.library": { items: [item("One"), item("Two", "kobo_audiobook")],
    outcome: { state: { syncToken: "s2" } } } }) });
  await runLibraries(ctx, [kobo()]);
  expect(db.owned.listFor(["kobo_ebook"]).map((b) => b.title)).toEqual(["One"]);
  expect(db.owned.listFor(["kobo_audiobook"])).toHaveLength(1);
  expect(db.owned.syncStatus().find((s) => s.retailer === "kobo_ebook")).toMatchObject({ lastAttemptOk: true, lastFullOkAt: T0 });
  expect(db.connections.get("kobo")?.markers.koboSyncToken).toBe("s2");
  expect(ctx.ledger.retailer("kobo_ebook").library).toEqual({ count: 1, source: "full" });
});
it("replayed items are deduplicated and books in done.state.removed are deleted on incremental syncs", async () => {
  const db = await openTestDatabase({ now: () => T0 });
  db.owned.upsert("kobo_ebook", [anOwnedBook({ title: "Gone", retailer: "kobo_ebook", format: "ebook", authors: "A. Writer" })], { kind: "full", now: T0 - 1 });
  const ctx = makeRunContext(db, { runOp: scriptedRunOp({ "kobo.library": { items: [item("One"), item("One")],
    outcome: { state: { removed: [{ key: "kobo_ebook", title: "Gone", authors: "A. Writer" }] } } } }) });
  await runLibraries(ctx, [kobo("incremental")]);
  expect(db.owned.listFor(["kobo_ebook"]).map((b) => b.title)).toEqual(["One"]);
  expect(ctx.ledger.retailer("kobo_ebook").library).toEqual({ count: 1, source: "incremental" });
});
it("a book removed on a continued call and one removed on the final call both leave the library", async () => {
  const db = await openTestDatabase({ now: () => T0 });
  await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
  const owned = (title: string) => anOwnedBook({ title, retailer: "kobo_ebook", format: "ebook", authors: "A. Writer" });
  db.owned.upsert("kobo_ebook", [owned("Early"), owned("Late"), owned("Kept")], { kind: "full", now: T0 - 1 });
  const ctx = makeRunContext(db, { runOp: scriptedRunOp({ "kobo.library": { items: [item("Kept")],
    continuations: [{ more: true, removed: [{ key: "kobo_ebook", title: "Early", authors: "A. Writer" }] }],
    outcome: { state: { removed: [{ key: "kobo_ebook", title: "Late", authors: "A. Writer" }] } } } }) });
  await runLibraries(ctx, [kobo("incremental")]);
  expect(db.owned.listFor(["kobo_ebook"]).map((b) => b.title)).toEqual(["Kept"]);
});
it("a failed fetch keeps the stored copy and warns; without a copy it warns ownership unknown", async () => {
  const db = await openTestDatabase({ now: () => T0 });
  db.owned.upsert("audible", [anOwnedBook({ retailer: "audible", format: "audiobook" })], { kind: "full", now: T0 - 1 });
  db.owned.recordSync({ retailer: "audible", at: T0 - 1, ok: true, kind: "full", count: 1, details: null });
  const fail = { outcome: { ok: false, code: "upstream_error", retryable: true } } as const;
  const ctx = makeRunContext(db, { runOp: scriptedRunOp({ "audible.library": fail, "chirp.library": fail }) });
  await runLibraries(ctx, [{ provider: "amazon", op: "audible.library", retailers: ["audible"], kind: "full", args: {} },
                           { provider: "chirp", op: "chirp.library", retailers: ["chirp"], kind: "full", args: {} }]);
  const w = ctx.ledger.summary({ durationMs: 0, tbrCount: 0, dealsFound: 0 }).warnings.map((x) => [x.code, x.retailer, x.message]);
  expect(w).toContainEqual(["library_stored_copy", "audible", "Couldn't refresh your Audible library, so the last saved copy was used"]);
  expect(w).toContainEqual(["ownership_unknown", "chirp", "Ownership from Chirp unknown; deals may include books you own there"]);
  expect(db.owned.listFor(["audible"])).toHaveLength(1);
  expect(ctx.ledger.retailer("audible")).toMatchObject({ status: "partial", library: { source: "stored_copy" } });
});
it("auth_expired fails the provider's retailers", async () => {
  const db = await openTestDatabase({ now: () => T0 });
  const ctx = makeRunContext(db, { runOp: scriptedRunOp({ "kobo.library": { outcome: { ok: false, code: "auth_expired", retryable: false } } }) });
  await runLibraries(ctx, [kobo()]);
  expect(ctx.ledger.retailer("kobo_audiobook")).toMatchObject({ status: "failed", error: { code: "auth_expired" } });
});
it("drops a malformed item with one warning", async () => {
  const db = await openTestDatabase({ now: () => T0 });
  const ctx = makeRunContext(db, { runOp: scriptedRunOp({ "kobo.library": { items: [{ nope: 1 }, { nope: 2 }, item("Ok")] } }) });
  await runLibraries(ctx, [kobo()]);
  expect(ctx.ledger.summary({ durationMs: 0, tbrCount: 0, dealsFound: 0 }).warnings.filter((w) => w.code === "malformed_item")).toHaveLength(1);
});
it("disabled stops the pipeline", async () => {
  const db = await openTestDatabase({ now: () => T0 });
  const ctx = makeRunContext(db, { runOp: scriptedRunOp({ "kobo.library": { outcome: { ok: false, code: "disabled", retryable: false } } }) });
  await expect(runLibraries(ctx, [kobo()])).rejects.toThrow(/^disabled/);
});

/**
 * The same rules over a recording stand-in for the repositories this step touches, so the step's own logic is
 * exercised while the Plan 4 repositories are still stubs.
 */
describe("over a recording database", () => {
  const settings: Settings = {
    region: "us", trackedRetailers: ["audible", "kobo_ebook", "kobo_audiobook"], criteria: defaultCriteria("us"),
    memberships: { kindleUnlimited: null, audiblePlus: null, koboPlus: null },
    onboarding: { status: "finished", step: "ready", sourcesPicked: [], updatedAt: T0 },
  };
  function setup(script: Partial<Record<OpName, ScriptedOp>>, stored: RetailerCode[] = []) {
    const db = {
      tx: vi.fn(<T>(fn: () => T): T => fn()),
      owned: { upsert: vi.fn<OwnedRepo["upsert"]>(() => ({ added: 0, updated: 0, deleted: 0 })), recordSync: vi.fn<OwnedRepo["recordSync"]>(),
        hasStoredCopy: vi.fn((r: RetailerCode) => stored.includes(r)) },
      connections: { setMarkers: vi.fn<ConnectionRepo["setMarkers"]>(), setState: vi.fn<ConnectionRepo["setState"]>() },
    };
    const progress = recordingProgress();
    const runOp = scriptedRunOp(script);
    const ctx = makeRunContext(db as unknown as Database, { runOp, settings, progress });
    const warnings = () => ctx.ledger.summary({ durationMs: 0, tbrCount: 0, dealsFound: 0 }).warnings;
    return { db, ctx, progress, runOp, warnings };
  }

  it("writes each retailer's items in one transaction, with the marker and the ledger counts", async () => {
    const s = setup({ "kobo.library": { items: [item("One"), item("Two", "kobo_audiobook"), item("Three")],
      outcome: { state: { syncToken: "s2" } } } });
    await runLibraries(s.ctx, [kobo()]);
    expect(s.runOp.calls).toMatchObject([{ op: "kobo.library", retailer: "kobo_ebook", args: {}, signal: s.ctx.signal }]);
    expect(s.db.tx).toHaveBeenCalledTimes(1);
    expect(s.db.owned.upsert.mock.calls.map((c) => [c[0], c[1].map((b) => b.title), c[2]])).toEqual([
      ["kobo_ebook", ["One", "Three"], { kind: "full", now: T0, removed: [] }],
      ["kobo_audiobook", ["Two"], { kind: "full", now: T0, removed: [] }],
    ]);
    expect(s.db.owned.recordSync.mock.calls.map((c) => c[0])).toEqual([
      { retailer: "kobo_ebook", at: T0, ok: true, kind: "full", count: 2, details: null },
      { retailer: "kobo_audiobook", at: T0, ok: true, kind: "full", count: 1, details: null },
    ]);
    expect(s.db.connections.setMarkers).toHaveBeenCalledWith("kobo", { koboSyncToken: "s2" });
    expect(s.ctx.ledger.retailer("kobo_ebook").library).toEqual({ count: 2, source: "full" });
    expect(s.ctx.ledger.retailer("kobo_audiobook").library).toEqual({ count: 1, source: "full" });
    expect(s.progress.byRetailer.get("kobo_audiobook")).toMatchObject({ phase: "library", done: 3 });
    expect(s.warnings()).toEqual([]);
  });

  it("dedupes replays, passes each retailer its done.state.removed keys and drops other retailers' items", async () => {
    const s = setup({ "kobo.library": { items: [item("One"), item("One"), item("Stray", "audible", { format: "audiobook" }),
      item("Gone", "kobo_ebook", { removed: true })], outcome: { state: { removed: [
      { key: "kobo_ebook", title: "Gone", authors: "A. Writer" }, { key: "kobo_audiobook", title: "Left", authors: "B" },
      { key: "audible", title: "Elsewhere", authors: "C" }] } } } });
    await runLibraries(s.ctx, [kobo("incremental")]);
    const [r, items, o] = s.db.owned.upsert.mock.calls[0];
    expect(r).toBe("kobo_ebook");
    // An item is a book still owned, whatever extra field it carries; removals come only in done.state (contract §4.1).
    expect(items.map((b) => b.title)).toEqual(["One", "Gone"]);
    expect(o.removed).toEqual([{ title: "Gone", authors: "A. Writer", retailer: "kobo_ebook", format: "ebook" }]);
    expect(s.db.owned.upsert.mock.calls[1][2].removed).toEqual([{ title: "Left", authors: "B", retailer: "kobo_audiobook", format: "audiobook" }]);
    expect(s.db.owned.upsert.mock.calls.flatMap((c) => c[1]).some((b) => b.retailer === "audible")).toBe(false);
    expect(s.ctx.ledger.retailer("kobo_ebook").library).toEqual({ count: 2, source: "incremental" });
  });

  it("unions removals from every continuation and the final done, once per key", async () => {
    const gone = (key: string, title: string) => ({ key, title, authors: "A. Writer" });
    const s = setup({ "kobo.library": { items: [item("One")],
      continuations: [{ more: true, removed: [gone("kobo_ebook", "Early")] }, { more: true, removed: [gone("kobo_ebook", "Twice"), gone("kobo_audiobook", "Audio")] }],
      outcome: { state: { removed: [gone("kobo_ebook", "Twice"), gone("kobo_ebook", "Late")] } } } });
    await runLibraries(s.ctx, [kobo("incremental")]);
    const removedOf = (i: number) => s.db.owned.upsert.mock.calls[i][2].removed?.map((k) => k.title);
    expect(removedOf(0)).toEqual(["Early", "Twice", "Late"]);
    expect(removedOf(1)).toEqual(["Audio"]);
  });

  it("a null Kobo sync token clears the stored one, so the next sync is full", async () => {
    const s = setup({ "kobo.library": { items: [item("One")], outcome: { state: { syncToken: null, incremental: false } } } });
    await runLibraries(s.ctx, [kobo("incremental")]);
    expect(s.db.connections.setMarkers).toHaveBeenCalledWith("kobo", { koboSyncToken: null });
  });

  it("stores no marker when the outcome carries none", async () => {
    const s = setup({ "chirp.library": { items: [item("One", "chirp", { format: "audiobook" })] } });
    await runLibraries(s.ctx, [{ provider: "chirp", op: "chirp.library", retailers: ["chirp"], kind: "full", args: {} }]);
    expect(s.db.connections.setMarkers).not.toHaveBeenCalled();
    expect(s.ctx.ledger.retailer("chirp").library).toEqual({ count: 1, source: "full" });
  });

  it("a failure writes nothing but the failed attempt, and picks the warning by stored copy", async () => {
    const fail = { outcome: { ok: false, code: "upstream_error", retryable: true } } as const;
    const s = setup({ "audible.library": { items: [item("Half", "audible", { format: "audiobook" })], ...fail }, "chirp.library": fail }, ["audible"]);
    await runLibraries(s.ctx, [{ provider: "amazon", op: "audible.library", retailers: ["audible"], kind: "full", args: {} },
                               { provider: "chirp", op: "chirp.library", retailers: ["chirp"], kind: "full", args: {} }]);
    expect(s.db.owned.upsert).not.toHaveBeenCalled();
    expect(s.db.owned.recordSync.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining([
      { retailer: "audible", at: T0, ok: false, kind: "full", count: null, details: "upstream_error" },
      { retailer: "chirp", at: T0, ok: false, kind: "full", count: null, details: "upstream_error" },
    ]));
    expect(s.ctx.ledger.retailer("audible")).toMatchObject({ status: "partial", library: { count: 0, source: "stored_copy" } });
    expect(s.ctx.ledger.retailer("chirp")).toMatchObject({ status: "partial", library: { count: 0, source: "none" } });
    expect(s.warnings().map((w) => [w.code, w.retailer])).toEqual(expect.arrayContaining([
      ["library_stored_copy", "audible"], ["ownership_unknown", "chirp"]]));
  });

  it("auth_expired fails both retailers, warns once for the provider and marks progress failed", async () => {
    const s = setup({ "kobo.library": { outcome: { ok: false, code: "auth_expired", retryable: false } } });
    await runLibraries(s.ctx, [kobo()]);
    for (const r of ["kobo_ebook", "kobo_audiobook"] as const) {
      expect(s.ctx.ledger.retailer(r)).toMatchObject({ status: "failed", library: { source: "none" },
        error: { code: "auth_expired", message: "Your Kobo sign-in expired. Reconnect it in Settings" } });
      expect(s.progress.byRetailer.get(r)?.phase).toBe("failed");
    }
    expect(s.warnings().filter((w) => w.code === "auth_expired").map((w) => [w.retailer, w.message])).toEqual([
      ["kobo_ebook", "Your Kobo sign-in expired. Reconnect it in Settings"]]);
  });

  it("a Chirp auth_expired doesn't fail Chirp: it marks the connection expired and warns once (ruling)", async () => {
    const s = setup({ "chirp.library": { outcome: { ok: false, code: "auth_expired", retryable: false } } });
    await runLibraries(s.ctx, [{ provider: "chirp", op: "chirp.library", retailers: ["chirp"], kind: "full", args: {} }]);
    expect(s.ctx.ledger.retailer("chirp")).toMatchObject({ status: "partial", error: null, library: { count: 0, source: "none" } });
    expect(s.progress.byRetailer.get("chirp")?.phase).not.toBe("failed");
    expect(s.db.connections.setState).toHaveBeenCalledWith("chirp", "expired");
    expect(s.warnings().map((w) => [w.code, w.retailer, w.message])).toEqual([
      ["ownership_unknown", "chirp", "Ownership from Chirp unknown; deals may include books you own there"],
      ["chirp_signin_expired", "chirp", "Chirp sign-in expired. Prices are still checked; reconnect to hide books you already own."],
    ]);
  });

  it("an expired Amazon sign-in fails both libraries with one auth_expired warning", async () => {
    const expired = { outcome: { ok: false, code: "auth_expired", retryable: false } } as const;
    const s = setup({ "audible.library": expired, "kindle.library": expired });
    await runLibraries(s.ctx, [{ provider: "amazon", op: "audible.library", retailers: ["audible"], kind: "full", args: {} },
                               { provider: "amazon", op: "kindle.library", retailers: ["kindle"], kind: "full", args: {} }]);
    for (const r of ["audible", "kindle"] as const) expect(s.ctx.ledger.retailer(r)).toMatchObject({ status: "failed", error: { code: "auth_expired" } });
    expect(s.warnings().filter((w) => w.code === "auth_expired").map((w) => w.retailer)).toEqual(["audible"]);
    expect(s.db.connections.setState).not.toHaveBeenCalled();
  });

  it("reads Kindle's next marker from done.state.newestAsin, never from the stream's first item", async () => {
    const kindle = (title: string, asin: string) => item(title, "kindle", { ebookAsin: asin });
    const s = setup({ "kindle.library": { items: [kindle("Older", "B0OLDER000"), kindle("Newest", "B0NEWEST00")],
      outcome: { state: { newestAsin: "B0NEWEST00" } } } });
    await runLibraries(s.ctx, [{ provider: "amazon", op: "kindle.library", retailers: ["kindle"], kind: "incremental", args: { since: "B0PREV0000" } }]);
    expect(s.runOp.calls[0].args).toEqual({ since: "B0PREV0000" });
    expect(s.db.connections.setMarkers).toHaveBeenCalledWith("amazon", { kindleNewestAsin: "B0NEWEST00" });
    const none = setup({ "kindle.library": { items: [kindle("Newest", "B0NEWEST00")] } });
    await runLibraries(none.ctx, [{ provider: "amazon", op: "kindle.library", retailers: ["kindle"], kind: "full", args: {} }]);
    expect(none.db.connections.setMarkers).not.toHaveBeenCalled();
  });

  it("reads Audible's next marker from done.state.newestPurchaseMs", async () => {
    const s = setup({ "audible.library": { items: [item("One", "audible", { format: "audiobook" })],
      outcome: { state: { newestPurchaseMs: 1_700_000_000_000, incremental: true } } } });
    await runLibraries(s.ctx, [{ provider: "amazon", op: "audible.library", retailers: ["audible"], kind: "incremental", args: { since: 1 } }]);
    expect(s.db.connections.setMarkers).toHaveBeenCalledWith("amazon", { audibleSince: 1_700_000_000_000 });
    expect(s.ctx.ledger.retailer("audible").library).toEqual({ count: 1, source: "incremental" });
  });

  it("an incremental request the proxy answered in full is recorded as a full sync", async () => {
    const s = setup({ "kobo.library": { items: [item("One")], outcome: { state: { syncToken: "s3", incremental: false } } } });
    await runLibraries(s.ctx, [kobo("incremental")]);
    expect(s.db.owned.upsert.mock.calls[0][2]).toMatchObject({ kind: "full" });
    expect(s.db.owned.recordSync.mock.calls[0][0]).toMatchObject({ ok: true, kind: "full" });
    expect(s.ctx.ledger.retailer("kobo_ebook").library).toEqual({ count: 1, source: "full" });
  });

  it("warns once about malformed items and forwards op warnings", async () => {
    const s = setup({ "kobo.library": { items: [{ nope: 1 }, { nope: 2 }, item("Ok")],
      outcome: { warnings: [{ code: "partial_page", message: "Some pages were skipped" }] } } });
    await runLibraries(s.ctx, [kobo()]);
    expect(s.warnings().map((w) => [w.code, w.retailer, w.message])).toEqual([
      ["malformed_item", "kobo_ebook", "Some Kobo eBooks results couldn't be read and were skipped"],
      ["partial_page", "kobo_ebook", "Some Kobo eBooks results may be incomplete this time"],
    ]);
    expect(s.ctx.ledger.retailer("kobo_ebook").library).toEqual({ count: 1, source: "full" });
  });

  it("an aborted fetch records nothing", async () => {
    const s = setup({ "kobo.library": { items: [item("One")], outcome: { ok: false, code: "aborted", retryable: false } } });
    await runLibraries(s.ctx, [kobo()]);
    expect(s.db.owned.upsert).not.toHaveBeenCalled();
    expect(s.db.owned.recordSync).not.toHaveBeenCalled();
    expect(s.warnings()).toEqual([]);
    expect(s.ctx.ledger.retailer("kobo_ebook")).toMatchObject({ status: "ok", library: null });
  });

  it("a fatal outcome rejects after the other tasks have finished", async () => {
    const s = setup({ "kobo.library": { outcome: { ok: false, code: "session_invalid", retryable: false } },
      "chirp.library": { items: [item("One", "chirp", { format: "audiobook" })] } });
    await expect(runLibraries(s.ctx, [kobo(), { provider: "chirp", op: "chirp.library", retailers: ["chirp"], kind: "full", args: {} }]))
      .rejects.toThrow(/^session_invalid/);
    expect(s.db.owned.upsert).toHaveBeenCalledWith("chirp", expect.any(Array), expect.objectContaining({ kind: "full" }));
  });
});

describe("settleAll", () => {
  it("waits for every promise, then rethrows the first rejection", async () => {
    const order: string[] = [];
    const later = new Promise<void>((resolve) => setTimeout(() => { order.push("late"); resolve(); }, 5));
    await expect(settleAll([Promise.reject(new Error("first")), later, Promise.reject(new Error("second"))])).rejects.toThrow("first");
    expect(order).toEqual(["late"]);
  });
  it("resolves when nothing rejects", async () => {
    await expect(settleAll([Promise.resolve(1), Promise.resolve()])).resolves.toBeUndefined();
  });
});

