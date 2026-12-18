// @vitest-environment node
import { describe, expect, it } from "vitest";
import { RETAILERS, type BookKey, type WishlistItemInput } from "../../core";
import { bookColumns } from "../rows";
import { aWishlistItem } from "../testing/builders";
import { seed } from "../testing/seed";
import { T0, openTestDatabase, type TestDatabase } from "../testing/testDb";

const DAY = 86_400_000;
const DUNE: BookKey = { title: "Dune", authors: "Frank Herbert" };
const EMMA: BookKey = { title: "Emma", authors: "Jane Austen" };
const ULYSSES: BookKey = { title: "Ulysses", authors: "James Joyce" };

const input = (p: Partial<WishlistItemInput> = {}): WishlistItemInput => ({
  ...DUNE, format: "audiobook", audiobookIsbn: null, ebookAsin: null, imageUrl: null, ...p,
});
const rowsOf = (db: TestDatabase, origin: string) =>
  db.sql.all("SELECT * FROM wishlist_item WHERE origin = ? ORDER BY id", [origin]);

describe("WishlistRepo", () => {
  it("upsertRetailer adds rows under retailer:<code> and counts added and updated", async () => {
    const db = await openTestDatabase();
    expect(
      db.wishlist.upsertRetailer("audible", [input(), input({ ...EMMA, audiobookIsbn: "9780000000001" })], T0),
    ).toEqual({ added: 2, updated: 0 });
    expect(db.wishlist.listForTbr(["audible"])).toEqual([
      { origin: "retailer:audible", ...DUNE, format: "audiobook", audiobookIsbn: null, ebookAsin: null, imageUrl: null,
        firstSeen: T0, lastSeen: T0 },
      { origin: "retailer:audible", ...EMMA, format: "audiobook", audiobookIsbn: "9780000000001", ebookAsin: null,
        imageUrl: null, firstSeen: T0, lastSeen: T0 },
    ]);
    expect(db.sql.all("SELECT match_key, search_text FROM wishlist_item ORDER BY id")).toEqual([
      bookColumns(DUNE), bookColumns(EMMA),
    ]);
    expect(db.wishlist.upsertRetailer("audible", [input(), input(ULYSSES)], T0 + 1)).toEqual({ added: 1, updated: 1 });
    expect(db.wishlist.upsertRetailer("kindle", [input({ format: "ebook" })], T0)).toEqual({ added: 1, updated: 0 });
    expect(rowsOf(db, "retailer:kindle")).toHaveLength(1);
  });

  it("a later upsert bumps lastSeen, keeps firstSeen and fills ids", async () => {
    const db = await openTestDatabase();
    db.wishlist.upsertRetailer("audible", [input({ audiobookIsbn: "9780000000001", imageUrl: null })], T0);
    db.wishlist.upsertRetailer(
      "audible", [input({ audiobookIsbn: null, ebookAsin: "B000000001", imageUrl: "https://img/dune.jpg" })], T0 + DAY,
    );
    expect(db.wishlist.listForTbr(["audible"])).toEqual([
      { origin: "retailer:audible", ...DUNE, format: "audiobook", audiobookIsbn: "9780000000001",
        ebookAsin: "B000000001", imageUrl: "https://img/dune.jpg", firstSeen: T0, lastSeen: T0 + DAY },
    ]);
    db.wishlist.upsertRetailer("audible", [input({ audiobookIsbn: "9780000000002" })], T0 + 2 * DAY);
    expect(db.wishlist.listForTbr(["audible"])[0]).toMatchObject({
      audiobookIsbn: "9780000000002", ebookAsin: "B000000001", imageUrl: "https://img/dune.jpg",
      firstSeen: T0, lastSeen: T0 + 2 * DAY,
    });
  });

  it("rows missing from a later upsert keep their lastSeen", async () => {
    const db = await openTestDatabase();
    db.wishlist.upsertRetailer("audible", [input(), input(EMMA)], T0);
    db.wishlist.upsertRetailer("audible", [input()], T0 + DAY);
    expect(db.wishlist.listForTbr(["audible"]).map((i) => [i.title, i.lastSeen])).toEqual([
      ["Dune", T0 + DAY],
      ["Emma", T0],
    ]);
  });

  it("does not touch other origins", async () => {
    const db = await openTestDatabase();
    const e = seed(db).exportList({}, [DUNE]);
    const before = rowsOf(db, `export:${e.id}`);
    db.wishlist.upsertRetailer("audible", [input({ format: "any" })], T0 + DAY);
    expect(rowsOf(db, `export:${e.id}`)).toEqual(before);
  });

  it("duplicate items in one call are stored once", async () => {
    const db = await openTestDatabase();
    expect(
      db.wishlist.upsertRetailer("audible", [input({ audiobookIsbn: "9780000000001" }), input({ audiobookIsbn: "9780000000002" })], T0),
    ).toEqual({ added: 1, updated: 0 });
    expect(db.wishlist.listForTbr(["audible"])).toEqual([
      expect.objectContaining({ ...DUNE, format: "audiobook", audiobookIsbn: "9780000000002" }),
    ]);
  });

  it("the same book in two formats is two rows", async () => {
    const db = await openTestDatabase();
    expect(db.wishlist.upsertRetailer("kobo_ebook", [input({ format: "ebook" }), input({ format: "any" })], T0)).toEqual({
      added: 2, updated: 0,
    });
  });

  it("partial marks every row of that source, and a later full upsert clears it", async () => {
    const db = await openTestDatabase();
    const flags = () =>
      db.sql.all("SELECT origin, title, partial_source FROM wishlist_item ORDER BY id").map((r) => Object.values(r));
    db.wishlist.upsertRetailer("chirp", [input(), input(EMMA)], T0);
    db.wishlist.upsertRetailer("audible", [input()], T0);
    expect(flags()).toEqual([["retailer:chirp", "Dune", 0], ["retailer:chirp", "Emma", 0], ["retailer:audible", "Dune", 0]]);

    // Emma is missing from the partial fetch but belongs to the same source, so she is flagged too.
    expect(db.wishlist.upsertRetailer("chirp", [input()], T0 + 1, { partial: true })).toEqual({ added: 0, updated: 1 });
    expect(flags()).toEqual([["retailer:chirp", "Dune", 1], ["retailer:chirp", "Emma", 1], ["retailer:audible", "Dune", 0]]);
    db.wishlist.upsertRetailer("chirp", [], T0 + 2, { partial: true });
    expect(flags()).toEqual([["retailer:chirp", "Dune", 1], ["retailer:chirp", "Emma", 1], ["retailer:audible", "Dune", 0]]);

    db.wishlist.upsertRetailer("chirp", [input(ULYSSES)], T0 + 3);
    expect(flags()).toEqual([
      ["retailer:chirp", "Dune", 0], ["retailer:chirp", "Emma", 0], ["retailer:audible", "Dune", 0],
      ["retailer:chirp", "Ulysses", 0],
    ]);
    // The flag never reaches WishlistItem.
    expect(Object.keys(db.wishlist.listForTbr(["chirp"])[0])).not.toContain("partialSource");
  });

  it("listForTbr orders exports by importedAt then id, then retailers in tracked order", async () => {
    const db = await openTestDatabase();
    const s = seed(db);
    const e1 = s.exportList({ importedAt: T0 + 1 }, [DUNE, EMMA]);
    const e2 = s.exportList({ importedAt: T0 }, [ULYSSES, DUNE]);
    const e3 = s.exportList({ importedAt: T0 + 1 }, [EMMA]);
    s.wishlist(
      aWishlistItem({ origin: "retailer:audible", ...EMMA, format: "audiobook" }),
      aWishlistItem({ origin: "retailer:kindle", ...ULYSSES, format: "ebook" }),
      aWishlistItem({ origin: "retailer:audible", ...DUNE, format: "audiobook" }),
      aWishlistItem({ origin: "retailer:kindle", ...DUNE, format: "ebook" }),
    );
    expect(db.wishlist.listForTbr(["kindle", "audible"]).map((i) => [i.origin, i.title])).toEqual([
      [`export:${e2.id}`, "Ulysses"],
      [`export:${e2.id}`, "Dune"],
      [`export:${e1.id}`, "Dune"],
      [`export:${e1.id}`, "Emma"],
      [`export:${e3.id}`, "Emma"],
      ["retailer:kindle", "Ulysses"],
      ["retailer:kindle", "Dune"],
      ["retailer:audible", "Emma"],
      ["retailer:audible", "Dune"],
    ]);
    expect(db.wishlist.listForTbr(["audible", "kindle"]).slice(5).map((i) => i.origin)).toEqual([
      "retailer:audible", "retailer:audible", "retailer:kindle", "retailer:kindle",
    ]);
  });

  it("listForTbr excludes untracked retailers and orphaned export origins", async () => {
    const db = await openTestDatabase();
    const s = seed(db);
    const e = s.exportList({}, [DUNE]);
    s.wishlist(
      aWishlistItem({ origin: "export:99", ...EMMA }),
      aWishlistItem({ origin: "retailer:audible", ...DUNE, format: "audiobook" }),
      aWishlistItem({ origin: "retailer:chirp", ...EMMA, format: "audiobook" }),
    );
    expect(db.wishlist.listForTbr(["audible"]).map((i) => i.origin)).toEqual([`export:${e.id}`, "retailer:audible"]);
    expect(db.wishlist.listForTbr([]).map((i) => i.origin)).toEqual([`export:${e.id}`]);
  });

  it("recordSync feeds syncStatus and never the library status", async () => {
    const db = await openTestDatabase();
    expect(db.wishlist.syncStatus()).toEqual(
      RETAILERS.map((retailer) => ({
        retailer, lastOkAt: null, lastFullOkAt: null, lastAttemptAt: null, lastAttemptOk: null, details: null,
      })),
    );
    db.wishlist.recordSync({ retailer: "audible", at: T0, ok: true, kind: "full", count: 3, details: null });
    db.wishlist.recordSync({ retailer: "audible", at: T0 + 1, ok: false, kind: "full", count: null, details: "http_500" });
    expect(db.wishlist.syncStatus().find((s) => s.retailer === "audible")).toEqual({
      retailer: "audible", lastOkAt: T0, lastFullOkAt: T0, lastAttemptAt: T0 + 1, lastAttemptOk: false, details: "http_500",
    });
    expect(db.wishlist.syncStatus().find((s) => s.retailer === "kindle")?.lastAttemptAt).toBeNull();
    expect(db.sql.value("SELECT count(*) FROM wishlist_sync")).toBe(2);
    expect(db.sql.value("SELECT count(*) FROM library_sync")).toBe(0);
  });
});
