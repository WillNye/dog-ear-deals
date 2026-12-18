/**
 * A small synchronous wrapper over the sqlite-wasm OO1 API. The same engine runs in memory under Node (tests) and on
 * the OPFS SAH-pool VFS in the engine worker.
 */
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import type {
  BindingSpec,
  Database as OoDatabase,
  SAHPoolUtil,
  Sqlite3Static,
  SqlValue as WasmSqlValue,
} from "@sqlite.org/sqlite-wasm";

export type SqlValue = number | string | null | Uint8Array;
export type SqlBind = SqlValue | boolean; // booleans bind as 1/0
export type SqlParams = readonly SqlBind[] | Readonly<Record<string, SqlBind>>;
export type Row = Record<string, SqlValue>;

export interface SqlDb {
  /** One or more statements, no params. */
  exec(sql: string): void;
  run(sql: string, params?: SqlParams): { changes: number; lastId: number };
  /** Plain objects (not null-prototype). */
  all<T = Row>(sql: string, params?: SqlParams): T[];
  get<T = Row>(sql: string, params?: SqlParams): T | undefined;
  value<T extends SqlValue = SqlValue>(sql: string, params?: SqlParams): T | undefined;
  /** SAVEPOINT-based, so it nests. The callback must be synchronous. */
  tx<T>(fn: () => T): T;
  close(): void;
}

export type DbOpenErrorCode = "unsupported" | "locked" | "newer_schema" | "failed";

export class DbOpenError extends Error {
  readonly code: DbOpenErrorCode;
  constructor(code: DbOpenErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "DbOpenError";
    this.code = code;
  }
}

const OPFS_VFS = "opfs-sahpool";
const OPFS_DIRECTORY = ".dogear-sahpool";
const OPFS_FILE = "/dogear.sqlite3";

/** Wraps any open failure as a DbOpenError. Access-handle and lock failures (another tab holds the pool) → "locked". */
export function classifyOpenError(e: unknown): DbOpenError {
  if (e instanceof DbOpenError) return e;
  let locked = false;
  let cur: unknown = e;
  for (let depth = 0; cur != null && depth < 5; depth++) {
    const name = cur instanceof Error ? cur.name : "";
    const message = cur instanceof Error ? cur.message : String(cur);
    if (name === "NoModificationAllowedError" || /access handles?|\block(ed)?\b/i.test(message)) {
      locked = true;
      break;
    }
    cur = cur instanceof Error ? cur.cause : undefined;
  }
  const detail = e instanceof Error ? e.message : String(e);
  return locked
    ? new DbOpenError("locked", `The database is in use elsewhere: ${detail}`, { cause: e })
    : new DbOpenError("failed", `The database could not be opened: ${detail}`, { cause: e });
}

type InitWithOptions = (o: { print: (...a: unknown[]) => void; printErr: (...a: unknown[]) => void }) => Promise<Sqlite3Static>;
let initPromise: Promise<Sqlite3Static> | null = null;

function init(): Promise<Sqlite3Static> {
  if (!initPromise) {
    const noop = () => {};
    // The published typings omit the parameter list on purpose; print/printErr are among the accepted overrides.
    initPromise = (sqlite3InitModule as unknown as InitWithOptions)({ print: noop, printErr: noop });
    initPromise.catch(() => {
      initPromise = null; // let a later open retry
    });
  }
  return initPromise;
}

export async function openMemoryDb(): Promise<SqlDb> {
  const sqlite3 = await init();
  return wrap(new sqlite3.oo1.DB(":memory:", "c"), sqlite3.capi);
}

export async function openOpfsDb(): Promise<SqlDb> {
  let sqlite3: Sqlite3Static;
  try {
    sqlite3 = await init();
  } catch (e) {
    throw classifyOpenError(e);
  }
  return openSahPoolDb(sqlite3);
}

/** The slice of the sqlite3 module that `openSahPoolDb` uses. */
export type SahPoolHost = Pick<Sqlite3Static, "installOpfsSAHPoolVfs" | "capi">;

/**
 * Opens `/dogear.sqlite3` on the SAH-pool VFS. Exported as a test seam; production goes through `openOpfsDb`.
 * - A failed pool init must never delete the pool: by default sqlite-wasm answers an init failure (typically another
 *   tab holding the access handles) with removeVfs(), which deletes `.dogear-sahpool` and the database in it.
 * - A failed init is not cached, so a later open in this worker can retry once the other tab lets go.
 * - `close()` pauses the pool, releasing its access handles so another tab can open the database.
 */
export async function openSahPoolDb(sqlite3: SahPoolHost): Promise<SqlDb> {
  if (typeof (sqlite3 as Partial<SahPoolHost>).installOpfsSAHPoolVfs !== "function") {
    throw new DbOpenError("unsupported", "This browser cannot store the database (no OPFS SAH-pool VFS).");
  }
  const options = {
    name: OPFS_VFS,
    directory: OPFS_DIRECTORY,
    preserveOnInitFailure: true,
    // Present in 3.55's implementation but missing from its typings.
    forceReinitIfPreviouslyFailed: true,
  } as Parameters<Sqlite3Static["installOpfsSAHPoolVfs"]>[0];
  let pool: SAHPoolUtil | null = null;
  try {
    pool = await sqlite3.installOpfsSAHPoolVfs(options);
    // A pool paused by an earlier close() comes back from the cache still paused.
    if (pool.isPaused()) await pool.unpauseVfs();
    const opened = pool;
    return wrap(new opened.OpfsSAHPoolDb(OPFS_FILE), sqlite3.capi, () => {
      opened.pauseVfs();
    });
  } catch (e) {
    try {
      pool?.pauseVfs(); // no file is open on this path, so this only releases the handles
    } catch {
      // the open error is what matters
    }
    throw classifyOpenError(e);
  }
}

function toBind(v: SqlBind): SqlValue {
  return typeof v === "boolean" ? (v ? 1 : 0) : v;
}

function toBinding(params: SqlParams | undefined): BindingSpec | undefined {
  if (params === undefined) return undefined;
  if (Array.isArray(params)) return (params as readonly SqlBind[]).map(toBind);
  const out: Record<string, SqlValue> = {};
  for (const [k, v] of Object.entries(params as Readonly<Record<string, SqlBind>>)) out[k] = toBind(v);
  return out;
}

function fromWasm(v: WasmSqlValue): SqlValue {
  if (typeof v === "bigint") return Number(v);
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (v instanceof Int8Array) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  return v;
}

function plainRow(r: Record<string, WasmSqlValue>): Row {
  const out: Row = {};
  for (const k of Object.keys(r)) out[k] = fromWasm(r[k]);
  return out;
}

function isThenable(v: unknown): v is PromiseLike<unknown> {
  return (typeof v === "object" || typeof v === "function") && v !== null && typeof (v as { then?: unknown }).then === "function";
}

/**
 * Wraps an open OO1 database. `secure_delete` is turned on first, for every driver: SQLite then zeroes deleted
 * content instead of leaving it in free pages, so a deleted row (a removed list, Delete-all) does not linger in
 * the database file (spec §5.5).
 */
function wrap(db: OoDatabase, capi: Sqlite3Static["capi"], onClose?: () => void): SqlDb {
  try {
    db.exec("PRAGMA secure_delete = ON");
  } catch (e) {
    try {
      db.close();
    } catch {
      // the pragma error is what matters
    }
    throw e;
  }
  let depth = 0;
  // Set when a nested savepoint could not be rolled back and the whole transaction was abandoned instead: the outer
  // levels' savepoints are gone, so their remaining statements would otherwise run (and commit) outside any
  // transaction. Reads refuse too, since a read method can still write (RETURNING) and would see a half-undone state.
  let aborted = false;

  const guard = () => {
    if (aborted) throw new Error("the enclosing transaction was rolled back");
  };

  const rollbackTo = (name: string) => {
    try {
      db.exec(`ROLLBACK TO ${name}`);
      db.exec(`RELEASE ${name}`);
      return;
    } catch {
      // Fall through. SQLite may already have rolled the whole transaction back (e.g. SQLITE_FULL); the original
      // error matters more than this one.
    }
    // Never leave the savepoint open, and never RELEASE it (that would commit its writes): abandon the transaction.
    if (!capi.sqlite3_get_autocommit(db)) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // nothing more to do
      }
    }
    if (depth > 0) aborted = true;
  };

  const sql: SqlDb = {
    exec(text) {
      guard();
      db.exec(text);
    },
    run(text, params) {
      guard();
      const bind = toBinding(params);
      db.exec(bind === undefined ? { sql: text } : { sql: text, bind });
      const changes = Number(db.changes());
      const lastId = Number(db.selectValue("SELECT last_insert_rowid()") ?? 0);
      return { changes, lastId };
    },
    all<T = Row>(text: string, params?: SqlParams): T[] {
      guard();
      const bind = toBinding(params);
      const rows = db.exec({ sql: text, bind, rowMode: "object", returnValue: "resultRows" });
      return rows.map(plainRow) as T[];
    },
    get<T = Row>(text: string, params?: SqlParams): T | undefined {
      guard();
      const row = db.selectObject(text, toBinding(params));
      return row === undefined ? undefined : (plainRow(row) as T);
    },
    value<T extends SqlValue = SqlValue>(text: string, params?: SqlParams): T | undefined {
      guard();
      const v = db.selectValue(text, toBinding(params));
      return v === undefined ? undefined : (fromWasm(v) as T);
    },
    tx<T>(fn: () => T): T {
      guard();
      const name = `sp_${depth}`;
      db.exec(`SAVEPOINT ${name}`);
      depth++;
      let result: T;
      try {
        result = fn();
      } catch (e) {
        depth--;
        rollbackTo(name);
        if (depth === 0) aborted = false;
        throw e;
      }
      depth--;
      if (aborted) {
        // An inner level abandoned the transaction while this callback caught its error.
        rollbackTo(name);
        if (depth === 0) aborted = false;
        throw new Error("the enclosing transaction was rolled back");
      }
      if (isThenable(result)) {
        rollbackTo(name);
        if (depth === 0) aborted = false;
        // Its writes are undone; keep a late rejection from surfacing as unhandled.
        Promise.resolve(result).catch(() => {});
        throw new Error("tx callback must be synchronous");
      }
      try {
        db.exec(`RELEASE ${name}`);
      } catch (e) {
        rollbackTo(name);
        if (depth === 0) aborted = false;
        throw e;
      }
      return result;
    },
    close() {
      db.close();
      onClose?.();
    },
  };
  return sql;
}
