// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { RETENTION_MS, RETENTION_ON_SALE_ONLY_MS, UNKNOWN_TTL_MS } from "../core";
import type * as C from "../core";
import { aTbrBook, aWishlistItem, anObservation, anOwnedBook } from "./testing/builders";
import { seed } from "./testing/seed";
import { T0, fileText, openTestDatabase, type TestDatabase } from "./testing/testDb";
import { createTokenVault, memoryKeyStore, type TokenVault } from "./vault";

const D = 24 * 3_600_000;
const DUNE = { title: "Dune", authors: "Frank Herbert" };
const EMMA = { title: "Emma", authors: "Jane Austen" };
const PERSUASION = { title: "Persuasion", authors: "Jane Austen" };

async function setup(o: { vault?: TokenVault } = {}) {
  const db = await openTestDatabase({ settings: { trackedRetailers: ["audible", "kindle", "chirp"] }, vault: o.vault });
  return { db, s: seed(db) };
}

const ids = (db: TestDatabase, table: string) =>
  db.sql.all<{ id: number }>(`SELECT id FROM ${table} ORDER BY id`).map((r) => r.id);
const fxDates = (db: TestDatabase) =>
  db.sql.all<{ date: string }>("SELECT DISTINCT date FROM fx_rate ORDER BY date").map((r) => r.date);
const at = (date: string) => Date.parse(`${date}T12:00:00Z`);
const rates = (date: string): C.FxRateSet => ({ date, perEur: { USD: 1.08, JPY: 160 } });
const wish = (b: C.BookKey): C.WishlistItemInput => ({
  ...b, format: "audiobook", audiobookIsbn: null, ebookAsin: null, imageUrl: null,
});
/** A successful wishlist sync of `retailer` at `at`. */
const synced = (db: TestDatabase, retailer: C.RetailerCode, at: number) =>
  db.wishlist.recordSync({ retailer, at, ok: true, kind: "full", count: null, details: null });

describe("housekeeping", () => {
  it("deletes observations for books off the TBR, owned formats and untracked retailers", async () => {
    const { db, s } = await setup();
    // Dune's audiobook is owned, so only its ebook is on the TBR.
    s.tbr(aTbrBook({ ...DUNE, format: "ebook" }), aTbrBook({ ...EMMA, format: "any" }));
    const [duneEbook, , emmaAudio, emmaEbook] = s.observations(
      anObservation({ ...DUNE, retailer: "kindle", format: "ebook" }),
      anObservation({ ...DUNE, retailer: "audible", format: "audiobook" }),
      anObservation({ ...EMMA, retailer: "audible", format: "audiobook" }),
      anObservation({ ...EMMA, retailer: "kindle", format: "ebook" }),
      anObservation({ ...EMMA, retailer: "librofm", format: "audiobook" }),
      anObservation({ ...PERSUASION, retailer: "audible", format: "audiobook" }),
    );
    const report = db.maintenance.housekeeping(T0);
    expect(ids(db, "price_observation")).toEqual([duneEbook, emmaAudio, emmaEbook]);
    expect(report.observationsDeleted).toBe(3);
  });

  it("keeps muted books' history", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook(DUNE));
    s.mute(DUNE);
    const kept = s.observations(
      anObservation({ observedAt: T0 - 300 * D }),
      anObservation({ observedAt: T0 - 2 * D, isHeartbeat: true }),
      anObservation({ observedAt: T0 }),
    );
    expect(db.maintenance.housekeeping(T0).observationsDeleted).toBe(0);
    expect(ids(db, "price_observation")).toEqual(kept);
  });

  it("keeps internal observations while their internal TBR row exists", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook({ ...DUNE, format: "audiobook" }), aTbrBook({ ...DUNE, format: "ebook", isInternal: true }));
    const [internal] = s.observations(anObservation({ retailer: "kindle", format: "ebook", isInternal: true }));
    expect(db.maintenance.housekeeping(T0).observationsDeleted).toBe(0);
    expect(ids(db, "price_observation")).toEqual([internal]);

    db.sql.run("DELETE FROM tbr_book WHERE is_internal = 1");
    expect(db.maintenance.housekeeping(T0).observationsDeleted).toBe(1);
    expect(ids(db, "price_observation")).toEqual([]);
  });

  it("expires a retailer's wishlist items absent for 7 days before its last successful sync, never export rows", async () => {
    const { db, s } = await setup();
    synced(db, "audible", T0);
    // Libro.fm's sync failed: a failed fetch says nothing about the rows it did not return.
    db.wishlist.recordSync({ retailer: "librofm", at: T0, ok: false, kind: "full", count: null, details: "http_500" });
    s.wishlist(
      aWishlistItem({ ...DUNE, origin: "retailer:audible", format: "audiobook", lastSeen: T0 - RETENTION_MS - 1 }),
      aWishlistItem({ ...EMMA, origin: "retailer:audible", format: "audiobook", lastSeen: T0 - RETENTION_MS }),
      aWishlistItem({ ...PERSUASION, origin: "retailer:librofm", format: "audiobook", lastSeen: T0 - 30 * D }),
      aWishlistItem({ ...DUNE, origin: "export:1", lastSeen: T0 - 400 * D }),
    );
    // The clock does not matter, only the successful syncs.
    expect(db.maintenance.housekeeping(T0 + 400 * D).wishlistExpired).toBe(1);
    expect(db.sql.all("SELECT origin, title FROM wishlist_item ORDER BY id")).toEqual([
      { origin: "retailer:audible", title: "Emma" },
      { origin: "retailer:librofm", title: "Persuasion" },
      { origin: "export:1", title: "Dune" },
    ]);
  });

  it("an idle user loses no wishlist book or price history when a setting is saved after 8 days", async () => {
    const { db } = await setup();
    db.wishlist.upsertRetailer("audible", [wish(DUNE)], T0);
    synced(db, "audible", T0);
    db.maintenance.rebuildTbr(T0);
    db.prices.insert([anObservation({ ...DUNE })]);

    const prev = db.settings.get();
    db.maintenance.afterSettingsSaved(prev, prev, T0 + 8 * D);
    // A failed fetch after the gap (an expired token) changes nothing either.
    db.wishlist.recordSync({ retailer: "audible", at: T0 + 8 * D, ok: false, kind: "full", count: null, details: "auth" });
    db.maintenance.afterSettingsSaved(prev, prev, T0 + 9 * D);

    expect(db.sql.value("SELECT count(*) FROM wishlist_item")).toBe(1);
    expect(db.sql.value("SELECT count(*) FROM tbr_book WHERE is_internal = 0")).toBe(1);
    expect(db.sql.value("SELECT count(*) FROM price_observation")).toBe(1);
  });

  it("expires a wishlist book once successful syncs have missed it for more than 7 days", async () => {
    const { db } = await setup();
    db.wishlist.upsertRetailer("audible", [wish(DUNE), wish(EMMA)], T0);
    synced(db, "audible", T0);
    db.maintenance.rebuildTbr(T0);
    db.prices.insert([anObservation({ ...DUNE }), anObservation({ ...EMMA })]);

    // Missed by syncs for 3 days: kept.
    db.wishlist.upsertRetailer("audible", [wish(EMMA)], T0 + 3 * D);
    synced(db, "audible", T0 + 3 * D);
    expect(db.maintenance.housekeeping(T0 + 3 * D).wishlistExpired).toBe(0);

    // Missed by syncs for 7 days and 1 ms: gone, with its prices.
    db.wishlist.upsertRetailer("audible", [wish(EMMA)], T0 + RETENTION_MS + 1);
    synced(db, "audible", T0 + RETENTION_MS + 1);
    expect(db.maintenance.housekeeping(T0 + RETENTION_MS + 1)).toMatchObject({ wishlistExpired: 1, observationsDeleted: 1 });
    expect(db.sql.all("SELECT title FROM wishlist_item")).toEqual([{ title: "Emma" }]);
    expect(db.sql.all("SELECT DISTINCT title FROM tbr_book")).toEqual([{ title: "Emma" }]);
    expect(db.sql.all("SELECT title FROM price_observation")).toEqual([{ title: "Emma" }]);
  });

  it("keeps a partial source's wishlist items until successful syncs have missed them for 90 days", async () => {
    const { db } = await setup();
    const sync = (r: C.RetailerCode, books: C.BookKey[], t: number, partial?: boolean) => {
      db.wishlist.upsertRetailer(r, books.map(wish), t, { partial });
      synced(db, r, t);
    };
    // Chirp lists only on-sale books: Emma's sale ended after the first sync, so only the first one saw her.
    sync("chirp", [DUNE, EMMA], T0, true);
    sync("audible", [PERSUASION], T0);
    sync("chirp", [DUNE], T0 + RETENTION_ON_SALE_ONLY_MS, true);
    sync("audible", [], T0 + RETENTION_ON_SALE_ONLY_MS);

    expect(db.maintenance.housekeeping(T0 + RETENTION_ON_SALE_ONLY_MS).wishlistExpired).toBe(1); // Audible's, after 7 days
    sync("chirp", [DUNE], T0 + RETENTION_ON_SALE_ONLY_MS + 1, true);
    expect(db.maintenance.housekeeping(T0 + RETENTION_ON_SALE_ONLY_MS + 1).wishlistExpired).toBe(1); // Emma, after 90
    expect(db.sql.all("SELECT origin, title FROM wishlist_item ORDER BY id")).toEqual([
      { origin: "retailer:chirp", title: "Dune" },
    ]);

    // A full fetch clears the flag for the whole source, back to 7 days.
    const t = T0 + RETENTION_ON_SALE_ONLY_MS + 1;
    sync("chirp", [EMMA], t + 1);
    expect(db.maintenance.housekeeping(t + 1).wishlistExpired).toBe(0);
    sync("chirp", [EMMA], t + RETENTION_MS + 1);
    expect(db.maintenance.housekeeping(t + RETENTION_MS + 1).wishlistExpired).toBe(1);
    expect(db.sql.all("SELECT title FROM wishlist_item")).toEqual([{ title: "Emma" }]);
  });

  it("never expires a tracked retailer's owned books, only an untracked one's", async () => {
    const { db, s } = await setup();
    s.owned(
      anOwnedBook({ ...DUNE, retailer: "audible", lastSeen: T0 - 60 * D }),
      anOwnedBook({ ...DUNE, retailer: "kindle", format: "ebook", lastSeen: T0 - RETENTION_MS - 1 }),
      anOwnedBook({ ...EMMA, retailer: "librofm", lastSeen: T0 - RETENTION_MS - 1 }),
      anOwnedBook({ ...PERSUASION, retailer: "librofm", lastSeen: T0 - RETENTION_MS }),
    );
    expect(db.maintenance.housekeeping(T0).ownedExpired).toBe(1);
    expect(db.sql.all("SELECT retailer, title FROM owned_book ORDER BY retailer, title")).toEqual([
      { retailer: "audible", title: "Dune" },
      { retailer: "kindle", title: "Dune" },
      { retailer: "librofm", title: "Persuasion" },
    ]);
  });

  it("expires unknowns at exactly 7 days", async () => {
    const { db, s } = await setup();
    s.unknown(
      { retailer: "audible", ...DUNE, format: "audiobook", markedAt: T0 - UNKNOWN_TTL_MS },
      { retailer: "audible", ...EMMA, format: "audiobook", markedAt: T0 - UNKNOWN_TTL_MS + 1 },
    );
    expect(db.maintenance.housekeeping(T0).unknownsExpired).toBe(1);
    expect(db.sql.all("SELECT title FROM unknown_book")).toEqual([{ title: "Emma" }]);
  });

  it("drops exchange rates no observation needs", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook(DUNE));
    s.fx(rates("2026-06-01"), rates("2026-06-15"), rates("2026-11-30"));
    s.observations(
      anObservation({ observedAt: at("2026-06-20") }),
      // Off the TBR: pruned first, so it no longer holds on to 06-01.
      anObservation({ ...PERSUASION, observedAt: at("2026-06-05") }),
    );
    expect(db.maintenance.housekeeping(T0).fxDeleted).toBe(2);
    expect(fxDates(db)).toEqual(["2026-06-15", "2026-11-30"]);
  });

  it("keeps the earliest rates for observations older than every rate", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook(DUNE));
    s.fx(rates("2026-06-15"), rates("2026-07-01"), rates("2026-11-30"));
    s.observations(anObservation({ observedAt: at("2026-01-10") }));
    db.maintenance.housekeeping(T0);
    expect(fxDates(db)).toEqual(["2026-06-15", "2026-11-30"]);
  });

  it("keeps only the newest rates when there are no observations", async () => {
    const { db, s } = await setup();
    s.fx(rates("2026-06-15"), rates("2026-11-30"));
    expect(db.maintenance.housekeeping(T0).fxDeleted).toBe(2);
    expect(fxDates(db)).toEqual(["2026-11-30"]);
  });

  it("returns the counts it deleted", async () => {
    const { db, s } = await setup();
    // An export backs Dune, so the rebuild the expired wishlist item triggers keeps it on the TBR.
    s.exportList({}, [DUNE]);
    s.tbr(aTbrBook(DUNE));
    s.observations(anObservation({ observedAt: at("2026-11-20") }), anObservation({ ...EMMA }));
    s.unknown({ retailer: "audible", ...DUNE, format: "audiobook", markedAt: T0 - UNKNOWN_TTL_MS });
    s.wishlist(aWishlistItem({ origin: "retailer:audible", format: "audiobook", lastSeen: T0 - RETENTION_MS - 1 }));
    synced(db, "audible", T0);
    s.owned(anOwnedBook({ retailer: "librofm", lastSeen: T0 - RETENTION_MS - 1 }));
    s.fx({ date: "2026-11-01", perEur: { USD: 1.08 } }, { date: "2026-11-02", perEur: { USD: 1.08 } }, rates("2026-11-30"));
    expect(db.maintenance.housekeeping(T0)).toEqual({
      observationsDeleted: 1, unknownsExpired: 1, wishlistExpired: 1, ownedExpired: 1, fxDeleted: 1,
    });
    expect(db.maintenance.housekeeping(T0)).toEqual({
      observationsDeleted: 0, unknownsExpired: 0, wishlistExpired: 0, ownedExpired: 0, fxDeleted: 0,
    });
  });
});

describe("deleteAll", () => {
  it("deleteAll empties every table, including connections, and destroys the key", async () => {
    const vault = { encrypt: vi.fn(), decrypt: vi.fn(), destroy: vi.fn(async () => {}) };
    const { db, s } = await setup({ vault: vault as never });
    const e = s.exportList({}, [DUNE, EMMA]);
    s.wishlist(aWishlistItem({ origin: "retailer:audible", format: "audiobook" }));
    s.sync("wishlist_sync", { retailer: "audible", at: T0, ok: true, kind: "full", count: 1, details: null });
    s.sync("library_sync", { retailer: "audible", at: T0, ok: true, kind: "full", count: 1, details: null });
    s.tbr(aTbrBook(DUNE));
    s.mute(EMMA);
    s.observations(anObservation());
    s.fx(rates("2026-11-30"));
    s.run();
    s.unknown({ retailer: "audible", ...EMMA, format: "audiobook", markedAt: T0 });
    s.owned(anOwnedBook());
    db.sql.run(
      "INSERT INTO connection(provider, state, label, locale, tokens, markers, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ["chirp", "connected", "me", "us", '{"v":1,"iv":"x","ct":"y"}', "{}", T0],
    );

    const tables = db.sql
      .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .map((r) => r.name);
    expect(tables).toContain("connection");
    expect(tables).toContain("sqlite_sequence");
    for (const t of tables) expect(db.sql.value(`SELECT count(*) FROM "${t}"`), t).toBeGreaterThan(0);

    await db.maintenance.deleteAll();

    expect(vault.destroy).toHaveBeenCalledOnce();
    for (const t of tables) expect(db.sql.value(`SELECT count(*) FROM "${t}"`), t).toBe(0);
    const settings = db.settings.get();
    expect(settings.region).toBe("us");
    expect(settings.trackedRetailers).toEqual([]);
    const again = s.exportList();
    expect(again.id).toBe(1);
    expect(e.id).toBe(1);
  });

  it("deleteAll leaves no connection row, label or pending sign-in, and destroys the key after the wipe", async () => {
    let connectionsAtDestroy: unknown = null;
    const vault = {
      encrypt: vi.fn(), decrypt: vi.fn(),
      destroy: vi.fn(async () => {
        connectionsAtDestroy = db.sql.value("SELECT count(*) FROM connection");
      }),
    };
    const { db } = await setup({ vault: vault as never });
    const insert = "INSERT INTO connection(provider, state, label, locale, tokens, pending, pending_expires_at, markers, " +
      "updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";
    db.sql.run(insert, ["amazon", "connected", "reader@example.com", "us", '{"v":1,"iv":"a","ct":"b"}', null, null,
      '{"kindleNewestAsin":"B00ASIN001"}', T0]);
    db.sql.run(insert, ["kobo", "disconnected", "Kobo reader", null, null, '{"v":1,"iv":"c","ct":"d"}', T0 + D, "{}", T0]);

    await db.maintenance.deleteAll();

    expect(db.sql.value("SELECT count(*) FROM connection")).toBe(0);
    expect(vault.destroy).toHaveBeenCalledOnce();
    expect(connectionsAtDestroy).toBe(0);
  });

  it("deleteAll cancels token and pending writes in flight across the key's destruction", async () => {
    // The vault finishes encrypting only once the key is destroyed, so both writes land after deleteAll's wipe.
    const inner = createTokenVault(memoryKeyStore());
    let release!: () => void;
    const destroyed = new Promise<void>((r) => (release = r));
    const vault: TokenVault = {
      encrypt: async (v, c) => {
        await destroyed;
        return inner.encrypt(v, c);
      },
      decrypt: (b, c) => inner.decrypt(b, c),
      destroy: async () => {
        await inner.destroy();
        release();
      },
    };
    const { db } = await setup({ vault });
    const save = db.connections.saveTokens("chirp", { accessToken: "SECRET-C" } as never, { label: "reader@example.com" });
    const pending = db.connections.setPending("amazon", {
      provider: "amazon", codeVerifier: "VERIFIER", serial: "S1", locale: "us", createdAt: T0, expiresAt: T0 + D,
    });

    await db.maintenance.deleteAll();
    await Promise.allSettled([save, pending]);

    expect(db.sql.value("SELECT count(*) FROM connection")).toBe(0);
    expect(JSON.stringify(db.sql.all("SELECT * FROM connection"))).not.toContain("reader@example.com");
    expect(db.connections.list()).toEqual([]);
    // Writes made after the wipe are kept.
    await db.connections.saveTokens("chirp", { accessToken: "after" } as never, { label: "new@example.com" });
    expect(db.connections.get("chirp")).toMatchObject({ state: "connected", label: "new@example.com" });
  });

  it("deleteAll removes token and pending writes started while the key is being destroyed", async () => {
    // destroy() waits on a gate, so writes can start, and land under the old key, after the wipe's tx.
    const inner = createTokenVault(memoryKeyStore());
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const vault: TokenVault = {
      encrypt: (v, c) => inner.encrypt(v, c),
      decrypt: (b, c) => inner.decrypt(b, c),
      destroy: async () => {
        await gate;
        await inner.destroy();
      },
    };
    const { db } = await setup({ vault });
    await db.connections.saveTokens("librofm", { accessToken: "L" } as never, { label: "listener" });

    const del = db.maintenance.deleteAll();
    const save = db.connections.saveTokens("chirp", { accessToken: "SECRET-C" } as never, { label: "reader@example.com" });
    const pending = db.connections.setPending("kobo", {
      provider: "kobo", code: "C0DE", activationUrl: "https://example.com/a", pollUrl: "https://example.com/p",
      deviceId: "d", serialNumber: "s", createdAt: T0, expiresAt: T0 + D,
    });
    await Promise.all([save, pending]);
    expect(db.sql.value("SELECT count(*) FROM connection")).toBe(2); // landed during destroy()
    open();
    await del;

    expect(db.sql.value("SELECT count(*) FROM connection")).toBe(0);
    expect(JSON.stringify(db.sql.all("SELECT * FROM connection"))).not.toContain("reader@example.com");
    expect(db.connections.list()).toEqual([]);
    // Writes made once deleteAll has resolved are kept.
    await db.connections.saveTokens("chirp", { accessToken: "after" } as never, { label: "new@example.com" });
    expect(db.connections.get("chirp")).toMatchObject({ state: "connected", label: "new@example.com" });
    expect(await db.connections.getTokens("chirp")).toEqual({ accessToken: "after" });
  });

  it("deleteAll leaves no deleted text in the database file", async () => {
    const { db, s } = await setup({ vault: createTokenVault(memoryKeyStore()) });
    const books = Array.from({ length: 300 }, (_, i) => ({ title: `Secret Shelf Title ${i}`, authors: "Hidden Author" }));
    s.exportList({ displayName: "Private list" }, books);
    s.tbr(...books.map((b) => aTbrBook(b)));
    s.observations(...books.map((b) => anObservation(b)));
    await db.connections.saveTokens("chirp", { accessToken: "T" } as never, { label: "reader@example.com" });
    for (const marker of ["Secret Shelf Title", "Hidden Author", "reader@example.com", "Private list"]) {
      expect(fileText(db.sql), marker).toContain(marker);
    }

    await db.maintenance.deleteAll();

    const text = fileText(db.sql);
    for (const marker of ["Secret Shelf Title", "Hidden Author", "reader@example.com", "Private list"]) {
      expect(text, marker).not.toContain(marker);
    }
    expect(db.sql.value("PRAGMA freelist_count")).toBe(0);
  });

  it("a failed VACUUM does not fail deleteAll, which has already deleted everything", async () => {
    const vault = { encrypt: vi.fn(), decrypt: vi.fn(), destroy: vi.fn(async () => {}) };
    const { db, s } = await setup({ vault: vault as never });
    s.exportList({}, [DUNE]);
    const exec = db.sql.exec.bind(db.sql);
    const spy = vi.spyOn(db.sql, "exec").mockImplementation((text) => {
      if (text === "VACUUM") throw new Error("no spare pool slot");
      exec(text);
    });
    await expect(db.maintenance.deleteAll()).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalledWith("VACUUM");
    expect(vault.destroy).toHaveBeenCalledOnce();
    expect(db.sql.value("SELECT count(*) FROM wishlist_item")).toBe(0);
    expect(fileText(db.sql)).not.toContain("Frank Herbert");
  });

  it("a deleted row is zeroed in the file at once, before any VACUUM", async () => {
    const { db, s } = await setup();
    const e = s.exportList({ displayName: "Kept list" }, [{ title: "Removed Book Marker", authors: "Gone Author" }]);
    s.exportList({ displayName: "Other list" }, [DUNE]);
    db.exports.remove(e.id);
    const text = fileText(db.sql);
    expect(text).not.toContain("Removed Book Marker");
    expect(text).not.toContain("Kept list");
    expect(text).toContain("Other list");
  });

  it("deleteAll reports a key it could not destroy as key_destroy_failed, after deleting every row", async () => {
    const vault = { encrypt: vi.fn(), decrypt: vi.fn(), destroy: vi.fn(async () => {
      throw new Error("indexeddb unavailable");
    }) };
    const { db, s } = await setup({ vault: vault as never });
    s.exportList({}, [DUNE]);
    const epoch = db.epoch;

    await expect(db.maintenance.deleteAll()).rejects.toThrow(/^key_destroy_failed$/);

    expect(db.sql.value("SELECT count(*) FROM wishlist_item")).toBe(0);
    expect(db.sql.value("SELECT count(*) FROM library_export")).toBe(0);
    expect(db.epoch).not.toBe(epoch);
  });

  it("a failed wipe cancels no token write", async () => {
    const { db, s } = await setup({ vault: createTokenVault(memoryKeyStore()) });
    s.tbr(aTbrBook(DUNE));
    db.sql.exec("CREATE TRIGGER no_wipe BEFORE DELETE ON tbr_book BEGIN SELECT RAISE(ABORT, 'blocked'); END");
    const save = db.connections.saveTokens("chirp", { accessToken: "C" } as never, { label: "reader@example.com" });
    await expect(db.maintenance.deleteAll()).rejects.toThrow("blocked");
    await save;
    expect(db.connections.get("chirp")).toMatchObject({ state: "connected", label: "reader@example.com" });
  });

  it("does not destroy the key when the wipe fails", async () => {
    const vault = { encrypt: vi.fn(), decrypt: vi.fn(), destroy: vi.fn(async () => {}) };
    const { db, s } = await setup({ vault: vault as never });
    s.tbr(aTbrBook(DUNE));
    db.sql.exec("CREATE TRIGGER no_wipe BEFORE DELETE ON tbr_book BEGIN SELECT RAISE(ABORT, 'blocked'); END");
    await expect(db.maintenance.deleteAll()).rejects.toThrow("blocked");
    expect(vault.destroy).not.toHaveBeenCalled();
    expect(db.sql.value("SELECT count(*) FROM settings")).toBe(1);
    expect(db.sql.value("SELECT count(*) FROM tbr_book WHERE is_internal = 0")).toBe(1);
  });
});
