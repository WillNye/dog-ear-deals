// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { BOOKS_PER_OP, defaultCriteria } from "../../core";
import type { RetailerCode, Settings, TbrBook } from "../../core";
import type { Database, TbrRepo } from "../../db";
import { aTbrBook } from "../../db/testing/builders";
import { openTestDatabase } from "../../db/testing/testDb";
import { bookArg, type BookArg, type OpName } from "../ops/catalog";
import type { OpCall } from "../ops/types";
import { makeRunContext, recordingProgress, scriptedRunOp, seedTbr, T0 } from "../testing/fakes";
import type { ScriptedOp } from "../testing/fakes";
import { runEnrichment } from "./enrich";
import { kindleGaveUp } from "./libraries";

const setupBooks = async (tracked: RetailerCode[]) => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: tracked } });
  seedTbr(db, [{ title: "The Lantern Keeper", authors: "Mara Quill" }, { title: "Salt Road", authors: "Ines Varga" }]);
  return db;
};
it("found sets the ASIN and completes the book; unknown completes with null", async () => {
  const db = await setupBooks(["kindle"]);
  const run = scriptedRunOp({ "kindle.findAsins": (call) => ({ items: [
    { status: "found", key: (call.args.books as BookArg[])[0].key, ebookAsin: "B0AAAAAAAA" },
    { status: "not_found", key: (call.args.books as BookArg[])[1].key }] }) });
  await runEnrichment(makeRunContext(db, { runOp: run }), ["kindle"]);
  expect(db.tbr.list().map((b) => [b.ebookAsin, b.enrichedAt])).toEqual([["B0AAAAAAAA", T0], [null, T0]]);
});
it("a skipped or failed lookup leaves enrichedAt null", async () => {
  const db = await setupBooks(["kindle"]);
  await runEnrichment(makeRunContext(db, { runOp: scriptedRunOp({ "kindle.findAsins": { outcome: { ok: false, code: "throttled", retryable: true } } }) }), ["kindle"]);
  expect(db.tbr.list().every((b) => b.enrichedAt === null)).toBe(true);
});
it("does not call a lookup for a retailer that isn't ready", async () => {
  const db = await setupBooks(["kindle"]); const run = scriptedRunOp({});
  await runEnrichment(makeRunContext(db, { runOp: run }), []);
  expect(run.calls).toHaveLength(0); expect(db.tbr.list()[0].enrichedAt).toBeNull();
});
it("takes Libro.fm list prices from chirp.search when only Libro.fm is tracked", async () => {
  const db = await setupBooks(["librofm"]);
  const run = scriptedRunOp({
    "librofm.findIsbns": (c) => ({ items: (c.args.books as BookArg[]).map((b) => ({ status: "found", key: b.key, audiobookIsbn: "9790000000001" })) }),
    "chirp.search": (c) => ({ items: (c.args.books as BookArg[]).map((b) => ({ status: "priced", key: b.key, retailer: "chirp", format: "audiobook",
      currency: "USD", listPrice: 2499, currentPrice: 999, altPrice: null, plusCatalog: null, productUrl: null, imageUrl: null, reason: null })) }) });
  await runEnrichment(makeRunContext(db, { runOp: run }), ["librofm"]);
  expect(db.tbr.list()[0]).toMatchObject({ audiobookIsbn: "9790000000001", audiobookListPrice: { amount: 2499, currency: "USD" }, enrichedAt: T0 });
  expect(run.calls.find((c) => c.op === "chirp.search")?.retailer).toBe("chirp");
});
it("batches BOOKS_PER_OP books per call", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["kindle"] } });
  seedTbr(db, Array.from({ length: BOOKS_PER_OP + 1 }, (_, i) => ({ title: `Book ${i}`, authors: "X" })));
  const run = scriptedRunOp({ "kindle.findAsins": {} });
  await runEnrichment(makeRunContext(db, { runOp: run }), ["kindle"]);
  expect(run.calls.map((c) => (c.args.books as unknown[]).length)).toEqual([BOOKS_PER_OP, 1]);
});
it("splits a batch whose request would be too large (long CJK titles)", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["kindle"] } });
  seedTbr(db, Array.from({ length: BOOKS_PER_OP }, (_, i) => ({ title: `${i}${"書".repeat(299)}`, authors: "著".repeat(500) })));
  const run = scriptedRunOp({ "kindle.findAsins": {} });
  await runEnrichment(makeRunContext(db, { runOp: run }), ["kindle"]);
  expect(run.calls.length).toBeGreaterThan(1);
  expect(run.calls.reduce((n, c) => n + (c.args.books as unknown[]).length, 0)).toBe(BOOKS_PER_OP);
});

/**
 * The same rules over a recording stand-in for the TBR repository (Plan 4's is still a stub). Wire items are built
 * only through `lookup` and `listPrice`, so a change of wire shape touches those two helpers.
 */
describe("over a recording database", () => {
  const settingsFor = (trackedRetailers: RetailerCode[]): Settings => ({
    region: "us", trackedRetailers, criteria: defaultCriteria("us"),
    memberships: { kindleUnlimited: null, audiblePlus: null, koboPlus: null },
    onboarding: { status: "finished", step: "ready", sourcesPicked: [], updatedAt: T0 },
  });
  const refs = (c: OpCall) => (c.args.books as BookArg[]).map((b) => b.key);
  /** A lookup outcome on the wire; `unknown` is sent as `not_found`. */
  const lookup = (kind: string, ref: string, extra = {}) => ({ status: kind === "unknown" ? "not_found" : kind, key: ref, ...extra });
  const listPrice = (ref: string, listPrice: number | null, currency: string | null) => ({ status: "priced", key: ref, retailer: "chirp",
    format: "audiobook", currency, listPrice, currentPrice: 999, altPrice: null, plusCatalog: null, productUrl: null, imageUrl: null, reason: null });
  const lantern = aTbrBook({ title: "The Lantern Keeper", authors: "Mara Quill" });
  const salt = aTbrBook({ title: "Salt Road", authors: "Ines Varga", imageUrl: "https://img/salt.jpg" });

  function setup(books: TbrBook[], tracked: RetailerCode[], script: Partial<Record<OpName, ScriptedOp>>) {
    const db = {
      tx: vi.fn(<T>(fn: () => T): T => fn()),
      tbr: { needingEnrichment: vi.fn<TbrRepo["needingEnrichment"]>(() => books), setEnrichment: vi.fn<TbrRepo["setEnrichment"]>() },
    };
    const progress = recordingProgress();
    const runOp = scriptedRunOp(script);
    const ctx = makeRunContext(db as unknown as Database, { runOp, settings: settingsFor(tracked), progress });
    const writes = () => db.tbr.setEnrichment.mock.calls.map(([k, e]) => [k.title, e]);
    const warnings = () => ctx.ledger.summary({ durationMs: 0, tbrCount: 0, dealsFound: 0 }).warnings;
    return { db, ctx, progress, runOp, writes, warnings };
  }

  it("never sends a book without a title (Plan 2 would reject the batch): it completes with no ids", async () => {
    const untitled = aTbrBook({ title: "", authors: "Nobody" });
    const s = setup([untitled, lantern], ["kindle"], { "kindle.findAsins": (c) => ({ items: refs(c).map((ref) => lookup("unknown", ref)) }) });
    await runEnrichment(s.ctx, ["kindle"]);
    expect(s.runOp.calls.map((c) => (c.args.books as BookArg[]).map((b) => b.title))).toEqual([["The Lantern Keeper"]]);
    expect(s.writes()).toEqual(expect.arrayContaining([["", { enrichedAt: T0 }]]));
    const alone = setup([untitled], ["kindle"], {});
    await runEnrichment(alone.ctx, ["kindle"]);
    expect(alone.runOp.calls).toEqual([]);
  });

  it("writes each found value as it arrives, fills only a missing cover, and completes satisfied books last", async () => {
    const s = setup([lantern, salt], ["kindle"], { "kindle.findAsins": (c) => ({ items: [
      lookup("found", refs(c)[0], { ebookAsin: "B0AAAAAAAA", imageUrl: "https://img/a.jpg" }),
      lookup("found", refs(c)[1], { ebookAsin: "B0BBBBBBBB", imageUrl: "https://img/b.jpg" })] }) });
    await runEnrichment(s.ctx, ["kindle"]);
    expect(s.runOp.calls).toMatchObject([{ op: "kindle.findAsins", retailer: "kindle", signal: s.ctx.signal,
      args: { books: [bookArg(lantern), bookArg(salt)] } }]);
    expect(s.writes()).toEqual([
      ["The Lantern Keeper", { ebookAsin: "B0AAAAAAAA", imageUrl: "https://img/a.jpg", enrichedAt: null }],
      ["Salt Road", { ebookAsin: "B0BBBBBBBB", enrichedAt: null }],
      ["The Lantern Keeper", { enrichedAt: T0 }],
      ["Salt Road", { enrichedAt: T0 }],
    ]);
    expect(s.progress.byRetailer.get("kindle")).toMatchObject({ phase: "match", done: 2, total: 2 });
  });

  it("a book completes only when every needed lookup is satisfied", async () => {
    const s = setup([lantern], ["kindle", "librofm"], {
      "kindle.findAsins": (c) => ({ items: [lookup("found", refs(c)[0], { ebookAsin: "B0AAAAAAAA" })] }),
      "librofm.findIsbns": (c) => ({ items: [lookup("skip", refs(c)[0])] }) });
    await runEnrichment(s.ctx, ["kindle", "librofm"]);
    expect(s.writes()).toEqual([["The Lantern Keeper", { ebookAsin: "B0AAAAAAAA", enrichedAt: null }]]);
  });

  it("books with nothing to look up complete with no call", async () => {
    const s = setup([lantern], ["audible"], {});
    await runEnrichment(s.ctx, ["audible"]);
    expect(s.runOp.calls).toEqual([]);
    expect(s.writes()).toEqual([["The Lantern Keeper", { enrichedAt: T0 }]]);
  });

  it("the Chirp list price falls back to the current price and USD, and runs even when Libro.fm isn't ready", async () => {
    const s = setup([lantern, salt], ["librofm"], { "chirp.search": (c) => ({ items: [
      listPrice(refs(c)[0], null, null), { status: "unknown", key: refs(c)[1], retailer: "chirp", format: "audiobook", reason: "not_found" }] }) });
    await runEnrichment(s.ctx, []);
    expect(s.runOp.calls.map((c) => [c.op, c.retailer])).toEqual([["chirp.search", "chirp"]]);
    expect(s.writes()).toEqual([["The Lantern Keeper", { audiobookListPrice: { amount: 999, currency: "USD" }, enrichedAt: null }]]);
  });

  it("drops malformed outcomes and found-without-a-value with one warning", async () => {
    const s = setup([lantern, salt], ["kindle"], { "kindle.findAsins": (c) => ({ items: [{ nope: 1 },
      lookup("found", refs(c)[0], { ebookAsin: "not-an-asin" }), lookup("unknown", refs(c)[1])] }) });
    await runEnrichment(s.ctx, ["kindle"]);
    expect(s.warnings().map((w) => [w.code, w.retailer, w.message])).toEqual([
      ["malformed_item", "kindle", "Some Kindle results couldn't be read and were skipped"]]);
    expect(s.writes()).toEqual([["Salt Road", { enrichedAt: T0 }]]);
  });

  it("a failed lookup for a ready retailer marks it partial with one warning, and leaves the books for next time", async () => {
    const s = setup([lantern, salt], ["kindle"], { "kindle.findAsins": { outcome: { ok: false, code: "upstream_error", retryable: true } } });
    await runEnrichment(s.ctx, ["kindle"]);
    expect(s.ctx.ledger.retailer("kindle")).toMatchObject({ status: "partial", error: null });
    expect(s.warnings().map((w) => [w.code, w.retailer, w.message])).toEqual([
      ["match_failed", "kindle", "Some Kindle books couldn't be matched; they'll be tried next check"]]);
    expect(s.writes()).toEqual([]);
  });

  it("a Kindle give-up during matching sets the note and leaves the one kindle_throttled warning to prices", async () => {
    const s = setup([lantern, salt], ["kindle"], { "kindle.findAsins": (c) => ({
      items: [lookup("found", refs(c)[0], { ebookAsin: "B0AAAAAAAA" })], outcome: { ok: false, code: "throttled", retryable: false } }) });
    await runEnrichment(s.ctx, ["kindle"]);
    expect(s.ctx.ledger.retailer("kindle").status).toBe("partial");
    expect(s.progress.byRetailer.get("kindle")?.note).toBe("Kindle was busy; 1 book not checked");
    expect(s.warnings()).toEqual([]);
    expect(kindleGaveUp(s.ctx)).toBe(true);
  });

  it("a failed Chirp list-price search says Chirp couldn't be reached, under Libro.fm, never that books didn't match", async () => {
    const fail = { "chirp.search": { outcome: { ok: false, code: "upstream_error", retryable: true } } } as const;
    const ready = setup([lantern], ["librofm"], { ...fail, "librofm.findIsbns": (c) => ({ items: [lookup("found", refs(c)[0], { audiobookIsbn: "9790000000001" })] }) });
    await runEnrichment(ready.ctx, ["librofm"]);
    expect(ready.warnings().map((w) => [w.code, w.retailer, w.message])).toEqual([
      ["list_price_failed", "librofm", "Chirp couldn't be reached, so some Libro.fm list prices will be looked up next check"]]);
    expect(ready.ctx.ledger.retailer("librofm").status).toBe("partial");
    expect(ready.ctx.ledger.retailer("chirp").status).toBe("ok");

    const notReady = setup([lantern], ["librofm"], fail);
    await runEnrichment(notReady.ctx, []);
    expect(notReady.warnings().map((w) => w.code)).toEqual(["list_price_failed"]);
    expect(notReady.ctx.ledger.retailer("librofm").status).toBe("ok");
  });

  it("auth_expired fails the lookup's retailer; a fatal outcome rejects", async () => {
    const a = setup([lantern], ["kindle"], { "kindle.findAsins": { outcome: { ok: false, code: "auth_expired", retryable: false } } });
    await runEnrichment(a.ctx, ["kindle"]);
    expect(a.ctx.ledger.retailer("kindle")).toMatchObject({ status: "failed", error: { code: "auth_expired",
      message: "Your Amazon sign-in expired. Reconnect it in Settings" } });
    const d = setup([lantern], ["kindle"], { "kindle.findAsins": { outcome: { ok: false, code: "disabled", retryable: false } } });
    await expect(runEnrichment(d.ctx, ["kindle"])).rejects.toThrow(/^disabled/);
    expect(d.writes()).toEqual([]);
  });
});
