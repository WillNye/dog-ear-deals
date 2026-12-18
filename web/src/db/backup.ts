/**
 * Versioned JSON backup and atomic restore (spec §5.5, §6.5; contract §3.5). Every table except `connection` is
 * exported, without the derived `search_text` and `match_key` columns. A file is fully validated before any SQL uses
 * a name from it, and a restore replaces all data, `connection` included, in one tx.
 */
import type { BackupError, BackupFileV1, BackupPreview, BackupService, BackupTable } from "./api";
import type { DbContext } from "./context";
import type { SqlBind, SqlDb } from "./driver";
import { KeyDestroyFailed, replaceAllData } from "./maintenance";
import { SCHEMA_VERSION } from "./migrations";
import { bookColumns } from "./rows";

/** Contract order. Never `connection`. */
export const BACKUP_TABLES: readonly BackupTable[] = [
  "settings", "library_export", "wishlist_item", "wishlist_sync", "tbr_book", "book_pref", "price_observation",
  "fx_rate", "run", "unknown_book", "owned_book", "library_sync",
];

type Tables = BackupFileV1["tables"];

/**
 * Keyed by the schema version a file is upgraded from: `BACKUP_UPGRADES[v]` turns version-v tables into version v + 1
 * tables. Empty: version 2 only added `wishlist_item.partial_source`, whose default fills a version-1 file's rows.
 */
export const BACKUP_UPGRADES: Readonly<Record<number, (t: Tables) => Tables>> = {};

const FORMAT = "dog-ear-deals-backup";
const DERIVED: readonly string[] = ["match_key", "search_text"];

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCell = (v: unknown): boolean =>
  v === null || typeof v === "string" || (typeof v === "number" && Number.isFinite(v));

/** Column names in schema order and primary-key columns in key order. `table` is always a BACKUP_TABLES member. */
function tableInfo(sql: SqlDb, table: BackupTable): { columns: string[]; pk: string[] } {
  const rows = sql.all<{ name: string; pk: number }>("SELECT name, pk FROM pragma_table_info(?) ORDER BY cid", [table]);
  return {
    columns: rows.map((r) => r.name),
    pk: rows.filter((r) => r.pk > 0).sort((a, b) => a.pk - b.pk).map((r) => r.name),
  };
}

/** Every table entry has unique string columns and rows of that width holding only strings, finite numbers or null. */
function wellFormed(tables: unknown): tables is Record<string, { columns: string[]; rows: unknown[][] }> {
  if (!isRecord(tables)) return false;
  for (const t of Object.values(tables)) {
    if (!isRecord(t) || !Array.isArray(t.columns) || !Array.isArray(t.rows)) return false;
    const columns: unknown[] = t.columns;
    if (!columns.every((c) => typeof c === "string") || new Set(columns).size !== columns.length) return false;
    for (const r of t.rows as unknown[]) {
      if (!Array.isArray(r) || r.length !== columns.length || !r.every(isCell)) return false;
    }
  }
  return true;
}

type Checked = { ok: true; exportedAt: number; tables: Tables } | BackupError;
const fail = (error: BackupError["error"]): BackupError => ({ ok: false, error });

/** Validates a parsed file and upgrades its tables to the current schema. Runs no SQL with a name from the file. */
function check(sql: SqlDb, json: unknown): Checked {
  if (!isRecord(json) || json.format !== FORMAT || json.version !== 1) return fail("not_backup");
  const from = json.schemaVersion;
  if (typeof from === "number" && from > SCHEMA_VERSION) return fail("newer_version");
  if (typeof from !== "number" || !Number.isInteger(from) || from < 1) return fail("corrupt");
  const exportedAt = json.exportedAt;
  if (typeof exportedAt !== "number" || !Number.isFinite(exportedAt)) return fail("corrupt");
  if (!wellFormed(json.tables)) return fail("corrupt");

  let tables = json.tables as Tables;
  try {
    for (let v = from; v < SCHEMA_VERSION; v++) {
      const up = BACKUP_UPGRADES[v];
      if (up) tables = up(tables);
    }
  } catch {
    return fail("corrupt");
  }
  if (!wellFormed(tables)) return fail("corrupt");
  if (Object.keys(tables).length !== BACKUP_TABLES.length || !BACKUP_TABLES.every((t) => has(tables, t))) {
    return fail("corrupt");
  }
  for (const t of BACKUP_TABLES) {
    const known = new Set(tableInfo(sql, t).columns);
    if (!tables[t].columns.every((c) => known.has(c))) return fail("corrupt");
  }
  return { ok: true, exportedAt, tables };
}

/** Strips a trailing ".0" from a floatified ISBN (contract §2.4). */
const normalizeIsbn = (v: unknown): unknown => (typeof v === "string" ? v.replace(/^(\d+)\.0$/, "$1") : v);

/** Inserts by column name, leaving out any derived column from the file and recomputing it with `bookColumns`. */
function insertTable(sql: SqlDb, table: BackupTable, data: { columns: string[]; rows: unknown[][] }): void {
  const derived = DERIVED.filter((c) => tableInfo(sql, table).columns.includes(c));
  const kept = data.columns.map((c, i) => ({ c, i })).filter(({ c }) => !DERIVED.includes(c));
  const columns = [...kept.map(({ c }) => c), ...derived];
  const statement = `INSERT INTO ${quote(table)}(${columns.map(quote).join(", ")})
                     VALUES (${columns.map(() => "?").join(", ")})`;
  const title = data.columns.indexOf("title");
  const authors = data.columns.indexOf("authors");
  for (const row of data.rows) {
    const values = kept.map(({ c, i }) => (c === "audiobook_isbn" ? normalizeIsbn(row[i]) : row[i]) as SqlBind);
    if (derived.length) {
      const d = bookColumns({ title: row[title] as string, authors: row[authors] as string });
      for (const c of derived) values.push(d[c as keyof typeof d]);
    }
    sql.run(statement, values);
  }
}

export function createBackupService(ctx: DbContext): BackupService {
  const sql = ctx.sql;
  return {
    create(now) {
      return sql.tx(() => {
        const tables = {} as Tables;
        for (const t of BACKUP_TABLES) {
          const info = tableInfo(sql, t);
          const columns = info.columns.filter((c) => !DERIVED.includes(c));
          const order = info.pk.length ? info.pk.map(quote).join(", ") : "rowid";
          const rows = sql.all(`SELECT ${columns.map(quote).join(", ")} FROM ${quote(t)} ORDER BY ${order}`);
          tables[t] = { columns, rows: rows.map((r) => columns.map((c) => r[c])) };
        }
        return { format: FORMAT, version: 1, schemaVersion: SCHEMA_VERSION, exportedAt: now, tables };
      });
    },

    inspect(json): BackupPreview | BackupError {
      const r = check(sql, json);
      if (!r.ok) return r;
      const counts = Object.fromEntries(BACKUP_TABLES.map((t) => [t, r.tables[t].rows.length])) as Record<BackupTable, number>;
      return { ok: true, exportedAt: r.exportedAt, counts };
    },

    async restore(file) {
      const r = check(sql, file);
      if (!r.ok) throw new Error(`backup_${r.error}`);
      try {
        await replaceAllData(ctx, () => {
          for (const t of BACKUP_TABLES) insertTable(sql, t, r.tables[t]);
          sql.run(
            `UPDATE run SET status = 'cancelled', error = 'interrupted', finished_at = updated_at WHERE status = 'running'`,
          );
        });
      } catch (e) {
        // The restore committed and every connection row is gone, so no blob is left under the old key; reporting
        // the restore as failed would be wrong. The user reconnects retailers either way.
        if (!(e instanceof KeyDestroyFailed)) throw e;
      }
    },
  };
}
