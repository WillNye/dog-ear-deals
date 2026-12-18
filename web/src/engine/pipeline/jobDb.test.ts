// @vitest-environment node
import { expect, it, vi } from "vitest";
import { DatabaseReplacedError } from "../../db";
import { anOwnedBook } from "../../db/testing/builders";
import { openTestDatabase } from "../../db/testing/testDb";
import { seedTbr, T0 } from "../testing/fakes";
import { jobDatabase } from "./jobDb";
import { emptySummary } from "./ledger";

it("writes through the job's epoch and reads the live database", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["chirp"] } });
  const forEpoch = vi.spyOn(db, "forEpoch");
  const job = jobDatabase(db, db.epoch);
  expect(forEpoch).toHaveBeenCalledWith(0);
  job.owned.upsert("chirp", [anOwnedBook({ retailer: "chirp", format: "audiobook" })], { kind: "full", now: T0 });
  expect(db.owned.listFor(["chirp"])).toHaveLength(1);
  expect(job.owned.listFor(["chirp"])).toHaveLength(1);
  expect(job.settings.get().trackedRetailers).toEqual(["chirp"]);
  expect(job.epoch).toBe(db.epoch);
});

it("once the data is replaced, every job write throws and writes nothing", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["chirp"] } });
  seedTbr(db, [{ title: "One", authors: "A" }]);
  const job = jobDatabase(db, db.epoch);
  const run = job.runs.start(T0);
  await db.maintenance.deleteAll();
  const writes: (() => unknown)[] = [
    () => job.owned.upsert("chirp", [], { kind: "full", now: T0 }),
    () => job.owned.recordSync({ retailer: "chirp", at: T0, ok: true, kind: "full", count: 0, details: null }),
    () => job.wishlist.upsertRetailer("chirp", [], T0),
    () => job.wishlist.recordSync({ retailer: "chirp", at: T0, ok: true, kind: "full", count: 0, details: null }),
    () => job.prices.insert([]),
    () => job.unknowns.add([], T0),
    () => job.runs.saveProgress(run.id, { resume: null }, T0),
    () => job.runs.finish(run.id, { status: "cancelled", error: null, summary: emptySummary() }, T0),
    () => job.tbr.setEnrichment({ title: "One", authors: "A", format: "any" }, { enrichedAt: T0 }),
    () => job.tbr.fillCovers([]),
    () => job.connections.setState("chirp", "expired"),
    () => job.connections.setMarkers("kobo", {}),
    () => job.maintenance.rebuildTbr(T0),
    () => job.maintenance.housekeeping(T0),
    () => job.fx.upsert({ date: "2026-12-10", perEur: { USD: 1.05 } }, T0),
  ];
  for (const w of writes) expect(w).toThrow(DatabaseReplacedError);
  expect(db.fx.latest()).toBeNull();
  expect(db.tbr.list()).toEqual([]);
});
