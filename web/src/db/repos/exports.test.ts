// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { BookKey } from "../../core";
import { aParsedExport } from "../testing/builders";
import { seed } from "../testing/seed";
import { T0, openTestDatabase, type TestDatabase } from "../testing/testDb";

const DAY = 86_400_000;
const DUNE: BookKey = { title: "Dune", authors: "Frank Herbert" };
const EMMA: BookKey = { title: "Emma", authors: "Jane Austen" };
const ULYSSES: BookKey = { title: "Ulysses", authors: "James Joyce" };
const NORTH: BookKey = { title: "North and South", authors: "Elizabeth Gaskell" };
const META = { filename: "goodreads_library_export.csv", displayName: "Goodreads" };

type ItemRow = { origin: string; title: string; authors: string; format: string; first_seen: number; last_seen: number };
const rowsOf = (db: TestDatabase, origin: string) =>
  db.sql.all<ItemRow>(
    "SELECT origin, title, authors, format, first_seen, last_seen FROM wishlist_item WHERE origin = ? ORDER BY id",
    [origin],
  );
const snapshot = (db: TestDatabase) => ({
  exports: db.sql.all("SELECT * FROM library_export ORDER BY id"),
  items: db.sql.all("SELECT * FROM wishlist_item ORDER BY id"),
});

describe("ExportRepo", () => {
  it("add stores the export and its rows under export:<id>", async () => {
    const db = await openTestDatabase();
    const e = db.exports.add(aParsedExport({ toRead: [DUNE, EMMA], totalRows: 5 }), META, T0 + 7);
    expect(e).toEqual({
      id: e.id, kind: "goodreads", displayName: "Goodreads", filename: META.filename,
      importedAt: T0 + 7, totalRows: 5, toReadRows: 2,
    });
    expect(db.exports.get(e.id)).toEqual(e);
    expect(db.exports.list()).toEqual([e]);
    expect(rowsOf(db, `export:${e.id}`)).toEqual([
      { origin: `export:${e.id}`, ...DUNE, format: "any", first_seen: T0 + 7, last_seen: T0 + 7 },
      { origin: `export:${e.id}`, ...EMMA, format: "any", first_seen: T0 + 7, last_seen: T0 + 7 },
    ]);
    expect(
      db.sql.all("SELECT audiobook_isbn, ebook_asin, image_url FROM wishlist_item WHERE origin = ?", [`export:${e.id}`]),
    ).toEqual([
      { audiobook_isbn: null, ebook_asin: null, image_url: null },
      { audiobook_isbn: null, ebook_asin: null, image_url: null },
    ]);
  });

  it("add ignores exact duplicates and counts the rows it inserted", async () => {
    const db = await openTestDatabase();
    const e = db.exports.add(aParsedExport({ toRead: [DUNE, EMMA, DUNE], totalRows: 3 }), META, T0);
    expect(e.toReadRows).toBe(2);
    expect(e.totalRows).toBe(3);
    expect(db.exports.toRead(e.id)).toEqual([DUNE, EMMA]);
  });

  it("add always creates a new export, even of the same kind", async () => {
    const db = await openTestDatabase();
    const a = db.exports.add(aParsedExport({ toRead: [DUNE, EMMA] }), META, T0);
    const before = rowsOf(db, `export:${a.id}`);
    const b = db.exports.add(aParsedExport({ toRead: [DUNE] }), META, T0 + 1);
    expect(b.id).not.toBe(a.id);
    expect(b.displayName).toBe("Goodreads");
    expect(rowsOf(db, `export:${a.id}`)).toEqual(before);
    expect(rowsOf(db, `export:${b.id}`).map((r) => r.title)).toEqual(["Dune"]);
    expect(db.exports.sameKind("goodreads")).toEqual([a, b]);
    expect(db.exports.sameKind("storygraph")).toEqual([]);
  });

  it("list and sameKind order by importedAt, then id", async () => {
    const db = await openTestDatabase();
    const late = db.exports.add(aParsedExport(), META, T0 + 2);
    const early = db.exports.add(aParsedExport(), META, T0);
    const tie = db.exports.add(aParsedExport(), META, T0 + 2);
    const other = db.exports.add(aParsedExport({ kind: "storygraph" }), META, T0 + 1);
    expect(db.exports.list().map((e) => e.id)).toEqual([early.id, other.id, late.id, tie.id]);
    expect(db.exports.sameKind("goodreads").map((e) => e.id)).toEqual([early.id, late.id, tie.id]);
  });

  it("toRead returns the file order", async () => {
    const db = await openTestDatabase();
    const e = db.exports.add(aParsedExport({ toRead: [ULYSSES, DUNE, EMMA] }), META, T0);
    expect(db.exports.toRead(e.id)).toEqual([ULYSSES, DUNE, EMMA]);
    expect(db.exports.toRead(e.id + 99)).toEqual([]);
  });

  it("get returns null for an unknown id", async () => {
    const db = await openTestDatabase();
    expect(db.exports.get(42)).toBeNull();
  });

  it("replace swaps only that export's rows and keeps firstSeen of unchanged books", async () => {
    const db = await openTestDatabase();
    const s = seed(db);
    const one = s.exportList({ displayName: "Book club" }, [DUNE, EMMA]);
    const two = s.exportList({}, [DUNE]);
    const twoRows = rowsOf(db, `export:${two.id}`);
    const later = T0 + DAY;
    const out = db.exports.replace(
      one.id, aParsedExport({ kind: "storygraph", toRead: [DUNE, ULYSSES], totalRows: 9 }), { filename: "new.csv" }, later,
    );
    expect(out).toEqual({
      id: one.id, kind: "storygraph", displayName: "Book club", filename: "new.csv",
      importedAt: T0, totalRows: 9, toReadRows: 2,
    });
    expect(db.exports.get(one.id)).toEqual(out);
    expect(rowsOf(db, `export:${one.id}`)).toEqual([
      { origin: `export:${one.id}`, ...DUNE, format: "any", first_seen: T0, last_seen: later },
      { origin: `export:${one.id}`, ...ULYSSES, format: "any", first_seen: later, last_seen: later },
    ]);
    expect(rowsOf(db, `export:${two.id}`)).toEqual(twoRows);
  });

  it("update returns the diff and swaps only that export's rows", async () => {
    const db = await openTestDatabase();
    const s = seed(db);
    const one = s.exportList({}, [DUNE, EMMA, ULYSSES]);
    const two = s.exportList({}, [EMMA]);
    const twoRows = rowsOf(db, `export:${two.id}`);
    const later = T0 + DAY;
    const { export: out, diff } = db.exports.update(
      one.id, aParsedExport({ toRead: [DUNE, NORTH], notToRead: [EMMA], totalRows: 3 }), { filename: "v2.csv" }, later,
    );
    expect(diff).toEqual({ added: 1, removedAsRead: 1, removedOther: 1, unchanged: 1 });
    expect(out).toMatchObject({ id: one.id, filename: "v2.csv", importedAt: T0, totalRows: 3, toReadRows: 2 });
    expect(db.exports.toRead(one.id)).toEqual([DUNE, NORTH]);
    expect(rowsOf(db, `export:${one.id}`).map((r) => r.first_seen)).toEqual([T0, later]);
    expect(rowsOf(db, `export:${two.id}`)).toEqual(twoRows);
  });

  it("update keeps the export's place in the list and in wishlist precedence", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["audible"] } });
    const s = seed(db);
    const first = s.exportList({ displayName: "First", importedAt: T0 }, [DUNE]);
    const second = s.exportList({ displayName: "Second", importedAt: T0 + 1 }, [EMMA]);
    const origins = () => [...new Set(db.wishlist.listForTbr(["audible"]).map((i) => i.origin))];
    expect(origins()).toEqual([`export:${first.id}`, `export:${second.id}`]);

    db.exports.update(first.id, aParsedExport({ toRead: [DUNE, ULYSSES] }), { filename: "v2.csv" }, T0 + DAY);

    expect(db.exports.list().map((e) => e.displayName)).toEqual(["First", "Second"]);
    expect(db.exports.get(first.id)?.importedAt).toBe(T0);
    expect(origins()).toEqual([`export:${first.id}`, `export:${second.id}`]);
  });

  it("update throws for an unknown id and changes nothing", async () => {
    const db = await openTestDatabase();
    seed(db).exportList({}, [DUNE]);
    const before = snapshot(db);
    expect(() => db.exports.update(99, aParsedExport({ toRead: [EMMA] }), { filename: "x.csv" }, T0 + DAY)).toThrow(
      new Error("export not found"),
    );
    expect(snapshot(db)).toEqual(before);
  });

  it("rename trims and enforces 1 to 60 characters", async () => {
    const db = await openTestDatabase();
    const e = db.exports.add(aParsedExport(), META, T0);
    expect(db.exports.rename(e.id, "  Book club  ")).toEqual({ ...e, displayName: "Book club" });
    expect(db.exports.get(e.id)?.displayName).toBe("Book club");
    expect(() => db.exports.rename(e.id, "   ")).toThrow(RangeError);
    expect(() => db.exports.rename(e.id, "x".repeat(61))).toThrow(RangeError);
    expect(db.exports.get(e.id)?.displayName).toBe("Book club");
    expect(db.exports.rename(e.id, ` ${"y".repeat(60)} `).displayName).toBe("y".repeat(60));
    const other = db.exports.add(aParsedExport(), META, T0);
    expect(db.exports.rename(other.id, "y".repeat(60)).displayName).toBe("y".repeat(60));
  });

  it("add trims the display name and enforces 1 to 60 characters", async () => {
    const db = await openTestDatabase();
    expect(db.exports.add(aParsedExport(), { ...META, displayName: "  Shelf  " }, T0).displayName).toBe("Shelf");
    expect(() => db.exports.add(aParsedExport(), { ...META, displayName: " " }, T0)).toThrow(RangeError);
    expect(() => db.exports.add(aParsedExport(), { ...META, displayName: "z".repeat(61) }, T0)).toThrow(RangeError);
    expect(db.exports.list()).toHaveLength(1);
    expect(db.sql.value("SELECT count(*) FROM wishlist_item")).toBe(1);
  });

  it("remove deletes the export and only its rows", async () => {
    const db = await openTestDatabase();
    const s = seed(db);
    const one = s.exportList({}, [DUNE, EMMA]);
    const two = s.exportList({}, [DUNE]);
    s.wishlist({
      origin: "retailer:audible", ...DUNE, format: "audiobook", audiobookIsbn: null, ebookAsin: null, imageUrl: null,
      firstSeen: T0, lastSeen: T0,
    });
    db.exports.remove(one.id);
    expect(db.exports.get(one.id)).toBeNull();
    expect(db.exports.list().map((e) => e.id)).toEqual([two.id]);
    expect(rowsOf(db, `export:${one.id}`)).toEqual([]);
    expect(rowsOf(db, `export:${two.id}`)).toHaveLength(1);
    expect(rowsOf(db, "retailer:audible")).toHaveLength(1);
  });

  it("remove is a no-op for an unknown id", async () => {
    const db = await openTestDatabase();
    seed(db).exportList({}, [DUNE]);
    const before = snapshot(db);
    db.exports.remove(99);
    expect(snapshot(db)).toEqual(before);
  });

  it("never reuses an id after remove", async () => {
    const db = await openTestDatabase();
    const a = db.exports.add(aParsedExport(), META, T0);
    const b = db.exports.add(aParsedExport(), META, T0);
    db.exports.remove(b.id);
    db.exports.remove(a.id);
    const c = db.exports.add(aParsedExport({ toRead: [EMMA] }), META, T0);
    expect(c.id).toBeGreaterThan(b.id);
    expect(db.exports.toRead(c.id)).toEqual([EMMA]);
  });

  it("replace and rename throw for an unknown id", async () => {
    const db = await openTestDatabase();
    seed(db).exportList({}, [DUNE]);
    const before = snapshot(db);
    expect(() => db.exports.replace(99, aParsedExport({ toRead: [EMMA] }), { filename: "x.csv" }, T0)).toThrow(
      new Error("export not found"),
    );
    expect(() => db.exports.rename(99, "Shelf")).toThrow(new Error("export not found"));
    expect(snapshot(db)).toEqual(before);
  });
});
