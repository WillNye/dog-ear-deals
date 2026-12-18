// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { defaultCriteria } from "../../core";
import type { Settings } from "../../core";
import type { ConnectionRepo, Database, WishlistRepo } from "../../db";
import { openTestDatabase } from "../../db/testing/testDb";
import type { OpName } from "../ops/catalog";
import { makeRunContext, recordingProgress, scriptedRunOp, T0 } from "../testing/fakes";
import type { ScriptedOp } from "../testing/fakes";
import { runWishlists } from "./wishlists";

it("upserts wishlist items per retailer and records the sync", async () => {
  const db = await openTestDatabase({ now: () => T0 });
  const ctx = makeRunContext(db, { runOp: scriptedRunOp({ "kobo.wishlist": { items: [
    { title: "Salt Road: A Novel", authors: "Ines Varga", retailer: "kobo_ebook", format: "ebook", ebookAsin: null, audiobookIsbn: null, imageUrl: null }] } }) });
  await runWishlists(ctx, [{ provider: "kobo", op: "kobo.wishlist", retailers: ["kobo_ebook", "kobo_audiobook"] }], []);
  expect(db.wishlist.listForTbr(["kobo_ebook"])).toMatchObject([{ title: "Salt Road", origin: "retailer:kobo_ebook" }]);
  expect(db.wishlist.syncStatus().find((s) => s.retailer === "kobo_ebook")?.lastOkAt).toBe(T0);
  expect(ctx.ledger.retailer("kobo_ebook").wishlist).toEqual({ count: 1, reused: false });
});
it("a failure keeps stored items and warns", async () => {
  const db = await openTestDatabase({ now: () => T0 });
  db.wishlist.upsertRetailer("chirp", [{ title: "Kept", authors: "B", format: "audiobook", audiobookIsbn: null, ebookAsin: null, imageUrl: null }], T0 - 1);
  const ctx = makeRunContext(db, { runOp: scriptedRunOp({ "chirp.wishlist": { outcome: { ok: false, code: "upstream_error", retryable: true } } }) });
  await runWishlists(ctx, [{ provider: "chirp", op: "chirp.wishlist", retailers: ["chirp"] }], ["audible"]);
  expect(db.wishlist.listForTbr(["chirp"])).toHaveLength(1);
  expect(db.wishlist.syncStatus().find((s) => s.retailer === "chirp")).toMatchObject({ lastAttemptOk: false });
  expect(ctx.ledger.retailer("audible").wishlist).toEqual({ count: 0, reused: true });
  expect(ctx.ledger.summary({ durationMs: 0, tbrCount: 0, dealsFound: 0 }).warnings[0].code).toBe("wishlist_failed");
});

/** The same rules over a recording stand-in for the wishlist repository (Plan 4's is still a stub). */
describe("over a recording database", () => {
  const settings: Settings = {
    region: "us", trackedRetailers: ["audible", "chirp", "kobo_ebook", "kobo_audiobook"], criteria: defaultCriteria("us"),
    memberships: { kindleUnlimited: null, audiblePlus: null, koboPlus: null },
    onboarding: { status: "finished", step: "ready", sourcesPicked: [], updatedAt: T0 },
  };
  const book = (title: string, retailer = "kobo_ebook", extra = {}) => ({ title, authors: "Ines Varga", retailer,
    format: retailer === "kobo_ebook" ? "ebook" : "audiobook", ebookAsin: null, audiobookIsbn: null, imageUrl: null, ...extra });
  function setup(script: Partial<Record<OpName, ScriptedOp>>) {
    const db = {
      tx: vi.fn(<T>(fn: () => T): T => fn()),
      wishlist: { upsertRetailer: vi.fn<WishlistRepo["upsertRetailer"]>(() => ({ added: 0, updated: 0 })),
        recordSync: vi.fn<WishlistRepo["recordSync"]>() },
      connections: { setState: vi.fn<ConnectionRepo["setState"]>() },
    };
    const progress = recordingProgress();
    const runOp = scriptedRunOp(script);
    const ctx = makeRunContext(db as unknown as Database, { runOp, settings, progress });
    const warnings = () => ctx.ledger.summary({ durationMs: 0, tbrCount: 0, dealsFound: 0 }).warnings;
    return { db, ctx, progress, runOp, warnings };
  }
  const koboTask = { provider: "kobo", op: "kobo.wishlist", retailers: ["kobo_ebook", "kobo_audiobook"] } as const;

  it("writes every retailer of a task, deduped on formatKey, even one with no items", async () => {
    const s = setup({ "kobo.wishlist": { items: [book("Salt Road: A Novel"), book("Salt Road"), book("Tide", "kobo_audiobook"),
      book("Stray", "audible")] } });
    await runWishlists(s.ctx, [{ ...koboTask, retailers: [...koboTask.retailers] }], []);
    expect(s.runOp.calls).toMatchObject([{ op: "kobo.wishlist", retailer: "kobo_ebook", args: {}, signal: s.ctx.signal }]);
    expect(s.db.tx).toHaveBeenCalledTimes(1);
    expect(s.db.wishlist.upsertRetailer.mock.calls.map((c) => [c[0], c[1].map((i) => [i.title, i.format]), c[2]])).toEqual([
      ["kobo_ebook", [["Salt Road", "ebook"]], T0], ["kobo_audiobook", [["Tide", "audiobook"]], T0]]);
    expect(s.db.wishlist.upsertRetailer.mock.calls.map((c) => c[3])).toEqual([{ partial: false }, { partial: false }]);
    expect(s.db.wishlist.recordSync.mock.calls.map((c) => c[0])).toEqual([
      { retailer: "kobo_ebook", at: T0, ok: true, kind: "full", count: 1, details: null },
      { retailer: "kobo_audiobook", at: T0, ok: true, kind: "full", count: 1, details: null }]);
    expect(s.ctx.ledger.retailer("kobo_audiobook").wishlist).toEqual({ count: 1, reused: false });
    expect(s.progress.byRetailer.get("kobo_ebook")).toMatchObject({ phase: "wishlist", done: 2 });
  });

  it("a wishlist that lists only books on sale (Chirp, done.state.onlyOnSale) is stored as partial", async () => {
    const s = setup({ "chirp.wishlist": { items: [book("Tide", "chirp")], outcome: { state: { onlyOnSale: true } } } });
    await runWishlists(s.ctx, [{ provider: "chirp", op: "chirp.wishlist", retailers: ["chirp"] }], []);
    expect(s.db.wishlist.upsertRetailer).toHaveBeenCalledWith("chirp", [expect.objectContaining({ title: "Tide" })], T0, { partial: true });
  });

  it("a failure records the attempt, warns, marks partial and writes no items", async () => {
    const s = setup({ "chirp.wishlist": { items: [book("Half", "chirp")], outcome: { ok: false, code: "upstream_error", retryable: true } } });
    await runWishlists(s.ctx, [{ provider: "chirp", op: "chirp.wishlist", retailers: ["chirp"] }], ["audible"]);
    expect(s.db.wishlist.upsertRetailer).not.toHaveBeenCalled();
    expect(s.db.wishlist.recordSync).toHaveBeenCalledWith({ retailer: "chirp", at: T0, ok: false, kind: "full", count: null, details: "upstream_error" });
    expect(s.ctx.ledger.retailer("chirp")).toMatchObject({ status: "partial", wishlist: null });
    expect(s.warnings().map((w) => [w.code, w.retailer, w.message])).toEqual([
      ["wishlist_failed", "chirp", "Couldn't refresh your Chirp wishlist, so the last saved copy was used"]]);
    expect(s.ctx.ledger.retailer("audible").wishlist).toEqual({ count: 0, reused: true });
    expect(s.runOp.calls.map((c) => c.op)).toEqual(["chirp.wishlist"]);
  });

  it("auth_expired fails the provider's retailers with one warning", async () => {
    const s = setup({ "kobo.wishlist": { outcome: { ok: false, code: "auth_expired", retryable: false } } });
    await runWishlists(s.ctx, [{ ...koboTask, retailers: [...koboTask.retailers] }], []);
    for (const r of koboTask.retailers) {
      expect(s.ctx.ledger.retailer(r)).toMatchObject({ status: "failed", error: { code: "auth_expired" } });
      expect(s.progress.byRetailer.get(r)?.phase).toBe("failed");
    }
    expect(s.warnings().filter((w) => w.code === "auth_expired")).toHaveLength(1);
  });

  it("a Chirp auth_expired keeps Chirp for anonymous pricing: expired connection, one reconnect warning (ruling)", async () => {
    const s = setup({ "chirp.wishlist": { outcome: { ok: false, code: "auth_expired", retryable: false } } });
    await runWishlists(s.ctx, [{ provider: "chirp", op: "chirp.wishlist", retailers: ["chirp"] }], []);
    expect(s.ctx.ledger.retailer("chirp")).toMatchObject({ status: "partial", error: null });
    expect(s.progress.byRetailer.get("chirp")?.phase).toBe("wishlist");
    expect(s.db.connections.setState).toHaveBeenCalledWith("chirp", "expired");
    expect(s.warnings().map((w) => w.code)).toEqual(["wishlist_failed", "chirp_signin_expired"]);
  });

  it("drops malformed items with one warning and forwards op warnings", async () => {
    const s = setup({ "chirp.wishlist": { items: [{ nope: 1 }, { nope: 2 }, book("Ok", "chirp")],
      outcome: { warnings: [{ code: "slow", message: "Slow" }] } } });
    await runWishlists(s.ctx, [{ provider: "chirp", op: "chirp.wishlist", retailers: ["chirp"] }], []);
    expect(s.warnings().map((w) => w.code)).toEqual(["malformed_item", "slow"]);
    expect(s.ctx.ledger.retailer("chirp").wishlist).toEqual({ count: 1, reused: false });
  });

  it("an aborted fetch records nothing; a fatal one rejects", async () => {
    const a = setup({ "chirp.wishlist": { outcome: { ok: false, code: "aborted", retryable: false } } });
    await runWishlists(a.ctx, [{ provider: "chirp", op: "chirp.wishlist", retailers: ["chirp"] }], []);
    expect(a.db.wishlist.recordSync).not.toHaveBeenCalled();
    expect(a.warnings()).toEqual([]);
    const d = setup({ "chirp.wishlist": { outcome: { ok: false, code: "disabled", retryable: false } } });
    await expect(runWishlists(d.ctx, [{ provider: "chirp", op: "chirp.wishlist", retailers: ["chirp"] }], [])).rejects.toThrow(/^disabled/);
  });
});
