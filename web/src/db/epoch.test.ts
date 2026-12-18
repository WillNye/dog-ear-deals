// @vitest-environment node
import { describe, expect, it } from "vitest";
import type * as C from "../core";
import type { BackupFileV1 } from "./api";
import { DatabaseReplacedError } from "./epoch";
import { anObservation } from "./testing/builders";
import { seed } from "./testing/seed";
import { T0, openTestDatabase, type TestDatabase } from "./testing/testDb";
import { createTokenVault, memoryKeyStore } from "./vault";

const DUNE = { title: "Dune", authors: "Frank Herbert" };
const wish: C.WishlistItemInput = {
  ...DUNE, format: "audiobook", audiobookIsbn: null, ebookAsin: null, imageUrl: null,
};
const owned: C.OwnedBookInput = {
  ...DUNE, retailer: "audible", format: "audiobook", ebookAsin: null, audiobookIsbn: null, imageUrl: null,
};
const SUMMARY: C.RunSummary = { retailers: {}, warnings: [], durationMs: 0, proxyCalls: 0, dealsFound: 0, tbrCount: 0 };
const synced: C.SyncAttempt = { retailer: "audible", at: T0, ok: true, kind: "full", count: 1, details: null };

async function setup() {
  const db = await openTestDatabase({
    settings: { trackedRetailers: ["audible"] },
    vault: createTokenVault(memoryKeyStore()),
  });
  return { db, s: seed(db) };
}

/** A network call the test finishes by hand. */
function gate() {
  let open!: () => void;
  const done = new Promise<void>((r) => (open = r));
  return { done, open };
}

/** Every write a sync or run makes, through `w`. Each one is expected to throw. */
function everyJobWrite(w: ReturnType<TestDatabase["forEpoch"]>, runId: number): (() => unknown)[] {
  return [
    () => w.wishlist.upsertRetailer("audible", [wish], T0),
    () => w.wishlist.recordSync(synced),
    () => w.owned.upsert("audible", [owned], { kind: "full", now: T0 }),
    () => w.owned.recordSync(synced),
    () => w.prices.insert([anObservation({ runId })]),
    () => w.unknowns.add([{ retailer: "audible", ...DUNE, format: "audiobook" }], T0),
    () => w.runs.start(T0),
    () => w.runs.saveProgress(runId, { summary: SUMMARY }, T0),
    () => w.runs.finish(runId, { status: "succeeded", error: null, summary: SUMMARY }, T0),
    () => w.tbr.setEnrichment({ ...DUNE, format: "audiobook" }, { ebookAsin: "B000000001", enrichedAt: T0 }),
    () => w.tbr.fillCovers([{ key: DUNE, imageUrl: "https://example.com/dune.jpg" }]),
    () => w.connections.setMarkers("kobo", { koboSyncToken: "stale" }),
    () => w.connections.setState("kobo", "expired"),
  ];
}

const counts = (db: TestDatabase) =>
  Object.fromEntries(
    ["wishlist_item", "wishlist_sync", "owned_book", "library_sync", "price_observation", "unknown_book", "run", "tbr_book"]
      .map((t) => [t, db.sql.value<number>(`SELECT count(*) FROM ${t}`)]),
  );

describe("database epoch", () => {
  it("writes through forEpoch(db.epoch) like the repositories themselves", async () => {
    const { db } = await setup();
    const w = db.forEpoch(db.epoch);
    const run = w.runs.start(T0);
    w.wishlist.upsertRetailer("audible", [wish], T0);
    w.wishlist.recordSync(synced);
    w.owned.upsert("audible", [owned], { kind: "full", now: T0 });
    w.prices.insert([anObservation({ runId: run.id })]);
    w.runs.saveProgress(run.id, { summary: SUMMARY }, T0);
    expect(w.runs.finish(run.id, { status: "succeeded", error: null, summary: SUMMARY }, T0).status).toBe("succeeded");
    expect(counts(db)).toMatchObject({ wishlist_item: 1, wishlist_sync: 1, owned_book: 1, price_observation: 1, run: 1 });
  });

  it("a sync in flight across deleteAll writes nothing back when it finishes", async () => {
    const { db } = await setup();
    const network = gate();
    const w = db.forEpoch(db.epoch);
    const run = w.runs.start(T0);
    const job = (async () => {
      await network.done;
      w.wishlist.upsertRetailer("audible", [wish], T0);
    })();

    await db.maintenance.deleteAll();
    network.open();

    await expect(job).rejects.toBeInstanceOf(DatabaseReplacedError);
    for (const write of everyJobWrite(w, run.id)) expect(write).toThrow(DatabaseReplacedError);
    expect(Object.values(counts(db)).every((n) => n === 0)).toBe(true);

    // A job started after the delete writes normally.
    const fresh = db.forEpoch(db.epoch);
    fresh.wishlist.upsertRetailer("audible", [wish], T0);
    expect(db.sql.value("SELECT count(*) FROM wishlist_item")).toBe(1);
  });

  it("a run in flight across restore cannot touch a restored or later run that took its id", async () => {
    const source = await setup();
    source.db.runs.finish(source.db.runs.start(T0).id, { status: "succeeded", error: null, summary: SUMMARY }, T0);
    const file = JSON.parse(JSON.stringify(source.db.backup.create(T0))) as BackupFileV1;

    const { db } = await setup();
    db.runs.finish(db.runs.start(T0).id, { status: "failed", error: "x", summary: SUMMARY }, T0);
    const w = db.forEpoch(db.epoch);
    const stale = w.runs.start(T0 + 1); // id 2
    const network = gate();
    const job = (async () => {
      await network.done;
      w.prices.insert([anObservation({ runId: stale.id, title: "Stale" })]);
    })();

    await db.backup.restore(file);
    const next = db.runs.start(T0 + 2); // AUTOINCREMENT restarts after the restored run 1, so this is id 2 again
    expect(next.id).toBe(stale.id);
    network.open();

    await expect(job).rejects.toBeInstanceOf(DatabaseReplacedError);
    for (const write of everyJobWrite(w, stale.id)) expect(write).toThrow(DatabaseReplacedError);
    expect(db.runs.get(next.id)).toMatchObject({ status: "running", summary: null, updatedAt: T0 + 2 });
    expect(db.sql.value("SELECT count(*) FROM price_observation")).toBe(0);
    expect(db.sql.value("SELECT count(*) FROM wishlist_item")).toBe(0);
  });

  it("a deleteAll that fails replaces nothing, so the job carries on", async () => {
    const { db } = await setup();
    const before = db.epoch;
    const w = db.forEpoch(before);
    db.sql.exec("CREATE TRIGGER no_wipe BEFORE DELETE ON settings BEGIN SELECT RAISE(ABORT, 'blocked'); END");
    await expect(db.maintenance.deleteAll()).rejects.toThrow("blocked");
    expect(db.epoch).toBe(before);
    w.wishlist.upsertRetailer("audible", [wish], T0);
    expect(db.sql.value("SELECT count(*) FROM wishlist_item")).toBe(1);
  });

  it("each deleteAll and restore moves the epoch on, and the error carries no data", async () => {
    const { db } = await setup();
    const first = db.epoch;
    const file = db.backup.create(T0);
    await db.maintenance.deleteAll();
    const second = db.epoch;
    await db.backup.restore(file);
    expect(new Set([first, second, db.epoch]).size).toBe(3);
    const err = (() => {
      try {
        db.forEpoch(first).wishlist.upsertRetailer("audible", [{ ...wish, title: "Private Title" }], T0);
      } catch (e) {
        return e as Error;
      }
      return null;
    })();
    expect(err).toBeInstanceOf(DatabaseReplacedError);
    expect(err?.message).not.toContain("Private Title");
  });
});
