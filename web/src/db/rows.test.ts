// @vitest-environment node
import { describe, expect, it } from "vitest";
import { RETAILERS, searchText, type RunSummary, type SyncAttempt } from "../core";
import {
  clampWindow, readFxHistory, recordSyncAttempt, syncStatusFrom, toLibraryExport, toObservation, toRun, toTbrBook,
  toWishlistItem,
} from "./rows";
import { aTbrBook, aWishlistItem, anObservation } from "./testing/builders";
import { seed } from "./testing/seed";
import { T0, openTestDatabase } from "./testing/testDb";

const DUNE = { title: "Dune", authors: "Frank Herbert" };
const EMMA = { title: "Emma", authors: "Jane Austen" };

describe("rows and seeds", () => {
  it("seed.wishlist and toWishlistItem round-trip, and derived columns are set", async () => {
    const db = await openTestDatabase();
    const a = aWishlistItem();
    const b = aWishlistItem({
      ...EMMA, origin: "retailer:audible", format: "audiobook", audiobookIsbn: "9780000000002", ebookAsin: "B00X",
      imageUrl: "https://img/e.jpg", firstSeen: T0 - 10, lastSeen: T0 + 10,
    });
    seed(db).wishlist(a, b);
    expect(db.sql.all("SELECT * FROM wishlist_item ORDER BY id").map(toWishlistItem)).toEqual([a, b]);
    expect(db.sql.get("SELECT match_key, search_text FROM wishlist_item WHERE title = 'Dune'")).toEqual({
      match_key: "Dune\u001ffrankherbert",
      search_text: searchText(DUNE),
    });
  });

  it("seed.tbr round-trips audiobookListPrice as Money and null", async () => {
    const db = await openTestDatabase();
    const plain = aTbrBook();
    const priced = aTbrBook({
      ...EMMA, format: "audiobook", isInternal: true, audiobookListPrice: { amount: 1999, currency: "USD" }, enrichedAt: T0,
    });
    seed(db).tbr(plain, priced);
    expect(db.sql.all("SELECT * FROM tbr_book ORDER BY title").map(toTbrBook)).toEqual([plain, priced]);
    expect(db.sql.value("SELECT match_key FROM tbr_book WHERE title = 'Emma'")).toBe("Emma\u001fjaneausten");
  });

  it("seed.observations round-trips customDeal null and set", async () => {
    const db = await openTestDatabase();
    const plain = anObservation();
    const custom = anObservation({
      retailer: "kindle", format: "ebook", isInternal: true, isHeartbeat: true, productUrl: "https://k/1",
      customDeal: { type: "Kindle Unlimited", details: "Included", overridePriceEnforcement: true },
    });
    const ids = seed(db).observations(plain, custom);
    expect(ids).toHaveLength(2);
    expect(db.sql.all("SELECT * FROM price_observation ORDER BY id").map(toObservation)).toEqual([
      { id: ids[0], ...plain },
      { id: ids[1], ...custom },
    ]);
  });

  it("seed.run round-trips summary JSON and resume verbatim", async () => {
    const db = await openTestDatabase();
    const summary: RunSummary = { retailers: {}, warnings: [], durationMs: 12, proxyCalls: 3, dealsFound: 1, tbrCount: 4 };
    const run = seed(db).run({ summary, resume: '{"step":"prices", "n":1}' });
    expect(run).toMatchObject({ status: "succeeded", startedAt: T0, summary, resume: '{"step":"prices", "n":1}' });
    expect(toRun(db.sql.get("SELECT * FROM run WHERE id = ?", [run.id])!)).toEqual(run);
    expect(seed(db).run({ status: "running" })).toMatchObject({ status: "running", finishedAt: null, summary: null });
  });

  it("readFxHistory groups by date ascending", async () => {
    const db = await openTestDatabase();
    seed(db).fx(
      { date: "2026-11-30", perEur: { USD: 1.05, GBP: 0.85 } },
      { date: "2026-06-01", perEur: { USD: 1.1 } },
    );
    expect(readFxHistory(db.sql)).toEqual([
      { date: "2026-06-01", perEur: { USD: 1.1 } },
      { date: "2026-11-30", perEur: { GBP: 0.85, USD: 1.05 } },
    ]);
    expect(db.sql.value("SELECT DISTINCT fetched_at FROM fx_rate")).toBe(T0);
  });

  it("seed.exportList inserts the export and its export:<id> rows in file order", async () => {
    const db = await openTestDatabase();
    const s = seed(db);
    const first = s.exportList({ displayName: "Book club" }, [EMMA, DUNE]);
    const second = s.exportList({ kind: "storygraph", importedAt: T0 + 1 }, [DUNE]);
    expect(first).toMatchObject({ kind: "goodreads", displayName: "Book club", importedAt: T0, totalRows: 2, toReadRows: 2 });
    expect(second.id).toBeGreaterThan(first.id);
    expect(toLibraryExport(db.sql.get("SELECT * FROM library_export WHERE id = ?", [first.id])!)).toEqual(first);
    expect(db.sql.all("SELECT * FROM wishlist_item WHERE origin = ? ORDER BY id", [`export:${first.id}`]).map(toWishlistItem))
      .toEqual([
        aWishlistItem({ ...EMMA, origin: `export:${first.id}` }),
        aWishlistItem({ ...DUNE, origin: `export:${first.id}` }),
      ]);
    expect(db.sql.value("SELECT count(*) FROM wishlist_item WHERE origin = ?", [`export:${second.id}`])).toBe(1);
  });

  it("syncStatusFrom reports every retailer in RETAILERS order", async () => {
    const db = await openTestDatabase();
    const s = seed(db);
    s.sync("library_sync", { retailer: "audible", at: T0, ok: true, kind: "full", count: 10, details: null });
    s.sync("library_sync", { retailer: "audible", at: T0 + 1, ok: false, kind: "incremental", count: null, details: "network: offline" });
    s.sync("wishlist_sync", { retailer: "kindle", at: T0, ok: true, kind: "full", count: 1, details: null });
    const status = syncStatusFrom(db.sql, "library_sync");
    expect(status.map((x) => x.retailer)).toEqual(RETAILERS);
    expect(status[0]).toEqual({
      retailer: "audible", lastOkAt: T0, lastFullOkAt: T0, lastAttemptAt: T0 + 1, lastAttemptOk: false, details: "network: offline",
    });
    expect(status[1]).toEqual({
      retailer: "kindle", lastOkAt: null, lastFullOkAt: null, lastAttemptAt: null, lastAttemptOk: null, details: null,
    });
    expect(syncStatusFrom(db.sql, "wishlist_sync")[1]).toMatchObject({ retailer: "kindle", lastOkAt: T0, lastAttemptOk: true });
  });

  it("recordSyncAttempt keeps the newest 20 attempts per retailer", async () => {
    const db = await openTestDatabase();
    const attempt = (retailer: SyncAttempt["retailer"], at: number): SyncAttempt =>
      ({ retailer, at, ok: true, kind: "full", count: 0, details: null });
    for (let i = 0; i < 25; i++) recordSyncAttempt(db.sql, "wishlist_sync", attempt("audible", T0 + i));
    recordSyncAttempt(db.sql, "wishlist_sync", attempt("chirp", T0));
    expect(db.sql.value("SELECT count(*) FROM wishlist_sync WHERE retailer = 'audible'")).toBe(20);
    expect(db.sql.value("SELECT min(at) FROM wishlist_sync WHERE retailer = 'audible'")).toBe(T0 + 5);
    expect(db.sql.value("SELECT count(*) FROM wishlist_sync WHERE retailer = 'chirp'")).toBe(1);
    expect(db.sql.value("SELECT count(*) FROM library_sync")).toBe(0);
  });

  it("recordSyncAttempt never trims away the newest successful attempts", async () => {
    const db = await openTestDatabase();
    const attempt = (at: number, ok: boolean, kind: SyncAttempt["kind"]): SyncAttempt =>
      ({ retailer: "kindle", at, ok, kind, count: ok ? 3 : null, details: ok ? null : "network: offline" });
    recordSyncAttempt(db.sql, "library_sync", attempt(T0, true, "full"));
    recordSyncAttempt(db.sql, "library_sync", attempt(T0 + 1, true, "incremental"));
    for (let i = 2; i < 30; i++) recordSyncAttempt(db.sql, "library_sync", attempt(T0 + i, false, "incremental"));
    expect(db.sql.value("SELECT count(*) FROM library_sync WHERE retailer = 'kindle'")).toBe(22);
    expect(syncStatusFrom(db.sql, "library_sync")[1]).toEqual({
      retailer: "kindle", lastOkAt: T0 + 1, lastFullOkAt: T0, lastAttemptAt: T0 + 29, lastAttemptOk: false,
      details: "network: offline",
    });
    // A newer success replaces the kept one.
    recordSyncAttempt(db.sql, "library_sync", attempt(T0 + 30, true, "full"));
    expect(db.sql.value("SELECT count(*) FROM library_sync WHERE retailer = 'kindle'")).toBe(20);
    expect(syncStatusFrom(db.sql, "library_sync")[1]).toMatchObject({ lastOkAt: T0 + 30, lastFullOkAt: T0 + 30 });
  });

  it("clampWindow bounds offset and limit", () => {
    expect(clampWindow({ offset: -3, limit: 900 })).toEqual({ offset: 0, limit: 500 });
    expect(clampWindow({ offset: 2.7, limit: 0 })).toEqual({ offset: 2, limit: 1 });
    expect(clampWindow({ offset: 40, limit: 25 })).toEqual({ offset: 40, limit: 25 });
  });
});
