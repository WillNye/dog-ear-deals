// @vitest-environment node
import sqlite3InitModule, { type SAHPoolUtil, type Sqlite3Static } from "@sqlite.org/sqlite-wasm";
import { describe, expect, it } from "vitest";
import { DbOpenError, classifyOpenError, openMemoryDb, openOpfsDb, openSahPoolDb, type SahPoolHost } from "./driver";

type InstallOptions = Parameters<Sqlite3Static["installOpfsSAHPoolVfs"]>[0] & { forceReinitIfPreviouslyFailed?: boolean };

/**
 * A stand-in for sqlite-wasm 3.55's installOpfsSAHPoolVfs, mirroring what the library does with its options: on an
 * init failure it deletes the pool directory unless `preserveOnInitFailure`, and it caches the failure unless
 * `forceReinitIfPreviouslyFailed`. Databases are in-memory OO1 databases from a real module instance.
 */
async function fakeSahPool() {
  const real = await (sqlite3InitModule as unknown as (o: object) => Promise<Sqlite3Static>)({
    print: () => {}, printErr: () => {},
  });
  const state = {
    directoryExists: true, heldByOtherTab: false, paused: false, calls: [] as InstallOptions[],
    pauses: 0, unpauses: 0, cachedFailure: null as unknown,
  };
  const locked = () => Object.assign(new Error("Access Handles cannot be created"), { name: "NoModificationAllowedError" });
  const util = {
    isPaused: () => state.paused,
    pauseVfs: () => {
      state.pauses++;
      state.paused = true;
      return util;
    },
    unpauseVfs: async () => {
      state.unpauses++;
      if (state.heldByOtherTab) throw locked();
      state.paused = false;
      return util;
    },
    OpfsSAHPoolDb: function OpfsSAHPoolDb() {
      if (state.paused) throw new Error("VFS is paused");
      return new real.oo1.DB(":memory:", "c");
    },
  };
  let ok = false;
  const host = {
    capi: real.capi,
    installOpfsSAHPoolVfs: async (opts: InstallOptions) => {
      state.calls.push(opts);
      if (ok) return util;
      if (state.cachedFailure) {
        if (!opts.forceReinitIfPreviouslyFailed) throw state.cachedFailure;
        state.cachedFailure = null;
      }
      if (state.heldByOtherTab) {
        if (!opts.preserveOnInitFailure) state.directoryExists = false; // removeVfs()
        state.cachedFailure = locked();
        throw state.cachedFailure;
      }
      ok = true;
      return util;
    },
  } as unknown as SahPoolHost & { installOpfsSAHPoolVfs: (o: InstallOptions) => Promise<SAHPoolUtil> };
  return { host, state };
}

async function tableT() {
  const db = await openMemoryDb();
  db.exec("CREATE TABLE t(a INTEGER PRIMARY KEY, b TEXT)");
  return db;
}

describe("driver", () => {
  it("runs statements and returns plain rows", async () => {
    const db = await openMemoryDb();
    db.exec("CREATE TABLE t(a INTEGER PRIMARY KEY, b TEXT)");
    expect(db.run("INSERT INTO t(b) VALUES (?)", ["x"])).toEqual({ changes: 1, lastId: 1 });
    expect(db.all("SELECT * FROM t")).toStrictEqual([{ a: 1, b: "x" }]);
    expect(db.get("SELECT b FROM t WHERE a = ?", [2])).toBeUndefined();
    expect(db.value("SELECT count(*) FROM t")).toBe(1);
    db.close();
  });

  it("binds booleans as 1 and 0", async () => {
    const db = await openMemoryDb();
    db.exec("CREATE TABLE f(v)");
    db.run("INSERT INTO f(v) VALUES (?)", [true]);
    expect(db.value("SELECT v FROM f")).toBe(1);
    expect(db.value("SELECT typeof(v) FROM f")).toBe("integer");
    db.run("DELETE FROM f");
    db.run("INSERT INTO f(v) VALUES ($v)", { $v: false });
    expect(db.value("SELECT v FROM f")).toBe(0);
    db.close();
  });

  it("binds named parameters", async () => {
    const db = await tableT();
    db.run("INSERT INTO t(b) VALUES ($b)", { $b: "y" });
    expect(db.get("SELECT b FROM t WHERE b = $b", { $b: "y" })).toStrictEqual({ b: "y" });
    db.close();
  });

  it("tx commits on return and rolls back on throw", async () => {
    const db = await tableT();
    expect(db.tx(() => db.run("INSERT INTO t(b) VALUES ('kept')").lastId)).toBe(1);
    expect(() =>
      db.tx(() => {
        db.run("INSERT INTO t(b) VALUES ('lost')");
        throw new Error("nope");
      }),
    ).toThrow("nope");
    expect(db.all("SELECT b FROM t")).toStrictEqual([{ b: "kept" }]);
    db.close();
  });

  it("a nested tx that throws rolls back only its own writes when the outer tx catches", async () => {
    const db = await tableT();
    db.tx(() => {
      db.run("INSERT INTO t(b) VALUES ('outer')");
      try {
        db.tx(() => {
          db.run("INSERT INTO t(b) VALUES ('inner')");
          throw new Error("inner fails");
        });
      } catch {
        // swallowed on purpose: the outer tx carries on
      }
      db.run("INSERT INTO t(b) VALUES ('after')");
    });
    expect(db.all("SELECT b FROM t ORDER BY a")).toStrictEqual([{ b: "outer" }, { b: "after" }]);
    db.close();
  });

  it("tx rejects an async callback and keeps none of its writes", async () => {
    const db = await tableT();
    expect(() =>
      db.tx(async () => {
        db.run("INSERT INTO t(b) VALUES ('async')");
      }),
    ).toThrow(/synchronous/);
    expect(db.value("SELECT count(*) FROM t")).toBe(0);
    // The driver is still usable afterwards.
    db.tx(() => db.run("INSERT INTO t(b) VALUES ('sync')"));
    expect(db.value("SELECT count(*) FROM t")).toBe(1);
    db.close();
  });

  it("openOpfsDb rejects with DbOpenError 'unsupported' where the SAH-pool VFS is missing", async () => {
    await expect(openOpfsDb()).rejects.toMatchObject({ name: "DbOpenError", code: "unsupported" });
  });

  it("a locked pool init never deletes the pool directory, and a later open can retry", async () => {
    const { host, state } = await fakeSahPool();
    state.heldByOtherTab = true;
    await expect(openSahPoolDb(host)).rejects.toMatchObject({ name: "DbOpenError", code: "locked" });
    expect(state.calls[0]).toMatchObject({
      name: "opfs-sahpool", directory: ".dogear-sahpool", preserveOnInitFailure: true, forceReinitIfPreviouslyFailed: true,
    });
    expect(state.directoryExists).toBe(true);
    state.heldByOtherTab = false; // the other tab closes
    const db = await openSahPoolDb(host);
    expect(db.value("SELECT 1")).toBe(1);
    expect(state.directoryExists).toBe(true);
    db.close();
  });

  it("close pauses the pool so other tabs can open it, and the next open unpauses it", async () => {
    const { host, state } = await fakeSahPool();
    const first = await openSahPoolDb(host);
    first.close();
    expect(state).toMatchObject({ pauses: 1, paused: true, unpauses: 0 });
    const second = await openSahPoolDb(host);
    expect(state).toMatchObject({ unpauses: 1, paused: false });
    expect(second.value("SELECT 2")).toBe(2);
    second.close();
    expect(state.pauses).toBe(2);
  });

  it("a failed unpause leaves the pool paused and reports locked", async () => {
    const { host, state } = await fakeSahPool();
    (await openSahPoolDb(host)).close();
    state.heldByOtherTab = true;
    await expect(openSahPoolDb(host)).rejects.toMatchObject({ code: "locked" });
    expect(state.paused).toBe(true);
    expect(state.directoryExists).toBe(true);
  });

  it("a savepoint that cannot be rolled back is never left open, and outer levels refuse further writes", async () => {
    const db = await tableT();
    // The callback ends the transaction itself, so ROLLBACK TO has no savepoint to go back to.
    expect(() =>
      db.tx(() => {
        db.run("INSERT INTO t(b) VALUES ('x')");
        db.exec("ROLLBACK");
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(db.value("SELECT count(*) FROM t")).toBe(0);
    db.tx(() => db.run("INSERT INTO t(b) VALUES ('fine')"));
    expect(db.value("SELECT count(*) FROM t")).toBe(1);

    expect(() =>
      db.tx(() => {
        db.run("INSERT INTO t(b) VALUES ('outer')");
        try {
          db.tx(() => {
            db.exec("ROLLBACK");
            throw new Error("inner");
          });
        } catch {
          // the outer level carries on, but its transaction is gone
        }
        db.run("INSERT INTO t(b) VALUES ('after')");
      }),
    ).toThrow(/rolled back/);
    expect(db.all("SELECT b FROM t")).toStrictEqual([{ b: "fine" }]);
    // The connection is usable again and not stuck inside a transaction.
    db.tx(() => db.run("INSERT INTO t(b) VALUES ('again')"));
    expect(db.value("SELECT count(*) FROM t")).toBe(2);
    db.close();
  });

  it("after an inner savepoint abandons the transaction, reads at outer levels refuse too", async () => {
    const db = await tableT();
    for (const read of [
      () => db.all("SELECT b FROM t"),
      () => db.get("SELECT b FROM t"),
      () => db.value("SELECT count(*) FROM t"),
      // A write through a read method (RETURNING) must not run outside the abandoned transaction.
      () => db.all("INSERT INTO t(b) VALUES ('sneaky') RETURNING a"),
    ]) {
      expect(() =>
        db.tx(() => {
          try {
            db.tx(() => {
              db.exec("ROLLBACK");
              throw new Error("inner");
            });
          } catch {
            // the outer level carries on, but its transaction is gone
          }
          read();
        }),
      ).toThrow(/rolled back/);
    }
    expect(db.value("SELECT count(*) FROM t")).toBe(0);
    db.close();
  });

  it("turns secure_delete on for every open, in memory and on the SAH pool", async () => {
    const memory = await openMemoryDb();
    expect(memory.value("PRAGMA secure_delete")).toBe(1);
    memory.close();
    const { host } = await fakeSahPool();
    const opfs = await openSahPoolDb(host);
    expect(opfs.value("PRAGMA secure_delete")).toBe(1);
    opfs.close();
  });

  it("classifyOpenError maps access-handle and lock failures to 'locked', others to 'failed'", () => {
    expect(classifyOpenError(Object.assign(new Error("x"), { name: "NoModificationAllowedError" })).code).toBe("locked");
    expect(classifyOpenError(new Error("Access Handles cannot be created")).code).toBe("locked");
    expect(classifyOpenError(new Error("boom")).code).toBe("failed");
    const e = new DbOpenError("newer_schema", "m");
    expect(classifyOpenError(e)).toBe(e);
  });
});
