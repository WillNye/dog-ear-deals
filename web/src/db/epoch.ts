/**
 * The data epoch: "Delete all data" and backup restore move it on once their transaction commits. A sync or run reads
 * `db.epoch` when it starts and writes its results through `db.forEpoch(epoch)`, so a job whose network calls finish
 * after the data was replaced cannot write wishlist, owned, price or run rows back (defence in depth behind contract
 * decision 7, under which the engine cancels and awaits the active job first). The repositories are synchronous, so
 * the check and the write it guards run with nothing in between.
 */
import type { JobWrites } from "./api";
import type { DbContext } from "./context";

/** A job's write after the data it started from was replaced. Fixed message: no row data. */
export class DatabaseReplacedError extends Error {
  constructor() {
    super("the database was replaced since this job started");
    this.name = "DatabaseReplacedError";
  }
}

export function jobWrites(ctx: DbContext, epoch: number): JobWrites {
  const check = (): void => {
    if (ctx.epoch !== epoch) throw new DatabaseReplacedError();
  };
  // The facade is read on each call, never captured at build time.
  const db = () => ctx.db;
  return {
    wishlist: {
      upsertRetailer: (...a) => (check(), db().wishlist.upsertRetailer(...a)),
      recordSync: (...a) => (check(), db().wishlist.recordSync(...a)),
    },
    owned: {
      upsert: (...a) => (check(), db().owned.upsert(...a)),
      recordSync: (...a) => (check(), db().owned.recordSync(...a)),
    },
    prices: { insert: (...a) => (check(), db().prices.insert(...a)) },
    unknowns: { add: (...a) => (check(), db().unknowns.add(...a)) },
    runs: {
      start: (...a) => (check(), db().runs.start(...a)),
      saveProgress: (...a) => (check(), db().runs.saveProgress(...a)),
      finish: (...a) => (check(), db().runs.finish(...a)),
    },
    tbr: {
      setEnrichment: (...a) => (check(), db().tbr.setEnrichment(...a)),
      fillCovers: (...a) => (check(), db().tbr.fillCovers(...a)),
    },
    connections: {
      setState: (...a) => (check(), db().connections.setState(...a)),
      setMarkers: (...a) => (check(), db().connections.setMarkers(...a)),
    },
  };
}
