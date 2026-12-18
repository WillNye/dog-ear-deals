/**
 * Global, versioned migrations (spec §6.2). `PRAGMA user_version` holds the applied version. Each migration runs in
 * its own transaction together with the version bump, so a failure leaves the previous version intact.
 */
import { DbOpenError, type SqlDb } from "../driver";
import { init } from "./0001_init";
import { wishlistPartialSource } from "./0002_wishlist_partial_source";

export interface Migration { version: number; name: string; up(db: SqlDb): void }

export const MIGRATIONS: readonly Migration[] = [init, wishlistPartialSource];
/** MIGRATIONS.at(-1).version, now 2: 1 is the first schema, 2 adds `wishlist_item.partial_source`. */
export const SCHEMA_VERSION: number = MIGRATIONS[MIGRATIONS.length - 1].version;

/** Applies pending migrations, each in its own tx, setting PRAGMA user_version. Returns the version. */
export function migrate(db: SqlDb, migrations: readonly Migration[] = MIGRATIONS): number {
  const latest = migrations.length ? migrations[migrations.length - 1].version : 0;
  let current = Number(db.value("PRAGMA user_version") ?? 0);
  if (current > latest) {
    throw new DbOpenError("newer_schema", `The database is from a newer version of the app (schema ${current} > ${latest}).`);
  }
  for (const m of migrations) {
    if (m.version <= current) continue;
    if (!Number.isInteger(m.version)) throw new Error(`migration ${m.name} has a non-integer version`);
    db.tx(() => {
      m.up(db);
      db.exec(`PRAGMA user_version = ${m.version}`);
    });
    current = m.version;
  }
  return current;
}
