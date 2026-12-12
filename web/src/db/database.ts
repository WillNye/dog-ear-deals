import type { Database } from "./api";
import { createBackupService } from "./backup";
import type { DbContext } from "./context";
import type { SqlDb } from "./driver";
import { jobWrites } from "./epoch";
import { createMaintenance } from "./maintenance";
import { createConnectionRepo } from "./repos/connections";
import { createExportRepo } from "./repos/exports";
import { createFxRepo } from "./repos/fx";
import { createOwnedRepo } from "./repos/owned";
import { createPrefRepo } from "./repos/prefs";
import { createPriceRepo } from "./repos/prices";
import { createRunRepo } from "./repos/runs";
import { createSettingsRepo } from "./repos/settings";
import { createTbrRepo } from "./repos/tbr";
import { createUnknownRepo } from "./repos/unknowns";
import { createWishlistRepo } from "./repos/wishlist";
import type { TokenVault } from "./vault";
import { createViews } from "./views";

/** Builds the context, then the facade from every factory, then points the context at the facade. */
export function assembleDatabase(
  sql: SqlDb,
  o: { driver: "opfs" | "memory"; vault: TokenVault; now: () => number; schemaVersion: number },
): Database {
  let facade: Database | null = null;
  const ctx: DbContext = {
    sql,
    vault: o.vault,
    now: () => o.now(),
    epoch: 0,
    get db(): Database {
      if (!facade) throw new Error("ctx.db read while the database was still being assembled");
      return facade;
    },
  };
  const db: Database = {
    tx: <T>(fn: () => T): T => sql.tx(fn),
    schemaVersion: o.schemaVersion,
    driver: o.driver,
    get epoch() {
      return ctx.epoch;
    },
    forEpoch: (epoch) => jobWrites(ctx, epoch),
    settings: createSettingsRepo(ctx),
    connections: createConnectionRepo(ctx),
    exports: createExportRepo(ctx),
    wishlist: createWishlistRepo(ctx),
    tbr: createTbrRepo(ctx),
    prefs: createPrefRepo(ctx),
    owned: createOwnedRepo(ctx),
    prices: createPriceRepo(ctx),
    unknowns: createUnknownRepo(ctx),
    runs: createRunRepo(ctx),
    fx: createFxRepo(ctx),
    views: createViews(ctx),
    maintenance: createMaintenance(ctx),
    backup: createBackupService(ctx),
    close: () => sql.close(),
  };
  facade = db;
  return db;
}
