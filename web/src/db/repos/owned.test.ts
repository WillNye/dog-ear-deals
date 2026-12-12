// @vitest-environment node
import { describe, expect, it } from "vitest";
import { RETENTION_MS, searchText, type OwnedBook, type OwnedBookInput } from "../../core";
import { anOwnedBook } from "../testing/builders";
import { seed } from "../testing/seed";
import { T0, openTestDatabase } from "../testing/testDb";

const D = 24 * 3_600_000;

const input = (p: Partial<OwnedBookInput> = {}): OwnedBookInput => ({
  retailer: "audible", title: "Dune", authors: "Frank Herbert", format: "audiobook",
  ebookAsin: null, audiobookIsbn: null, imageUrl: null,
  ...p,
});

const DUNE = input();
const EMMA = input({ title: "Emma", authors: "Jane Austen" });
const HOBBIT = input({ title: "The Hobbit", authors: "J R R Tolkien" });

async function setup() {
  const db = await openTestDatabase();
  return { db, s: seed(db) };
}

const audible = (db: Awaited<ReturnType<typeof setup>>["db"]) => db.owned.listFor(["audible"]);

describe("OwnedRepo", () => {
  it("a full sync inserts and counts", async () => {
    const { db } = await setup();
    const res = db.owned.upsert(
      "audible",
      [DUNE, { ...EMMA, ebookAsin: "B001" }, { ...EMMA, ebookAsin: "B002", imageUrl: "https://img/emma.jpg" }],
      { kind: "full", now: T0 },
    );
    expect(res).toEqual({ added: 2, updated: 0, deleted: 0 });
    expect(audible(db)).toEqual<OwnedBook[]>([
      { ...DUNE, firstSeen: T0, lastSeen: T0 },
      // Deduped by (title, authors, format): the last one wins.
      { ...EMMA, ebookAsin: "B002", imageUrl: "https://img/emma.jpg", firstSeen: T0, lastSeen: T0 },
    ]);
    expect(db.sql.all("SELECT title, search_text FROM owned_book ORDER BY title")).toEqual([
      { title: "Dune", search_text: searchText(DUNE) },
      { title: "Emma", search_text: searchText(EMMA) },
    ]);
  });

  it("a later full sync updates, keeps a book missing for under 7 days, and drops one missing longer", async () => {
    const { db, s } = await setup();
    s.owned(
      anOwnedBook({ ...EMMA, firstSeen: T0 - 20 * D, lastSeen: T0 - 8 * D }),
      anOwnedBook({ ...HOBBIT, firstSeen: T0 - 20 * D, lastSeen: T0 - 3 * D }),
      anOwnedBook({ ...DUNE, ebookAsin: "B0DUNE", imageUrl: "https://img/old.jpg", firstSeen: T0 - 20 * D, lastSeen: T0 - 9 * D }),
    );
    const res = db.owned.upsert(
      "audible",
      [{ ...DUNE, ebookAsin: null, audiobookIsbn: "9780000000001", imageUrl: "https://img/new.jpg" }],
      { kind: "full", now: T0 },
    );
    expect(res).toEqual({ added: 0, updated: 1, deleted: 1 });
    expect(audible(db)).toEqual<OwnedBook[]>([
      // ids and cover: COALESCE(new, old); firstSeen kept; lastSeen = now.
      {
        ...DUNE, ebookAsin: "B0DUNE", audiobookIsbn: "9780000000001", imageUrl: "https://img/new.jpg",
        firstSeen: T0 - 20 * D, lastSeen: T0,
      },
      { ...HOBBIT, firstSeen: T0 - 20 * D, lastSeen: T0 - 3 * D },
    ]);
  });

  it("retention runs even when the fetch returned no books", async () => {
    const { db, s } = await setup();
    s.owned(
      anOwnedBook({ ...DUNE, lastSeen: T0 - RETENTION_MS - 1 }),
      anOwnedBook({ ...EMMA, lastSeen: T0 - RETENTION_MS }), // exactly 7 days: kept
    );
    expect(db.owned.upsert("audible", [], { kind: "full", now: T0 })).toEqual({ added: 0, updated: 0, deleted: 1 });
    expect(audible(db).map((b) => b.title)).toEqual(["Emma"]);
  });

  it("retention only touches the synced retailer", async () => {
    const { db, s } = await setup();
    s.owned(
      anOwnedBook({ ...DUNE, lastSeen: T0 - 8 * D }),
      anOwnedBook({ ...DUNE, retailer: "kindle", format: "ebook", lastSeen: T0 - 8 * D }),
    );
    expect(db.owned.upsert("audible", [], { kind: "full", now: T0 })).toEqual({ added: 0, updated: 0, deleted: 1 });
    expect(db.owned.listFor(["audible", "kindle"]).map((b) => b.retailer)).toEqual(["kindle"]);
  });

  it("an incremental sync bumps only the returned rows and deletes only the removed keys", async () => {
    const { db, s } = await setup();
    s.owned(
      anOwnedBook({ ...DUNE, firstSeen: T0 - 30 * D, lastSeen: T0 - 10 * D }),
      anOwnedBook({ ...EMMA, firstSeen: T0 - 30 * D, lastSeen: T0 - 9 * D }),
      anOwnedBook({ ...HOBBIT, firstSeen: T0 - 30 * D, lastSeen: T0 - 9 * D }),
      anOwnedBook({ ...EMMA, retailer: "kindle", format: "ebook", firstSeen: T0 - 30 * D, lastSeen: T0 - 9 * D }),
    );
    const res = db.owned.upsert("audible", [HOBBIT], {
      kind: "incremental", now: T0, removed: [{ retailer: "audible", title: "Emma", authors: "Jane Austen", format: "audiobook" }],
    });
    expect(res).toEqual({ added: 0, updated: 1, deleted: 1 });
    expect(db.owned.listFor(["audible", "kindle"])).toEqual<OwnedBook[]>([
      // Not returned: keeps its lastSeen. No retention pass, so it is not deleted either.
      { ...DUNE, firstSeen: T0 - 30 * D, lastSeen: T0 - 10 * D },
      { ...HOBBIT, firstSeen: T0 - 30 * D, lastSeen: T0 },
      // Another retailer's rows are untouched.
      { ...EMMA, retailer: "kindle", format: "ebook", firstSeen: T0 - 30 * D, lastSeen: T0 - 9 * D },
    ]);
  });

  it("the weekly full sync removes a book that incremental syncs no longer returned", async () => {
    const { db } = await setup();
    db.owned.upsert("audible", [DUNE, EMMA], { kind: "full", now: T0 });
    // Emma is returned on day 1: incremental fetches cannot see that, they just stop listing it.
    for (const day of [1, 3, 6]) db.owned.upsert("audible", [DUNE], { kind: "incremental", now: T0 + day * D });
    expect(audible(db).map((b) => b.title)).toEqual(["Dune", "Emma"]);
    const res = db.owned.upsert("audible", [DUNE], { kind: "full", now: T0 + 7 * D + 1 });
    expect(res).toEqual({ added: 0, updated: 1, deleted: 1 });
    expect(audible(db)).toEqual<OwnedBook[]>([{ ...DUNE, firstSeen: T0, lastSeen: T0 + 7 * D + 1 }]);
  });

  it("a full sync also deletes the removed keys", async () => {
    const { db, s } = await setup();
    s.owned(anOwnedBook({ ...DUNE, lastSeen: T0 - D }), anOwnedBook({ ...EMMA, lastSeen: T0 - D }));
    const res = db.owned.upsert("audible", [DUNE], {
      kind: "full", now: T0, removed: [{ retailer: "audible", title: "Emma", authors: "Jane Austen", format: "audiobook" }],
    });
    expect(res).toEqual({ added: 0, updated: 1, deleted: 1 });
    expect(audible(db).map((b) => b.title)).toEqual(["Dune"]);
  });

  it("a key both returned and removed in one sync is kept", async () => {
    const { db, s } = await setup();
    s.owned(anOwnedBook({ ...DUNE, lastSeen: T0 - D }));
    const removed = [
      { retailer: "audible", title: "Dune", authors: "Frank Herbert", format: "audiobook" },
      { retailer: "audible", title: "Emma", authors: "Jane Austen", format: "audiobook" },
    ] as const;
    for (const kind of ["incremental", "full"] as const) {
      const res = db.owned.upsert("audible", [DUNE, EMMA], { kind, now: T0, removed });
      expect(res).toMatchObject({ deleted: 0 });
      expect(audible(db).map((b) => b.title)).toEqual(["Dune", "Emma"]);
    }
  });

  it("rejects items for another retailer", async () => {
    const { db } = await setup();
    expect(() =>
      db.owned.upsert("audible", [DUNE, { ...EMMA, retailer: "kindle", format: "ebook" }], { kind: "full", now: T0 }),
    ).toThrow("retailer mismatch");
    for (const kind of ["incremental", "full"] as const) {
      expect(() =>
        db.owned.upsert("audible", [], {
          kind, now: T0, removed: [{ retailer: "kindle", title: "Dune", authors: "Frank Herbert", format: "ebook" }],
        }),
      ).toThrow("retailer mismatch");
    }
    // Nothing was written.
    expect(db.sql.value("SELECT count(*) FROM owned_book")).toBe(0);
  });

  it("hasStoredCopy is true only after a successful sync, even of an empty library", async () => {
    const { db } = await setup();
    expect(db.owned.hasStoredCopy("audible")).toBe(false);
    db.owned.recordSync({ retailer: "audible", at: T0, ok: false, kind: "full", count: null, details: "auth_expired" });
    expect(db.owned.hasStoredCopy("audible")).toBe(false);
    db.owned.upsert("audible", [], { kind: "full", now: T0 + 1 });
    db.owned.recordSync({ retailer: "audible", at: T0 + 1, ok: true, kind: "full", count: 0, details: null });
    expect(db.owned.hasStoredCopy("audible")).toBe(true);
    expect(db.owned.hasStoredCopy("kindle")).toBe(false);
    expect(db.owned.syncStatus().find((x) => x.retailer === "audible")).toEqual({
      retailer: "audible", lastOkAt: T0 + 1, lastFullOkAt: T0 + 1, lastAttemptAt: T0 + 1, lastAttemptOk: true, details: null,
    });
  });

  it("listFor filters and orders by retailer, then title", async () => {
    const { db, s } = await setup();
    s.owned(
      anOwnedBook({ ...EMMA, retailer: "kobo_ebook", format: "ebook" }),
      anOwnedBook({ ...HOBBIT, retailer: "kindle", format: "ebook" }),
      anOwnedBook({ ...EMMA, retailer: "chirp" }),
      anOwnedBook({ ...EMMA, retailer: "kindle", format: "ebook" }),
      anOwnedBook({ ...DUNE }),
      anOwnedBook({ ...DUNE, retailer: "kindle", format: "ebook" }),
    );
    // The argument's order does not matter; RETAILERS order does.
    expect(db.owned.listFor(["kobo_ebook", "kindle", "audible"]).map((b) => `${b.retailer}:${b.title}`)).toEqual([
      "audible:Dune", "kindle:Dune", "kindle:Emma", "kindle:The Hobbit", "kobo_ebook:Emma",
    ]);
    expect(db.owned.listFor([])).toEqual([]);
  });
});
