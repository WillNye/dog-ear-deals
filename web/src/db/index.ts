import type { Database } from "./api";
import { assembleDatabase } from "./database";
import { DatabaseReplacedError } from "./epoch";
import { DbOpenError, classifyOpenError, openMemoryDb, openOpfsDb, type SqlDb } from "./driver";
import { migrate } from "./migrations";
import { createTokenVault, indexedDbKeyStore, memoryKeyStore, type TokenVault } from "./vault";

export type * from "./api";
export type { KeyStore, EncryptedBlob, TokenVault } from "./vault";
export type { DbOpenErrorCode } from "./driver";
export { createTokenVault, memoryKeyStore, indexedDbKeyStore, DbOpenError, DatabaseReplacedError };

/** Set on a DbOpenError raised after the database file opened (migrating or setting up over it): the saved data is
 *  there, so the engine must report it, never stand an empty database in for it. */
export type DbOpenStage = "after_open";

/** Opens the driver and migrates it. Every failure rejects with a DbOpenError (Plan 5 maps it to `fatal`). */
export async function openDatabase(opts: { driver: "opfs" | "memory"; vault: TokenVault; now?: () => number }): Promise<Database> {
  let sql: SqlDb | null = null;
  try {
    sql = opts.driver === "opfs" ? await openOpfsDb() : await openMemoryDb();
    const schemaVersion = migrate(sql);
    return assembleDatabase(sql, { driver: opts.driver, vault: opts.vault, now: opts.now ?? Date.now, schemaVersion });
  } catch (e) {
    try {
      sql?.close(); // on OPFS this also pauses the SAH pool, releasing its access handles for other tabs
    } catch {
      // the open error is what matters
    }
    const error = classifyOpenError(e);
    throw sql === null ? error : Object.assign(error, { stage: "after_open" satisfies DbOpenStage });
  }
}
