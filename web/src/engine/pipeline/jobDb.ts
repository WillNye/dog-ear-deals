import { DatabaseReplacedError } from "../../db";
import type { Database } from "../../db";

/** `base` with some members replaced; every other member is read from `base` when used (so later spies still count). */
function overlay<T extends object>(base: T, over: Partial<T>): T {
  return new Proxy(base, {
    get: (target, p) => (Object.hasOwn(over, p) ? over[p as keyof T] : Reflect.get(target, p)),
  });
}

/**
 * The database a check or sync works on: reads go to `db`, and every write the pipeline makes goes through
 * `db.forEpoch(epoch)` (Plan 4 R1/R2), so a job whose network calls finish after "Delete all data" or a backup restore
 * throws DatabaseReplacedError instead of writing rows back. The few pipeline writes JobWrites doesn't cover
 * (`maintenance.rebuildTbr` and `housekeeping`, `fx.upsert`) check the epoch the same way first.
 *
 * Capture `epoch` once, when the job starts, and never re-read it after an await.
 */
export function jobDatabase(db: Database, epoch: number): Database {
  const w = db.forEpoch(epoch);
  const guarded = <A extends unknown[], R>(fn: (...a: A) => R) => (...a: A): R => {
    if (db.epoch !== epoch) throw new DatabaseReplacedError();
    return fn(...a);
  };
  return overlay(db, {
    owned: overlay(db.owned, { upsert: w.owned.upsert, recordSync: w.owned.recordSync }),
    wishlist: overlay(db.wishlist, { upsertRetailer: w.wishlist.upsertRetailer, recordSync: w.wishlist.recordSync }),
    prices: overlay(db.prices, { insert: w.prices.insert }),
    unknowns: overlay(db.unknowns, { add: w.unknowns.add }),
    runs: overlay(db.runs, { start: w.runs.start, saveProgress: w.runs.saveProgress, finish: w.runs.finish }),
    tbr: overlay(db.tbr, { setEnrichment: w.tbr.setEnrichment, fillCovers: w.tbr.fillCovers }),
    connections: overlay(db.connections, { setState: w.connections.setState, setMarkers: w.connections.setMarkers }),
    maintenance: overlay(db.maintenance, {
      rebuildTbr: guarded((now: number) => db.maintenance.rebuildTbr(now)),
      housekeeping: guarded((now: number) => db.maintenance.housekeeping(now)),
    }),
    fx: overlay(db.fx, { upsert: guarded((r: Parameters<Database["fx"]["upsert"]>[0], at: number) => db.fx.upsert(r, at)) }),
  });
}
