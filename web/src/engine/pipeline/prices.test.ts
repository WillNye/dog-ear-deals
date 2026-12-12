// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { BOOKS_PER_OP, defaultCriteria, observationKey, RETAILER_FORMAT } from "../../core";
import type { FxRateSet, ObservationKey, RegionCode, RetailerCode, Settings, TbrBook } from "../../core";
import type { ConnectionRepo, Database } from "../../db";
import { aTbrBook } from "../../db/testing/builders";
import { openTestDatabase } from "../../db/testing/testDb";
import { bookArg, queryKey, type BookArg, type OpName } from "../ops/catalog";
import type { OpCall } from "../ops/types";
import { makeRunContext, recordingProgress, scriptedRunOp, seedTbr, T0 } from "../testing/fakes";
import type { ScriptedOp } from "../testing/fakes";
import { decideStatus } from "./finish";
import { RunLedger } from "./ledger";
import { markKindleGaveUp } from "./libraries";
import { batchKey, runPrices } from "./prices";

const pricedFor = (ref: string, retailer: RetailerCode, extra = {}) => ({ status: "priced", key: ref, retailer, format: RETAILER_FORMAT[retailer],
  currency: null, listPrice: 2000, currentPrice: 900, altPrice: null, plusCatalog: null, productUrl: null, imageUrl: null, reason: null, ...extra });
const echo = (retailer: RetailerCode) => (c: OpCall): ScriptedOp => ({ items: ((c.args.books as BookArg[] | undefined)?.map((b) => b.key)
  ?? (c.args.asins as string[] | undefined) ?? (c.args.isbns as string[])).map((ref) => pricedFor(ref, retailer)) });

it("prices each retailer's format with the TBR's exact strings and the fallback currency", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { region: "uk", trackedRetailers: ["audible", "chirp"] } });
  seedTbr(db, [{ title: "The Lantern Keeper", authors: "Mara Quill" }]);
  const ctx = makeRunContext(db, { runOp: scriptedRunOp({ "audible.search": echo("audible"), "chirp.search": echo("chirp") }) });
  await runPrices(ctx, ["audible", "chirp"]);
  expect(ctx.state.candidates.map((c) => [c.retailer, c.format, c.title, c.authors, c.currency])).toEqual(expect.arrayContaining([
    ["audible", "audiobook", "The Lantern Keeper", "Mara Quill", "GBP"], ["chirp", "audiobook", "The Lantern Keeper", "Mara Quill", "USD"]]));
});
it("reports each retailer as soon as its own pricing finishes, while others still run", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["audible", "chirp"] } });
  seedTbr(db, [{ title: "One", authors: "A" }]);
  let releaseAudible!: () => void; const audibleHeld = new Promise<void>((r) => { releaseAudible = r; });
  const order: string[] = [];
  const runOp = scriptedRunOp({ "chirp.search": echo("chirp"), "audible.search": echo("audible") });
  const ctx = makeRunContext(db, { runOp: async (call, h) => {
    if (call.op === "audible.search") await audibleHeld;
    return runOp(call, h);
  } });
  const done = runPrices(ctx, ["audible", "chirp"], (r) => {
    order.push(r);
    if (r === "chirp") {
      expect(ctx.state.candidates.map((c) => c.retailer)).toEqual(["chirp"]);
      releaseAudible();
    }
  });
  await done;
  expect(order).toEqual(["chirp", "audible"]);
});
it("an aborted step reports no retailer as finished", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["chirp"] } });
  seedTbr(db, [{ title: "One", authors: "A" }]);
  const ac = new AbortController(); ac.abort();
  const onPriced = vi.fn();
  await runPrices(makeRunContext(db, { signal: ac.signal, runOp: scriptedRunOp({ "chirp.search": { outcome: { ok: false, code: "aborted" } } }) }), ["chirp"], onPriced);
  expect(onPriced).not.toHaveBeenCalled();
});
it("a book without a title is never sent: it is unknown at every retailer", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["chirp"] } });
  const books = [aTbrBook({ title: "", authors: "Nobody" }), aTbrBook({ title: "Live", authors: "C" })];
  const ctx = makeRunContext({ ...db, tbr: { ...db.tbr, list: () => books } } as Database,
    { runOp: scriptedRunOp({ "chirp.search": echo("chirp") }) });
  await runPrices(ctx, ["chirp"]);
  const calls = (ctx.runOp as ReturnType<typeof scriptedRunOp>).calls;
  expect(calls.map((c) => (c.args.books as BookArg[]).map((b) => b.title))).toEqual([["Live"]]);
  expect(ctx.state.unknowns).toEqual([{ title: "", authors: "Nobody", retailer: "chirp", format: "audiobook" }]);
  expect(ctx.ledger.retailer("chirp")).toMatchObject({ status: "ok", priced: 1, unknown: 1, skipped: 0 });
});
it("splits a price batch whose request would be too large, and resumes it under the same keys", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["chirp"] } });
  seedTbr(db, Array.from({ length: BOOKS_PER_OP }, (_, i) => ({ title: `${i}${"書".repeat(299)}`, authors: "著".repeat(500) })));
  const ctx = makeRunContext(db, { runOp: scriptedRunOp({ "chirp.search": echo("chirp") }) });
  await runPrices(ctx, ["chirp"]);
  const calls = (ctx.runOp as ReturnType<typeof scriptedRunOp>).calls;
  expect(calls.length).toBeGreaterThan(1);
  expect(ctx.state.batchesDone).toHaveLength(calls.length);
  const again = makeRunContext(db, { runOp: scriptedRunOp({ "chirp.search": echo("chirp") }), state: ctx.state });
  await runPrices(again, ["chirp"]);
  expect((again.runOp as ReturnType<typeof scriptedRunOp>).calls).toEqual([]);
});
it("skips muted books and active unknowns", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["chirp"] } });
  seedTbr(db, [{ title: "Muted", authors: "A" }, { title: "Unknown", authors: "B" }, { title: "Live", authors: "C" }]);
  db.prefs.setMuted({ title: "Muted", authors: "A" }, true, T0);
  db.unknowns.add([{ title: "Unknown", authors: "B", retailer: "chirp", format: "audiobook" }], T0);
  const run = scriptedRunOp({ "chirp.search": echo("chirp") });
  await runPrices(makeRunContext(db, { runOp: run }), ["chirp"]);
  expect((run.calls[0].args.books as BookArg[]).map((b) => b.title)).toEqual(["Live"]);
});
it("Kindle without an ASIN: enriched → unknown, not enriched → skipped", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["kindle"] } });
  seedTbr(db, [{ title: "Enriched", authors: "A" }, { title: "Pending", authors: "B" }]);
  db.tbr.setEnrichment({ title: "Enriched", authors: "A", format: "any" }, { ebookAsin: null, enrichedAt: T0 });
  const ctx = makeRunContext(db, { runOp: scriptedRunOp({}) });
  await runPrices(ctx, ["kindle"]);
  expect(ctx.state.unknowns).toEqual([{ title: "Enriched", authors: "A", retailer: "kindle", format: "ebook" }]);
  expect(ctx.ledger.retailer("kindle")).toMatchObject({ unknown: 1, skipped: 1 });
});
it("resumes from saved cursors and skips finished batches", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["chirp", "audible"] } });
  seedTbr(db, [{ title: "One", authors: "A" }]);
  const ref = queryKey({ title: "One", authors: "A", format: "any" });
  const ctx = makeRunContext(db, { runOp: scriptedRunOp({ "chirp.search": echo("chirp"), "audible.search": echo("audible") }) });
  ctx.state.batchesDone.push(batchKey("audible", [ref])); ctx.state.cursors[batchKey("chirp", [ref])] = "c-7";
  await runPrices(ctx, ["chirp", "audible"]);
  const calls = (ctx.runOp as ReturnType<typeof scriptedRunOp>).calls;
  expect(calls.map((c) => [c.op, c.cursor])).toEqual([["chirp.search", "c-7"]]);
  expect(ctx.state.batchesDone).toContain(batchKey("chirp", [ref])); expect(ctx.state.cursors).toEqual({});
});
it("replayed outcomes count once", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["chirp"] } });
  seedTbr(db, [{ title: "One", authors: "A" }]);
  const ctx = makeRunContext(db, { runOp: scriptedRunOp({ "chirp.search": (c) => { const i = echo("chirp")(c) as { items: Record<string, unknown>[] }; return { items: [...i.items, ...i.items] }; } }) });
  await runPrices(ctx, ["chirp"]);
  expect(ctx.ledger.retailer("chirp").priced).toBe(1);
});
it("a failed batch marks the retailer partial; all failed → failed; auth_expired stops the retailer", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["chirp", "kobo_ebook"] } });
  seedTbr(db, Array.from({ length: BOOKS_PER_OP * 2 }, (_, i) => ({ title: `B${i}`, authors: "X" })));
  const ctx = makeRunContext(db, { runOp: scriptedRunOp({
    "chirp.search": [echo("chirp"), { outcome: { ok: false, code: "upstream_error", retryable: true } }],
    "kobo.search": { outcome: { ok: false, code: "auth_expired", retryable: false } } }) });
  await runPrices(ctx, ["chirp", "kobo_ebook"]);
  expect(ctx.ledger.retailer("chirp")).toMatchObject({ status: "partial", priced: BOOKS_PER_OP, skipped: BOOKS_PER_OP });
  expect(ctx.ledger.retailer("kobo_ebook")).toMatchObject({ status: "failed", error: { code: "auth_expired" } });
  expect((ctx.runOp as ReturnType<typeof scriptedRunOp>).calls.filter((c) => c.op === "kobo.search")).toHaveLength(1);
});
it("Kindle give-up notes the unchecked books once", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["kindle"] } });
  seedTbr(db, [{ title: "A", authors: "X" }, { title: "B", authors: "Y" }]);
  for (const t of ["A", "B"]) db.tbr.setEnrichment({ title: t, authors: t === "A" ? "X" : "Y", format: "any" }, { ebookAsin: `B0000000${t}A`.slice(0, 10), enrichedAt: T0 });
  const progress = recordingProgress();
  const ctx = makeRunContext(db, { progress, runOp: scriptedRunOp({ "kindle.price": { outcome: { ok: false, code: "throttled", retryable: false } } }) });
  await runPrices(ctx, ["kindle"]);
  expect(progress.byRetailer.get("kindle")?.note).toBe("Kindle was busy; 2 books not checked");
  expect(ctx.ledger.summary({ durationMs: 0, tbrCount: 0, dealsFound: 0 }).warnings.filter((w) => w.code === "kindle_throttled")).toHaveLength(1);
});

describe("batchKey", () => {
  it("is the retailer and the 32-bit FNV-1a of the newline-joined refs, in hex", () => {
    expect(batchKey("chirp", [])).toBe("chirp:811c9dc5");
    expect(batchKey("kindle", ["a"])).toBe("kindle:e40c292c");
    expect(batchKey("kindle", ["a", "b"])).not.toBe(batchKey("kindle", ["b", "a"]));
  });
});

/**
 * The same rules over a recording stand-in for the repositories this step reads (Plan 4's are still stubs). Wire
 * items are built only through `priced` and `outcome`, so a change of wire shape touches those helpers.
 */
describe("over a recording database", () => {
  const settingsFor = (trackedRetailers: RetailerCode[], region: RegionCode = "us"): Settings => ({
    region, trackedRetailers, criteria: defaultCriteria(region),
    memberships: { kindleUnlimited: null, audiblePlus: null, koboPlus: null },
    onboarding: { status: "finished", step: "ready", sourcesPicked: [], updatedAt: T0 },
  });
  /** An unknown or skip outcome on the wire (no prices). */
  const outcome = (kind: string, ref: string, extra = {}) => ({ status: kind, key: ref, retailer: "chirp", format: "audiobook", reason: null, ...extra });
  const priced = (ref: string, extra: { retailer?: RetailerCode } & Record<string, unknown> = {}) => pricedFor(ref, extra.retailer ?? "chirp", extra);
  const refsOf = (c: OpCall) => (c.args.books as BookArg[] | undefined)?.map((b) => b.key)
    ?? (c.args.asins as string[] | undefined) ?? (c.args.isbns as string[]);
  const many = (n: number, extra: Partial<TbrBook> = {}) =>
    Array.from({ length: n }, (_, i) => aTbrBook({ title: `B${String(i).padStart(3, "0")}`, authors: "X", ...extra }));

  function setup(books: TbrBook[], tracked: RetailerCode[], script: Partial<Record<OpName, ScriptedOp | ScriptedOp[]>>,
    o: { muted?: string[]; unknown?: ObservationKey[]; rates?: FxRateSet | null; region?: RegionCode; signal?: AbortSignal;
      ledger?: RunLedger } = {}) {
    const db = {
      tx: vi.fn(<T>(fn: () => T): T => fn()),
      tbr: { list: vi.fn(() => books) },
      prefs: { isMuted: vi.fn((b: { title: string }) => (o.muted ?? []).includes(b.title)) },
      unknowns: { activeKeys: vi.fn(() => new Set(o.unknown ?? [])) },
      fx: { latest: vi.fn(() => o.rates ?? null) },
      connections: { setState: vi.fn<ConnectionRepo["setState"]>() },
    };
    const progress = recordingProgress();
    const runOp = scriptedRunOp(script);
    const persist = vi.fn();
    const ctx = makeRunContext(db as unknown as Database, { runOp, settings: settingsFor(tracked, o.region), progress, persist,
      signal: o.signal, ledger: o.ledger });
    const warnings = () => ctx.ledger.summary({ durationMs: 0, tbrCount: 0, dealsFound: 0 }).warnings;
    return { db, ctx, progress, runOp, persist, warnings };
  }

  it("sends each retailer its own refs and args, sorted and batched, with internal copies at Kindle only", async () => {
    const audio = aTbrBook({ title: "Audio", authors: "A", format: "audiobook", audiobookIsbn: "9790000000002" });
    const ebook = aTbrBook({ title: "Ebook", authors: "B", format: "ebook", ebookAsin: "B0EEEEEEEE" });
    const internal = aTbrBook({ title: "Audio", authors: "A", format: "ebook", isInternal: true, ebookAsin: "B0IIIIIIII" });
    const s = setup([audio, ebook, internal], ["kindle", "librofm", "kobo_ebook", "chirp"], {});
    await runPrices(s.ctx, ["kindle", "librofm", "kobo_ebook", "chirp"]);
    expect(s.runOp.calls.map((c) => [c.op, c.retailer, c.args, c.cursor])).toEqual([
      ["kindle.price", "kindle", { asins: ["B0EEEEEEEE", "B0IIIIIIII"] }, null],
      ["librofm.price", "librofm", { isbns: ["9790000000002"] }, null],
      ["kobo.search", "kobo_ebook", { books: [bookArg(ebook)], format: "ebook" }, null],
      ["chirp.search", "chirp", { books: [bookArg(audio)] }, null],
    ]);
    expect(s.progress.byRetailer.get("kindle")?.total).toBe(2);
  });

  it("builds candidates from the TBR row, with fallback currency, Libro.fm list price fallback and custom deals", async () => {
    const book = aTbrBook({ title: "One", authors: "A", audiobookIsbn: "9790000000001", ebookAsin: "B0AAAAAAAA",
      audiobookListPrice: { amount: 2000, currency: "USD" }, imageUrl: "https://img/own.jpg" });
    const rates: FxRateSet = { date: "2026-12-10", perEur: { USD: 1.25, GBP: 0.5 } };
    const s = setup([book], ["librofm", "kindle", "audible"], {
      "librofm.price": (c) => ({ items: [priced(refsOf(c)[0], { retailer: "librofm", currency: "GBP", listPrice: null, currentPrice: 300 })] }),
      "kindle.price": (c) => ({ items: [priced(refsOf(c)[0], { retailer: "kindle", currency: null, altPrice: 0, productUrl: "https://k/1" })] }),
      "audible.search": (c) => ({ items: [priced(refsOf(c)[0], { retailer: "audible", currency: "GBP", listPrice: null, plusCatalog: true })] }),
    }, { rates, region: "uk" });
    await runPrices(s.ctx, ["librofm", "kindle", "audible"]);
    const by = (r: RetailerCode) => s.ctx.state.candidates.find((c) => c.retailer === r);
    expect(by("librofm")).toEqual({ title: "One", authors: "A", retailer: "librofm", format: "audiobook", currency: "GBP",
      listPrice: 800, currentPrice: 300, altPrice: null, audiblePlus: false, productUrl: null, imageUrl: null, isInternal: false, customDeal: null });
    expect(by("kindle")).toMatchObject({ format: "ebook", currency: "GBP", listPrice: 2000, currentPrice: 900, altPrice: 0,
      productUrl: "https://k/1", customDeal: null });
    expect(by("audible")).toMatchObject({ listPrice: 0, audiblePlus: true });
    for (const r of ["librofm", "kindle", "audible"] as const) expect(s.ctx.ledger.retailer(r)).toMatchObject({ status: "ok", priced: 1 });
  });

  it("the Libro.fm list price fallback uses the amount as is in the same currency, and reports none when it can't convert", async () => {
    const book = (title: string, currency: "USD" | "GBP") => aTbrBook({ title, authors: "A",
      audiobookIsbn: title === "Same" ? "9790000000001" : "9790000000002",
      audiobookListPrice: { amount: 1500, currency } });
    const s = setup([book("Same", "USD"), book("Other", "GBP")], ["librofm"], {
      "librofm.price": (c) => ({ items: refsOf(c).map((ref) => priced(ref, { retailer: "librofm", currency: "USD", listPrice: null })) }) });
    await runPrices(s.ctx, ["librofm"]);
    expect(s.ctx.state.candidates.map((c) => [c.title, c.listPrice])).toEqual([["Same", 1500], ["Other", 0]]);
  });

  it("filters by format, mute and active unknowns", async () => {
    const books = [aTbrBook({ title: "Ebook", authors: "A", format: "ebook" }), aTbrBook({ title: "Muted", authors: "A" }),
      aTbrBook({ title: "Unknown", authors: "A" }), aTbrBook({ title: "Live", authors: "A" })];
    const s = setup(books, ["chirp"], {}, { muted: ["Muted"],
      unknown: [observationKey({ title: "Unknown", authors: "A", retailer: "chirp", format: "audiobook" })] });
    await runPrices(s.ctx, ["chirp"]);
    expect((s.runOp.calls[0].args.books as BookArg[]).map((b) => b.title)).toEqual(["Live"]);
  });

  it("saves checkpoints, then marks the batch done; a replay replaces the candidate and counts once", async () => {
    const s = setup([aTbrBook({ title: "One", authors: "A" })], ["chirp"], { "chirp.search": (c) => ({
      items: [priced(refsOf(c)[0], { currentPrice: 900 }), priced(refsOf(c)[0], { currentPrice: 800 })], checkpoints: ["c-1", "c-2"] }) });
    const ref = queryKey({ title: "One", authors: "A", format: "any" });
    const cursors: (string | undefined)[] = [];
    s.persist.mockImplementation(() => cursors.push(s.ctx.state.cursors[batchKey("chirp", [ref])]));
    await runPrices(s.ctx, ["chirp"]);
    expect(cursors).toEqual(["c-1", "c-2", undefined]);
    expect(s.ctx.state.batchesDone).toEqual([batchKey("chirp", [ref])]);
    expect(s.ctx.state.candidates.map((c) => c.currentPrice)).toEqual([800]);
    expect(s.ctx.ledger.retailer("chirp")).toMatchObject({ priced: 1 });
    expect(s.progress.byRetailer.get("chirp")).toMatchObject({ phase: "prices", done: 1, total: 1 });
  });

  it("a checkpoint that repeats the saved cursor saves nothing", async () => {
    const ref = queryKey({ title: "One", authors: "A", format: "any" });
    const s = setup([aTbrBook({ title: "One", authors: "A" })], ["chirp"], { "chirp.search": (c) => ({
      items: [priced(refsOf(c)[0])], checkpoints: ["c-1", "c-1", "c-2"] }) });
    s.ctx.state.cursors[batchKey("chirp", [ref])] = "c-1"; // resumed from c-1
    const cursors: (string | undefined)[] = [];
    s.persist.mockImplementation(() => cursors.push(s.ctx.state.cursors[batchKey("chirp", [ref])]));
    await runPrices(s.ctx, ["chirp"]);
    expect(cursors).toEqual(["c-2", undefined]);
  });

  it("counts a candidate already in the resume state once, and replaces it", async () => {
    const s = setup([aTbrBook({ title: "One", authors: "A" })], ["chirp"], { "chirp.search": (c) => ({ items: [priced(refsOf(c)[0])] }) });
    s.ctx.state.candidates.push({ title: "One", authors: "A", retailer: "chirp", format: "audiobook", currency: "USD", listPrice: 1,
      currentPrice: 1, altPrice: null, audiblePlus: false, productUrl: null, imageUrl: null, isInternal: false, customDeal: null });
    await runPrices(s.ctx, ["chirp"]);
    expect(s.ctx.state.candidates).toHaveLength(1);
    expect(s.ctx.state.candidates[0].currentPrice).toBe(900);
    expect(s.ctx.ledger.retailer("chirp").priced).toBe(1);
  });

  it("unknown and skip outcomes go to the unknowns and the skipped count; a skip makes the retailer partial", async () => {
    const u = aTbrBook({ title: "U", authors: "A" }), sk = aTbrBook({ title: "S", authors: "A" });
    const s = setup([u, sk, aTbrBook({ title: "M", authors: "A" })],
      ["chirp"], { "chirp.search": (c) => ({ items: [{ nope: 1 }, ...refsOf(c).map((ref) =>
        ref === queryKey(u) ? outcome("unknown", ref) : ref === queryKey(sk) ? outcome("skip", ref) : priced(ref, { currentPrice: 100 }))] }) });
    await runPrices(s.ctx, ["chirp"]);
    expect(s.ctx.state.unknowns).toEqual([{ title: "U", authors: "A", retailer: "chirp", format: "audiobook" }]);
    expect(s.ctx.ledger.retailer("chirp")).toMatchObject({ status: "partial", priced: 1, unknown: 1, skipped: 1 });
    expect(s.warnings().map((w) => [w.code, w.message])).toEqual([["malformed_item", "Some Chirp results couldn't be read and were skipped"],
      ["price_skipped", "Chirp skipped some books this time"]]);
  });

  it("a failed batch warns once and skips its unanswered books; every batch failing leaves it partial when some priced", async () => {
    const fail = { items: [] as Record<string, unknown>[], outcome: { ok: false, code: "upstream_error", retryable: true } } as const;
    const s = setup(many(BOOKS_PER_OP * 2), ["chirp"], { "chirp.search": [
      (c) => ({ ...fail, items: [priced(refsOf(c)[0])] }), fail] });
    await runPrices(s.ctx, ["chirp"]);
    expect(s.ctx.ledger.retailer("chirp")).toMatchObject({ status: "partial", priced: 1, skipped: BOOKS_PER_OP * 2 - 1, error: null });
    expect(s.warnings().map((w) => w.code)).toEqual(["price_failed"]);
    expect(s.ctx.state.batchesDone).toEqual([]);
    const none = setup(many(3), ["chirp"], { "chirp.search": fail });
    await runPrices(none.ctx, ["chirp"]);
    expect(none.ctx.ledger.retailer("chirp")).toMatchObject({ status: "failed", priced: 0, skipped: 3,
      error: { code: "upstream_error", message: "Some Chirp prices couldn't be checked" } });
    expect(none.progress.byRetailer.get("chirp")?.phase).toBe("failed");
  });

  it("a failed batch and skipped books in another give one warning, not two saying the same thing", async () => {
    const fail = { items: [] as Record<string, unknown>[], outcome: { ok: false, code: "upstream_error", retryable: true } } as const;
    const s = setup(many(BOOKS_PER_OP * 2), ["chirp"], { "chirp.search": [
      (c) => ({ items: refsOf(c).map((ref, i) => (i === 0 ? priced(ref) : outcome("skip", ref, { reason: "throttled" }))) }), fail] });
    await runPrices(s.ctx, ["chirp"]);
    expect(s.ctx.ledger.retailer("chirp")).toMatchObject({ status: "partial", priced: 1, skipped: BOOKS_PER_OP * 2 - 1 });
    expect(s.warnings().map((w) => w.code)).toEqual(["price_failed"]);
  });

  it("Kindle give-up starts no more batches and counts every unchecked book", async () => {
    const s = setup(many(BOOKS_PER_OP * 2 + 1, { ebookAsin: null }).map((b, i) => ({ ...b, ebookAsin: `B${String(i).padStart(9, "0")}` })),
      ["kindle"], { "kindle.price": { outcome: { ok: false, code: "throttled", retryable: false } } });
    await runPrices(s.ctx, ["kindle"]);
    expect(s.runOp.calls).toHaveLength(2);
    expect(s.progress.byRetailer.get("kindle")?.note).toBe(`Kindle was busy; ${BOOKS_PER_OP * 2 + 1} books not checked`);
    expect(s.ctx.ledger.retailer("kindle")).toMatchObject({ status: "failed", skipped: BOOKS_PER_OP * 2 + 1, error: { code: "throttled" } });
    expect(s.warnings().map((w) => w.code)).toEqual(["kindle_throttled"]);
  });

  it("books not matched yet mark the retailer partial with a warning; when no book reached a batch it fails", async () => {
    const pending = aTbrBook({ title: "Pending", authors: "A" });
    const none = setup([pending], ["kindle"], {});
    await runPrices(none.ctx, ["kindle"]);
    expect(none.runOp.calls).toEqual([]);
    expect(none.ctx.ledger.retailer("kindle")).toMatchObject({ status: "failed", priced: 0, skipped: 1,
      error: { code: "match_failed", message: "Some Kindle books couldn't be matched; they'll be tried next check" } });
    expect(none.warnings().map((w) => w.code)).toEqual(["match_failed"]);

    const mixed = setup([pending, aTbrBook({ title: "Matched", authors: "A", ebookAsin: "B0MATCHED0" })], ["kindle"],
      { "kindle.price": (c) => ({ items: [priced(refsOf(c)[0], { retailer: "kindle" })] }) });
    await runPrices(mixed.ctx, ["kindle"]);
    expect(mixed.ctx.ledger.retailer("kindle")).toMatchObject({ status: "partial", priced: 1, skipped: 1 });

    const gone = setup([aTbrBook({ title: "Gone", authors: "A", enrichedAt: T0 })], ["kindle"], {});
    await runPrices(gone.ctx, ["kindle"]);
    expect(gone.ctx.ledger.retailer("kindle")).toMatchObject({ status: "ok", unknown: 1, skipped: 0 });
    expect(gone.warnings()).toEqual([]);
  });

  it("a resumed run sets the counts from the run state instead of adding to the restored ones", async () => {
    const one = aTbrBook({ title: "One", authors: "A" }), two = aTbrBook({ title: "Two", authors: "A" });
    const ledger = new RunLedger({ now: () => T0 });
    Object.assign(ledger.retailer("chirp"), { priced: 1, unknown: 0, skipped: 2 });   // the summary saved before the reload
    const s = setup([one, two], ["chirp"], { "chirp.search": { outcome: { ok: false, code: "upstream_error", retryable: true } } }, { ledger });
    s.ctx.state.candidates.push({ title: "One", authors: "A", retailer: "chirp", format: "audiobook", currency: "USD", listPrice: 2000,
      currentPrice: 900, altPrice: null, audiblePlus: false, productUrl: null, imageUrl: null, isInternal: false, customDeal: null });
    await runPrices(s.ctx, ["chirp"]);
    expect(s.runOp.calls).toHaveLength(1);
    expect(ledger.retailer("chirp")).toMatchObject({ status: "partial", priced: 1, unknown: 0, skipped: 1 });
    expect(s.progress.byRetailer.get("chirp")).toMatchObject({ done: 1, total: 2 });
  });

  it("auth_expired at one Kobo retailer stops its sibling's next batches, with one warning for Kobo", async () => {
    const s = setup(many(BOOKS_PER_OP * 2), ["kobo_ebook", "kobo_audiobook"], { "kobo.search": (c) => (c.args.format === "ebook"
      ? { outcome: { ok: false, code: "auth_expired", retryable: false } }
      : { items: refsOf(c).map((ref) => priced(ref, { retailer: "kobo_audiobook" })) }) });
    await runPrices(s.ctx, ["kobo_ebook", "kobo_audiobook"]);
    expect(s.runOp.calls.map((c) => c.args.format)).toEqual(["ebook", "audiobook"]);
    expect(s.ctx.ledger.retailer("kobo_ebook")).toMatchObject({ status: "failed", error: { code: "auth_expired" } });
    expect(s.ctx.ledger.retailer("kobo_audiobook")).toMatchObject({ status: "partial", priced: BOOKS_PER_OP, skipped: BOOKS_PER_OP });
    expect(s.warnings().filter((w) => w.code === "auth_expired").map((w) => w.retailer)).toEqual(["kobo_ebook"]);
  });

  it("a Chirp auth_expired while pricing doesn't stop Chirp: the connection goes expired and pricing goes on (ruling)", async () => {
    const s = setup(many(BOOKS_PER_OP * 2), ["chirp"], { "chirp.search": [{ outcome: { ok: false, code: "auth_expired", retryable: false } },
      (c) => ({ items: refsOf(c).map((ref) => priced(ref)) })] });
    await runPrices(s.ctx, ["chirp"]);
    expect(s.runOp.calls).toHaveLength(2);
    expect(s.ctx.ledger.retailer("chirp")).toMatchObject({ status: "partial", priced: BOOKS_PER_OP, error: null });
    expect(s.db.connections.setState).toHaveBeenCalledWith("chirp", "expired");
    expect(s.warnings().map((w) => w.code)).toEqual(["chirp_signin_expired", "price_failed"]);
  });

  it("Chirp dropping a rejected sign-in mid-search (an auth_expired warning line) marks it expired and warns to reconnect", async () => {
    const s = setup(many(2), ["chirp"], { "chirp.search": (c) => ({ items: refsOf(c).map((ref) => priced(ref)),
      outcome: { warnings: [{ code: "auth_expired", message: "auth_expired" }] } }) });
    await runPrices(s.ctx, ["chirp"]);
    expect(s.ctx.ledger.retailer("chirp")).toMatchObject({ status: "ok", priced: 2 });
    expect(s.db.connections.setState).toHaveBeenCalledWith("chirp", "expired");
    expect(s.warnings().map((w) => w.code)).toEqual(["chirp_signin_expired"]);
  });

  it("drops outcomes for another retailer or for a key that wasn't sent, with one warning", async () => {
    const s = setup([aTbrBook({ title: "One", authors: "A" })], ["chirp"], { "chirp.search": (c) => ({ items: [
      priced(refsOf(c)[0], { retailer: "audible" }), priced("b-not-sent"), priced(refsOf(c)[0])] }) });
    await runPrices(s.ctx, ["chirp"]);
    expect(s.ctx.state.candidates.map((c) => c.retailer)).toEqual(["chirp"]);
    expect(s.ctx.ledger.retailer("chirp")).toMatchObject({ status: "ok", priced: 1 });
    expect(s.warnings().map((w) => w.code)).toEqual(["malformed_item"]);
  });

  it("every book skipped as throttled in batches that succeed: partial, says why, and the run doesn't succeed", async () => {
    const s = setup(many(3), ["audible"], { "audible.search": (c) => ({ items: refsOf(c).map((ref) =>
      outcome("skip", ref, { retailer: "audible", reason: "throttled" })) }) });
    await runPrices(s.ctx, ["audible"]);
    expect(s.ctx.ledger.retailer("audible")).toMatchObject({ status: "partial", priced: 0, skipped: 3, error: null });
    expect(s.warnings().map((w) => [w.code, w.message])).toEqual([["price_skipped", "Audible was busy and skipped every book this time"]]);
    expect(decideStatus(s.ctx.ledger.summary({ durationMs: 0, tbrCount: 3, dealsFound: 0 }), ["audible"]))
      .toEqual({ status: "failed", error: "nothing_priced" });
  });

  it("some books skipped: partial, with the most common reason; no_offer is an answer and stays quiet", async () => {
    const books = many(4);
    const s = setup(books, ["audible"], { "audible.search": (c) => ({ items: refsOf(c).map((ref, i) => (i === 0
      ? priced(ref, { retailer: "audible" })
      : outcome("skip", ref, { retailer: "audible", reason: i === 3 ? "throttled" : "unavailable" }))) }) });
    await runPrices(s.ctx, ["audible"]);
    expect(s.ctx.ledger.retailer("audible")).toMatchObject({ status: "partial", priced: 1, skipped: 3 });
    expect(s.warnings().map((w) => w.message)).toEqual(["Audible couldn't be reached for some books this time"]);

    const noOffer = setup(many(2), ["audible"], { "audible.search": (c) => ({ items: refsOf(c).map((ref, i) => (i === 0
      ? priced(ref, { retailer: "audible" }) : outcome("skip", ref, { retailer: "audible", reason: "no_offer" }))) }) });
    await runPrices(noOffer.ctx, ["audible"]);
    expect(noOffer.ctx.ledger.retailer("audible")).toMatchObject({ status: "ok", priced: 1, skipped: 1 });
    expect(noOffer.warnings()).toEqual([]);
  });

  it("a Kindle give-up in matching and in pricing sends one warning with the full count", async () => {
    const asin = (i: number) => `B${String(i).padStart(9, "0")}`;
    const books = [...many(2), ...many(3).map((b, i) => ({ ...b, title: `K${i}`, ebookAsin: asin(i) }))];
    const s = setup(books, ["kindle"], { "kindle.price": { outcome: { ok: false, code: "throttled", retryable: false } } });
    markKindleGaveUp(s.ctx);
    s.ctx.progress.retailer("kindle", { note: "Kindle was busy; 2 books not checked" });
    await runPrices(s.ctx, ["kindle"]);
    expect(s.warnings().map((w) => [w.code, w.message])).toEqual([["kindle_throttled", "Kindle was busy; 5 books not checked"]]);
    expect(s.progress.byRetailer.get("kindle")?.note).toBe("Kindle was busy; 5 books not checked");
    expect(s.ctx.ledger.retailer("kindle")).toMatchObject({ status: "failed", skipped: 5 });

    const matchingOnly = setup(many(2), ["kindle"], {});
    markKindleGaveUp(matchingOnly.ctx);
    await runPrices(matchingOnly.ctx, ["kindle"]);
    expect(matchingOnly.warnings().map((w) => [w.code, w.message])).toEqual([["kindle_throttled", "Kindle was busy; 2 books not checked"]]);
  });

  it("auth_expired after a retailer priced books leaves it partial, still warned once", async () => {
    const s = setup(many(BOOKS_PER_OP * 2), ["kobo_ebook"], { "kobo.search": [
      (c) => ({ items: refsOf(c).map((ref) => priced(ref, { retailer: "kobo_ebook" })) }),
      { outcome: { ok: false, code: "auth_expired", retryable: false } }] });
    await runPrices(s.ctx, ["kobo_ebook"]);
    expect(s.ctx.ledger.retailer("kobo_ebook")).toMatchObject({ status: "partial", priced: BOOKS_PER_OP, skipped: BOOKS_PER_OP, error: null });
    expect(s.warnings().map((w) => [w.code, w.retailer])).toEqual([["auth_expired", "kobo_ebook"]]);
  });

  it("shows the op's own warnings in plain words, and only when this step said nothing more specific", async () => {
    const line = [{ code: "slow_upstream", message: "upstream 503 via proxy" }];
    const quiet = setup(many(1), ["chirp"], { "chirp.search": (c) => ({ items: refsOf(c).map((ref) => priced(ref)), outcome: { warnings: line } }) });
    await runPrices(quiet.ctx, ["chirp"]);
    expect(quiet.warnings().map((w) => [w.code, w.message])).toEqual([["slow_upstream", "Some Chirp results may be incomplete this time"]]);
    const failed = setup(many(1), ["chirp"], { "chirp.search": { outcome: { ok: false, code: "upstream_error", retryable: true, warnings: line } } });
    await runPrices(failed.ctx, ["chirp"]);
    expect(failed.warnings().map((w) => w.code)).toEqual(["price_failed"]);
  });

  it("a fatal outcome starts no more batches and rejects; an aborted run starts none", async () => {
    const s = setup(many(BOOKS_PER_OP * 3), ["chirp"], { "chirp.search": { outcome: { ok: false, code: "disabled", retryable: false } } });
    await expect(runPrices(s.ctx, ["chirp"])).rejects.toThrow(/^disabled/);
    expect(s.runOp.calls).toHaveLength(2);
    const ac = new AbortController();
    ac.abort();
    const a = setup(many(3), ["chirp"], {}, { signal: ac.signal });
    await runPrices(a.ctx, ["chirp"]);
    expect(a.runOp.calls).toHaveLength(0);
  });
});
