// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type * as C from "../core";
import type { BackupFileV1, BackupTable } from "./api";
import { BACKUP_TABLES, BACKUP_UPGRADES } from "./backup";
import { SCHEMA_VERSION } from "./migrations";
import { bookColumns } from "./rows";
import { aTbrBook, aWishlistItem, anObservation, anOwnedBook } from "./testing/builders";
import { seed, type Seed } from "./testing/seed";
import { T0, fileText, openTestDatabase, type TestDatabase } from "./testing/testDb";
import { createTokenVault, memoryKeyStore, type TokenVault } from "./vault";

const D = 24 * 3_600_000;
const DUNE = { title: "Dune", authors: "Frank Herbert" };
const EMMA = { title: "Emma", authors: "Jane Austen" };
const PERSUASION = { title: "Persuasion", authors: "Jane Austen" };

async function setup(settings: Partial<C.Settings> = { trackedRetailers: ["audible", "kindle", "chirp"] }) {
  const vault = { encrypt: vi.fn(), decrypt: vi.fn(), destroy: vi.fn(async () => {}) };
  const db = await openTestDatabase({ settings, vault: vault as never });
  return { db, s: seed(db), vault };
}

/** One or more rows in every backup table. */
function seedBroadly(s: Seed): void {
  const e = s.exportList({ displayName: "My shelf" }, [DUNE, EMMA]);
  s.exportList({ kind: "storygraph", displayName: "StoryGraph", filename: "storygraph.csv", importedAt: T0 + 1 }, [
    PERSUASION,
  ]);
  s.wishlist(
    aWishlistItem({ ...EMMA, origin: "retailer:audible", format: "audiobook", audiobookIsbn: "9780000000002",
      imageUrl: "https://example.com/emma.jpg", firstSeen: T0 - 3 * D }),
  );
  s.sync("wishlist_sync", { retailer: "audible", at: T0, ok: true, kind: "full", count: 1, details: null });
  s.sync("library_sync", { retailer: "kindle", at: T0 - D, ok: false, kind: "incremental", count: null, details: "timeout" });
  s.tbr(
    aTbrBook({ ...DUNE, format: "any", ebookAsin: "B00ASIN001", audiobookIsbn: "9780000000001",
      audiobookListPrice: { amount: 2499, currency: "USD" }, enrichedAt: T0 }),
    aTbrBook({ ...DUNE, format: "ebook", isInternal: true }),
    aTbrBook({ ...EMMA, format: "audiobook" }),
  );
  s.mute(EMMA);
  s.observations(
    anObservation({ runId: 1, observedAt: T0 - D, productUrl: "https://example.com/dune" }),
    anObservation({ runId: 2, retailer: "kindle", format: "ebook", isInternal: true, currency: "JPY", listPrice: 1500,
      currentPrice: 900 }),
    anObservation({ runId: 2, ...EMMA, isHeartbeat: true,
      customDeal: { type: "Plus catalog", details: "Free with Plus", overridePriceEnforcement: true } }),
  );
  s.fx({ date: "2026-11-30", perEur: { USD: 1.0812, JPY: 161.25 } }, { date: "2026-12-01", perEur: { USD: 1.08, JPY: 160 } });
  s.run({ startedAt: T0 - D, summary: { durationMs: 1000 } as unknown as C.RunSummary });
  s.run({ startedAt: T0, status: "failed", error: "proxy_unavailable", resume: "opaque-resume" });
  s.unknown({ retailer: "chirp", ...PERSUASION, format: "audiobook", markedAt: T0 - D });
  s.owned(
    anOwnedBook({ ...PERSUASION, retailer: "audible", audiobookIsbn: "9780000000002", firstSeen: T0 - 9 * D }),
    anOwnedBook({ ...PERSUASION, retailer: "kindle", format: "ebook", ebookAsin: "B00ASIN002" }),
  );
  expect(e.id).toBe(1);
}

function addConnection(db: TestDatabase): void {
  db.sql.run(
    "INSERT INTO connection(provider, state, label, locale, tokens, markers, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ["chirp", "connected", "me", "us", '{"v":1,"iv":"x","ct":"y"}', "{}", T0],
  );
}

const roundTrip = (f: BackupFileV1): BackupFileV1 => JSON.parse(JSON.stringify(f)) as BackupFileV1;
const counts = (db: TestDatabase) =>
  Object.fromEntries(
    [...BACKUP_TABLES, "connection"].map((t) => [t, db.sql.value(`SELECT count(*) FROM ${t}`)]),
  );
const columnIndex = (f: BackupFileV1, t: BackupTable, c: string) => f.tables[t].columns.indexOf(c);

describe("BackupService.create", () => {
  it("create covers every table except connection and leaves out derived columns", async () => {
    const { db, s } = await setup();
    seedBroadly(s);
    addConnection(db);
    const f = db.backup.create(T0 + 5);
    expect(BACKUP_TABLES).toEqual([
      "settings", "library_export", "wishlist_item", "wishlist_sync", "tbr_book", "book_pref", "price_observation",
      "fx_rate", "run", "unknown_book", "owned_book", "library_sync",
    ]);
    expect(BACKUP_UPGRADES).toEqual({});
    expect(f).toMatchObject({ format: "dog-ear-deals-backup", version: 1, schemaVersion: SCHEMA_VERSION, exportedAt: T0 + 5 });
    expect(Object.keys(f.tables)).toEqual(BACKUP_TABLES);
    expect(JSON.stringify(f)).not.toContain('"ct":"y"');
    for (const t of BACKUP_TABLES) {
      expect(f.tables[t].columns, t).not.toContain("search_text");
      expect(f.tables[t].columns, t).not.toContain("match_key");
      expect(f.tables[t].rows.length, t).toBeGreaterThan(0);
      for (const r of f.tables[t].rows) expect(r.length, t).toBe(f.tables[t].columns.length);
    }
    expect(f.tables.wishlist_item.columns).toEqual([
      "id", "origin", "title", "authors", "format", "audiobook_isbn", "ebook_asin", "image_url", "first_seen", "last_seen",
      "partial_source",
    ]);
    // Ordered by primary key: tbr_book by (title, authors, format).
    const tbr = f.tables.tbr_book;
    expect(tbr.rows.map((r) => [r[columnIndex(f, "tbr_book", "title")], r[columnIndex(f, "tbr_book", "format")]])).toEqual([
      ["Dune", "any"], ["Dune", "ebook"], ["Emma", "audiobook"],
    ]);
  });
});

describe("BackupService.restore", () => {
  it("a backup survives JSON and restores into another database identically", async () => {
    const a = await setup();
    seedBroadly(a.s);
    const f = roundTrip(a.db.backup.create(T0));

    const b = await setup({ trackedRetailers: ["kobo_ebook"], region: "us" });
    b.s.exportList({ displayName: "Old" }, [{ title: "Old Book", authors: "Someone Else" }]);
    b.s.observations(anObservation({ title: "Old Book", authors: "Someone Else" }));
    b.s.run({ status: "running" });
    addConnection(b.db);

    await b.db.backup.restore(f);
    expect(b.db.backup.create(T0)).toEqual(a.db.backup.create(T0));
    expect(b.db.sql.value("SELECT count(*) FROM connection")).toBe(0);
    expect(b.vault.destroy).toHaveBeenCalledOnce();
    expect(b.db.settings.get().trackedRetailers).toEqual(["audible", "kindle", "chirp"]);
  });

  it("restore recomputes derived columns", async () => {
    const a = await setup();
    seedBroadly(a.s);
    const f = roundTrip(a.db.backup.create(T0));
    // A file that carries a stale derived column still gets fresh values.
    f.tables.wishlist_item.columns.push("search_text");
    for (const r of f.tables.wishlist_item.rows) r.push("stale");

    const b = await setup();
    await b.db.backup.restore(f);
    for (const t of ["wishlist_item", "tbr_book"]) {
      const rows = b.db.sql.all<{ title: string; authors: string; match_key: string; search_text: string }>(
        `SELECT title, authors, match_key, search_text FROM ${t}`,
      );
      expect(rows.length, t).toBeGreaterThan(0);
      for (const r of rows) expect({ match_key: r.match_key, search_text: r.search_text }).toEqual(bookColumns(r));
    }
    const owned = b.db.sql.all<{ title: string; authors: string; search_text: string }>(
      "SELECT title, authors, search_text FROM owned_book",
    );
    expect(owned.length).toBe(2);
    for (const r of owned) expect(r.search_text).toBe(bookColumns(r).search_text);
  });

  it("restore cancels runs left running", async () => {
    const a = await setup();
    a.s.run({ startedAt: T0 - D });
    a.s.run({ startedAt: T0, updatedAt: T0 + 5_000, status: "running", resume: "opaque" });
    const f = roundTrip(a.db.backup.create(T0));

    const b = await setup();
    await b.db.backup.restore(f);
    expect(b.db.sql.all("SELECT id, status, error, finished_at, updated_at FROM run ORDER BY id")).toEqual([
      { id: 1, status: "succeeded", error: null, finished_at: T0 - D, updated_at: T0 - D },
      { id: 2, status: "cancelled", error: "interrupted", finished_at: T0 + 5_000, updated_at: T0 + 5_000 },
    ]);
  });

  it("restore normalizes floatified ISBNs", async () => {
    const a = await setup();
    a.s.wishlist(aWishlistItem({ origin: "retailer:audible", format: "audiobook", audiobookIsbn: "9780000000002" }));
    a.s.tbr(aTbrBook({ audiobookIsbn: "9780000000002" }));
    a.s.owned(anOwnedBook({ audiobookIsbn: "9780000000002" }));
    const f = roundTrip(a.db.backup.create(T0));
    for (const t of ["wishlist_item", "tbr_book", "owned_book"] as const) {
      const i = columnIndex(f, t, "audiobook_isbn");
      for (const r of f.tables[t].rows) r[i] = "9780000000002.0";
    }

    const b = await setup();
    await b.db.backup.restore(f);
    for (const t of ["wishlist_item", "tbr_book", "owned_book"]) {
      expect(b.db.sql.value(`SELECT audiobook_isbn FROM ${t}`), t).toBe("9780000000002");
    }
  });

  it("new export ids continue after restored ones", async () => {
    const a = await setup();
    a.s.exportList({ id: 7 }, [DUNE]);
    const f = roundTrip(a.db.backup.create(T0));

    const b = await setup();
    for (let i = 0; i < 20; i++) b.s.exportList();
    await b.db.backup.restore(f);
    const { lastId } = b.db.sql.run(
      `INSERT INTO library_export(kind, display_name, filename, imported_at, total_rows, to_read_rows)
       VALUES ('goodreads', 'Next', 'next.csv', ?, 0, 0)`,
      [T0],
    );
    expect(lastId).toBe(8);
  });

  it("a schema 1 backup, made before partial_source existed, restores with the flag cleared", async () => {
    const a = await setup();
    seedBroadly(a.s);
    a.db.wishlist.upsertRetailer("chirp", [{ ...DUNE, format: "audiobook", audiobookIsbn: null, ebookAsin: null,
      imageUrl: null }], T0, { partial: true });
    const f = roundTrip(a.db.backup.create(T0));
    const w = f.tables.wishlist_item;
    const at = w.columns.indexOf("partial_source");
    expect(w.rows.map((r) => r[at])).toContain(1);
    const v1: BackupFileV1 = {
      ...f, schemaVersion: 1,
      tables: { ...f.tables, wishlist_item: { columns: w.columns.filter((c) => c !== "partial_source"),
        rows: w.rows.map((r) => r.filter((_, i) => i !== at)) } },
    };

    const b = await setup();
    expect(b.db.backup.inspect(v1)).toMatchObject({ ok: true });
    await b.db.backup.restore(v1);
    expect(b.db.sql.value("SELECT count(*) FROM wishlist_item")).toBe(w.rows.length);
    expect(b.db.sql.value("SELECT MAX(partial_source) FROM wishlist_item")).toBe(0);
    // A current backup keeps the flag.
    const c = await setup();
    await c.db.backup.restore(f);
    expect(c.db.backup.create(T0)).toEqual(a.db.backup.create(T0));
  });

  it("restore leaves none of the replaced data in the database file", async () => {
    const a = await setup();
    seedBroadly(a.s);
    const f = roundTrip(a.db.backup.create(T0));
    const b = await setup();
    const books = Array.from({ length: 300 }, (_, i) => ({ title: `Replaced Title ${i}`, authors: "Replaced Author" }));
    b.s.exportList({ displayName: "Replaced list" }, books);
    b.s.observations(...books.map((x) => anObservation(x)));
    expect(fileText(b.db.sql)).toContain("Replaced Title");

    await b.db.backup.restore(f);

    const text = fileText(b.db.sql);
    for (const marker of ["Replaced Title", "Replaced Author", "Replaced list"]) expect(text, marker).not.toContain(marker);
    expect(text).toContain("My shelf");
    expect(b.db.sql.value("PRAGMA freelist_count")).toBe(0);
  });

  it("a restore that committed does not report failure when destroying the old key fails", async () => {
    const a = await setup();
    seedBroadly(a.s);
    const f = roundTrip(a.db.backup.create(T0));
    const b = await setup();
    b.vault.destroy.mockRejectedValueOnce(new Error("indexeddb unavailable"));
    b.db.sql.run(
      "INSERT INTO connection(provider, state, label, tokens, markers, updated_at) VALUES ('chirp', 'connected', 'me', '{}', '{}', ?)",
      [T0],
    );

    await expect(b.db.backup.restore(f)).resolves.toBeUndefined();

    expect(b.vault.destroy).toHaveBeenCalledOnce();
    expect(b.db.backup.create(T0)).toEqual(a.db.backup.create(T0));
    expect(b.db.sql.value("SELECT count(*) FROM connection")).toBe(0);
  });

  it("restore refuses a file inspect rejects, before touching data", async () => {
    const { db, s, vault } = await setup();
    seedBroadly(s);
    const before = counts(db);
    const f = roundTrip(db.backup.create(T0));
    await expect(db.backup.restore({ ...f, schemaVersion: SCHEMA_VERSION + 1 })).rejects.toThrow("backup_newer_version");
    await expect(db.backup.restore({ ...f, format: "nope" } as never)).rejects.toThrow("backup_not_backup");
    f.tables.run.columns[0] = "bogus";
    await expect(db.backup.restore(f)).rejects.toThrow("backup_corrupt");
    expect(counts(db)).toEqual(before);
    expect(vault.destroy).not.toHaveBeenCalled();
  });

  it("a failing restore leaves existing data untouched", async () => {
    const a = await setup();
    seedBroadly(a.s);
    const f = roundTrip(a.db.backup.create(T0));
    f.tables.library_export.rows[1][columnIndex(f, "library_export", "kind")] = null;

    const b = await setup();
    b.s.exportList({ displayName: "Old" }, [{ title: "Old Book", authors: "Someone Else" }]);
    addConnection(b.db);
    const before = counts(b.db);
    const snapshot = b.db.backup.create(T0);
    expect(b.db.backup.inspect(f)).toMatchObject({ ok: true });
    await expect(b.db.backup.restore(f)).rejects.toThrow();
    expect(counts(b.db)).toEqual(before);
    expect(b.db.backup.create(T0)).toEqual(snapshot);
    expect(b.vault.destroy).not.toHaveBeenCalled();
  });
});

describe("BackupService.restore and connections", () => {
  it("restore cancels token and pending writes in flight across the key's destruction", async () => {
    const a = await setup();
    seedBroadly(a.s);
    const f = roundTrip(a.db.backup.create(T0));

    // The vault finishes encrypting only once the key is destroyed, so both writes land after the restore's wipe.
    const inner = createTokenVault(memoryKeyStore());
    let release!: () => void;
    const destroyed = new Promise<void>((r) => (release = r));
    const vault: TokenVault = {
      encrypt: async (v, c) => {
        await destroyed;
        return inner.encrypt(v, c);
      },
      decrypt: (blob, c) => inner.decrypt(blob, c),
      destroy: async () => {
        await inner.destroy();
        release();
      },
    };
    const db = await openTestDatabase({ vault });
    const save = db.connections.saveTokens("chirp", { accessToken: "SECRET-C" } as never, { label: "reader@example.com" });
    const pending = db.connections.setPending("kobo", {
      provider: "kobo", code: "C0DE", activationUrl: "https://example.com/a", pollUrl: "https://example.com/p",
      deviceId: "d", serialNumber: "s", createdAt: T0, expiresAt: T0 + D,
    });

    await db.backup.restore(f);
    await Promise.allSettled([save, pending]);

    expect(db.sql.value("SELECT count(*) FROM connection")).toBe(0);
    expect(db.connections.list()).toEqual([]);
    expect(JSON.stringify(db.backup.create(T0))).not.toContain("reader@example.com");
    expect(db.backup.create(T0)).toEqual(a.db.backup.create(T0));
  });

  it("restore removes token and pending writes started while the key is being destroyed", async () => {
    const a = await setup();
    seedBroadly(a.s);
    const f = roundTrip(a.db.backup.create(T0));

    // destroy() waits on a gate, so writes can start, and land under the old key, after the restore's tx.
    const inner = createTokenVault(memoryKeyStore());
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const vault: TokenVault = {
      encrypt: (v, c) => inner.encrypt(v, c),
      decrypt: (blob, c) => inner.decrypt(blob, c),
      destroy: async () => {
        await gate;
        await inner.destroy();
      },
    };
    const db = await openTestDatabase({ vault });
    await db.connections.saveTokens("librofm", { accessToken: "L" } as never, { label: "listener" });

    const restore = db.backup.restore(f);
    const save = db.connections.saveTokens("chirp", { accessToken: "SECRET-C" } as never, { label: "reader@example.com" });
    const pending = db.connections.setPending("amazon", {
      provider: "amazon", codeVerifier: "VERIFIER", serial: "S1", locale: "us", createdAt: T0, expiresAt: T0 + D,
    });
    await Promise.all([save, pending]);
    expect(db.sql.value("SELECT count(*) FROM connection")).toBe(2); // landed during destroy()
    open();
    await restore;

    expect(db.sql.value("SELECT count(*) FROM connection")).toBe(0);
    expect(db.connections.list()).toEqual([]);
    expect(JSON.stringify(db.sql.all("SELECT * FROM connection"))).not.toContain("reader@example.com");
    expect(db.backup.create(T0)).toEqual(a.db.backup.create(T0));
    await db.connections.saveTokens("chirp", { accessToken: "after" } as never, { label: "new@example.com" });
    expect(db.connections.get("chirp")).toMatchObject({ label: "new@example.com" });
  });
});

describe("BackupService.inspect", () => {
  it("inspect reports counts for a valid file", async () => {
    const { db, s } = await setup();
    seedBroadly(s);
    expect(db.backup.inspect(roundTrip(db.backup.create(T0 + 9)))).toEqual({
      ok: true,
      exportedAt: T0 + 9,
      counts: {
        settings: 1, library_export: 2, wishlist_item: 4, wishlist_sync: 1, tbr_book: 3, book_pref: 1,
        price_observation: 3, fx_rate: 4, run: 2, unknown_book: 1, owned_book: 2, library_sync: 1,
      },
    });
  });

  it("inspect rejects non-backups and newer versions", async () => {
    const { db } = await setup();
    const f = roundTrip(db.backup.create(T0));
    for (const bad of [null, undefined, 42, "backup", [], [f], {}, { ...f, format: "other" }, { ...f, version: 2 },
      { ...f, version: "1" }]) {
      expect(db.backup.inspect(bad), JSON.stringify(bad)).toEqual({ ok: false, error: "not_backup" });
    }
    expect(db.backup.inspect({ ...f, schemaVersion: SCHEMA_VERSION + 1 })).toEqual({ ok: false, error: "newer_version" });
  });

  it("inspect rejects unknown columns, wrong row widths and nested cells as corrupt", async () => {
    const { db, s } = await setup();
    seedBroadly(s);
    const good = roundTrip(db.backup.create(T0));
    const mutate = (fn: (f: BackupFileV1) => void): unknown => {
      const f = roundTrip(good);
      fn(f);
      return f;
    };
    const corrupt = { ok: false, error: "corrupt" };
    const cases: [string, unknown][] = [
      ["hostile column", mutate((f) => { f.tables.run.columns[0] = "title); DROP TABLE run; --"; })],
      ["column from another table", mutate((f) => { f.tables.fx_rate.columns[0] = "title"; })],
      ["duplicate column", mutate((f) => { f.tables.fx_rate.columns[1] = "date"; })],
      ["non-string column", mutate((f) => { (f.tables.fx_rate.columns as unknown[])[0] = 1; })],
      ["missing table", mutate((f) => { delete (f.tables as Partial<BackupFileV1["tables"]>).run; })],
      ["connection table", mutate((f) => { (f.tables as Record<string, unknown>).connection = { columns: [], rows: [] }; })],
      ["hostile table", mutate((f) => { (f.tables as Record<string, unknown>)["run; DROP TABLE run"] = { columns: [], rows: [] }; })],
      ["short row", mutate((f) => { f.tables.run.rows[0].pop(); })],
      ["long row", mutate((f) => { f.tables.run.rows[0].push(1); })],
      ["object row", mutate((f) => { (f.tables.run.rows as unknown[])[0] = { id: 1 }; })],
      ["nested array cell", mutate((f) => { f.tables.run.rows[0][0] = [1]; })],
      ["nested object cell", mutate((f) => { f.tables.run.rows[0][0] = { id: 1 }; })],
      ["boolean cell", mutate((f) => { f.tables.run.rows[0][0] = true; })],
      ["infinite cell", mutate((f) => { f.tables.run.rows[0][0] = Infinity; })],
      ["NaN cell", mutate((f) => { f.tables.run.rows[0][0] = NaN; })],
      ["rows not an array", mutate((f) => { (f.tables.run as { rows: unknown }).rows = {}; })],
      ["table not an object", mutate((f) => { (f.tables as Record<string, unknown>).run = []; })],
      ["tables missing", mutate((f) => { (f as { tables: unknown }).tables = null; })],
      ["schemaVersion 0", { ...good, schemaVersion: 0 }],
      ["schemaVersion fractional", { ...good, schemaVersion: 0.5 }],
      ["schemaVersion string", { ...good, schemaVersion: "1" }],
      ["exportedAt missing", { ...good, exportedAt: undefined }],
    ];
    for (const [name, f] of cases) expect(db.backup.inspect(f), name).toEqual(corrupt);
    expect(db.sql.value("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'run'")).toBe(1);
    expect(db.sql.value("SELECT count(*) FROM run")).toBe(2);
    expect(db.backup.inspect(good)).toMatchObject({ ok: true });
  });
});
