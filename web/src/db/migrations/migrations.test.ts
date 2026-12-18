// @vitest-environment node
import { describe, expect, it } from "vitest";
import { openMemoryDb } from "../driver";
import { init } from "./0001_init";
import { wishlistPartialSource } from "./0002_wishlist_partial_source";
import { SCHEMA_VERSION, migrate } from "./index";

const TABLES = [
  "settings", "connection", "library_export", "wishlist_item", "wishlist_sync", "tbr_book", "book_pref",
  "price_observation", "fx_rate", "run", "unknown_book", "owned_book", "library_sync",
];

function tableNames(db: Awaited<ReturnType<typeof openMemoryDb>>): string[] {
  return db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
}

describe("migrations", () => {
  it("migrates a fresh database to SCHEMA_VERSION and sets user_version", async () => {
    const db = await openMemoryDb();
    expect(SCHEMA_VERSION).toBe(2);
    expect(migrate(db)).toBe(2);
    expect(db.value("PRAGMA user_version")).toBe(2);
  });

  it("creates all 13 tables", async () => {
    const db = await openMemoryDb();
    migrate(db);
    expect(tableNames(db)).toEqual(expect.arrayContaining(TABLES));
  });

  it("is idempotent", async () => {
    const db = await openMemoryDb();
    expect(migrate(db)).toBe(2);
    expect(migrate(db)).toBe(2);
    expect(db.value("PRAGMA user_version")).toBe(2);
  });

  it("refuses a database from a newer app", async () => {
    const db = await openMemoryDb();
    db.exec("PRAGMA user_version = 99");
    expect(() => migrate(db)).toThrow(expect.objectContaining({ code: "newer_schema" }));
    expect(tableNames(db)).not.toContain("settings");
  });

  it("rolls back a migration that fails and leaves user_version unchanged", async () => {
    const db = await openMemoryDb();
    migrate(db);
    const bad = {
      version: 3,
      name: "bad",
      up: (d: typeof db) => {
        d.exec("CREATE TABLE x(a)");
        d.exec("NOT SQL");
      },
    };
    expect(() => migrate(db, [init, wishlistPartialSource, bad])).toThrow();
    expect(db.value("PRAGMA user_version")).toBe(2);
    expect(tableNames(db)).not.toContain("x");
  });

  it("indexes price history for the views", async () => {
    const db = await openMemoryDb();
    migrate(db);
    const indexes = db.all<{ name: string; sql: string }>(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'price_observation' AND sql IS NOT NULL",
    );
    expect(indexes.map((i) => i.name)).toEqual(expect.arrayContaining(["price_observation_found", "price_observation_active"]));
    const plan = (q: string) => db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${q}`).map((r) => r.detail).join("; ");
    expect(
      plan(`SELECT MAX(observed_at) FROM price_observation WHERE title = 'a' AND authors = 'b' AND retailer = 'audible'
            AND format = 'audiobook' AND is_heartbeat = 0 AND is_internal = 0`),
    ).toMatch(/price_observation_found/);
    expect(
      plan(`SELECT id FROM price_observation WHERE title = 'a' AND authors = 'b' AND retailer = 'audible'
            AND format = 'audiobook' AND is_internal = 0 ORDER BY observed_at DESC, id DESC LIMIT 1`),
    ).toMatch(/price_observation_active/);
  });

  it("allows only one running run", async () => {
    const db = await openMemoryDb();
    migrate(db);
    const insert = "INSERT INTO run(started_at, updated_at, status) VALUES (1, 1, ?)";
    db.run(insert, ["running"]);
    expect(() => db.run(insert, ["running"])).toThrow(/UNIQUE/);
    expect(() => db.run(insert, ["failed"])).not.toThrow();
    expect(db.value("SELECT count(*) FROM run")).toBe(2);
  });

  it("keeps wishlist_item unique per origin, title, authors and format", async () => {
    const db = await openMemoryDb();
    migrate(db);
    const insert = `INSERT INTO wishlist_item(origin, title, authors, format, first_seen, last_seen, match_key, search_text)
                    VALUES (?, 'Dune', 'Frank Herbert', ?, 1, 1, 'k', 's')`;
    db.run(insert, ["export:1", "any"]);
    expect(() => db.run(insert, ["export:1", "any"])).toThrow(/UNIQUE/);
    expect(() => db.run(insert, ["export:2", "any"])).not.toThrow();
    expect(() => db.run(insert, ["export:1", "ebook"])).not.toThrow();
    expect(db.value("SELECT count(*) FROM wishlist_item")).toBe(3);
  });

  it("adds partial_source to existing wishlist rows as 0", async () => {
    const db = await openMemoryDb();
    expect(migrate(db, [init])).toBe(1);
    db.run(`INSERT INTO wishlist_item(origin, title, authors, format, first_seen, last_seen, match_key, search_text)
            VALUES ('retailer:chirp', 'Dune', 'Frank Herbert', 'audiobook', 1, 1, 'k', 's')`);
    expect(migrate(db)).toBe(2);
    expect(db.all("SELECT origin, partial_source FROM wishlist_item")).toEqual([
      { origin: "retailer:chirp", partial_source: 0 },
    ]);
  });
});
