import type * as C from "../../core";
import type { Database } from "../api";
import { assembleDatabase } from "../database";
import { openMemoryDb, type SqlDb } from "../driver";
import { migrate } from "../migrations";
import { createTokenVault, memoryKeyStore, type TokenVault } from "../vault";

/** The default test clock. */
export const T0: number = Date.UTC(2026, 11, 1, 12);

export interface TestDatabase extends Database { readonly sql: SqlDb }

/** An in-memory, migrated database with `sql` attached for raw seeding and assertions. */
export async function openTestDatabase(
  o: { now?: () => number; settings?: Partial<C.Settings>; vault?: TokenVault } = {},
): Promise<TestDatabase> {
  const sql = await openMemoryDb();
  const schemaVersion = migrate(sql);
  const db = assembleDatabase(sql, {
    driver: "memory",
    vault: o.vault ?? createTokenVault(memoryKeyStore()),
    now: o.now ?? (() => T0),
    schemaVersion,
  });
  const test: TestDatabase = Object.assign(db, { sql });
  if (o.settings) test.settings.save({ ...test.settings.get(), ...o.settings });
  return test;
}

/**
 * Every page of the database file as Latin-1 text, free pages included (sqlite_dbpage), so a test can check that
 * deleted content is gone from the bytes and not only from the tables.
 */
export function fileText(sql: SqlDb): string {
  const latin1 = new TextDecoder("latin1");
  return sql
    .all<{ data: Uint8Array }>("SELECT data FROM sqlite_dbpage ORDER BY pgno")
    .map((p) => latin1.decode(p.data))
    .join("");
}
