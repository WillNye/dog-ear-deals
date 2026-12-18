// @vitest-environment node
/**
 * The stage tag `openDatabase` (db/index.ts) puts on a failure: `stage: "after_open"` once the database file opened (a
 * migration or set-up failed over it), none before. Kept outside db/ (the one db change allowed is db/index.ts), it runs
 * the real `openDatabase` and `openWithFallback` with the driver's OPFS open and the migrations stubbed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const stub = vi.hoisted(() => ({ opfs: null as null | (() => Promise<unknown>), migrate: null as null | (() => number) }));

vi.mock("../db/driver", async (importOriginal) => {
  const real = await importOriginal<typeof import("../db/driver")>();
  return { ...real, openOpfsDb: vi.fn(() => (stub.opfs ? stub.opfs() : real.openMemoryDb())) };
});
vi.mock("../db/migrations", async (importOriginal) => {
  const real = await importOriginal<typeof import("../db/migrations")>();
  return { ...real, migrate: vi.fn((...a: Parameters<typeof real.migrate>) => (stub.migrate ? stub.migrate() : real.migrate(...a))) };
});

const { DbOpenError, memoryKeyStore, createTokenVault, openDatabase } = await import("../db");
const { openWithFallback } = await import("./workerDeps");

const vault = () => createTokenVault(memoryKeyStore());
const sqliteError = (message: string, resultCode: number) => Object.assign(new Error(message), { resultCode });

afterEach(() => {
  stub.opfs = null;
  stub.migrate = null;
});

describe("openDatabase stage tag", () => {
  it("tags a failure after the database opened (a migration) with stage after_open", async () => {
    stub.migrate = () => {
      throw sqliteError("disk I/O error", 10);
    };
    const error = await openDatabase({ driver: "opfs", vault: vault() }).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(DbOpenError);
    expect(error).toMatchObject({ code: "failed", stage: "after_open" });
  });

  it("keeps a newer database's own code, tagged after_open", async () => {
    stub.migrate = () => {
      throw new DbOpenError("newer_schema", "newer");
    };
    await expect(openDatabase({ driver: "opfs", vault: vault() })).rejects.toMatchObject({ code: "newer_schema", stage: "after_open" });
  });

  it("leaves a failure while opening untagged", async () => {
    stub.opfs = async () => {
      throw Object.assign(new Error("The operation is insecure."), { name: "SecurityError" });
    };
    const error = await openDatabase({ driver: "opfs", vault: vault() }).then(() => null, (e: unknown) => e);
    expect(error).toMatchObject({ code: "failed" });
    expect((error as { stage?: unknown }).stage).toBeUndefined();
  });
});

describe("openWithFallback over the real openDatabase", () => {
  // Every failure once the saved database opened is reported (the hard start card), whatever its code.
  it.each<[string, () => never]>([
    ["an I/O error during a migration (SQLITE_IOERR)", () => { throw sqliteError("disk I/O error", 10); }],
    ["a plain JavaScript error during a migration", () => { throw new TypeError("Cannot read properties of undefined (reading 'up')"); }],
    ["a storage refusal raised after the database opened", () => { throw Object.assign(new Error("insecure"), { name: "SecurityError" }); }],
  ])("reports %s, never falling back to memory", async (_name, fail) => {
    stub.migrate = fail;
    const error = await openWithFallback({ sleep: async () => {} }).then(() => null, (e: unknown) => e);
    expect(error).toMatchObject({ name: "DbOpenError", stage: "after_open" });
  });

  it("still falls back to memory when the storage couldn't be reached while opening", async () => {
    stub.opfs = async () => {
      throw sqliteError("unable to open database file", 14);
    };
    const db = await openWithFallback({ sleep: async () => {} });
    expect(db.driver).toBe("memory");
  });
});
