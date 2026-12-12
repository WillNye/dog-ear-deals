// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createTokenVault, memoryKeyStore, openDatabase } from "./index";
import { SCHEMA_VERSION } from "./migrations";
import { T0, openTestDatabase } from "./testing/testDb";

describe("database", () => {
  it("opens an in-memory database at the current schema version", async () => {
    const db = await openDatabase({ driver: "memory", vault: createTokenVault(memoryKeyStore()) });
    expect(db.driver).toBe("memory");
    expect(db.schemaVersion).toBe(SCHEMA_VERSION);
    db.close();
  });

  it("exposes tx on the facade, nesting allowed", async () => {
    const db = await openTestDatabase();
    const id = db.tx(() =>
      db.tx(() => db.sql.run("INSERT INTO run(started_at, updated_at, status) VALUES (1, 1, 'succeeded')").lastId),
    );
    expect(db.sql.value("SELECT count(*) FROM run WHERE id = ?", [id])).toBe(1);
    expect(() =>
      db.tx(() => {
        db.sql.run("INSERT INTO run(started_at, updated_at, status) VALUES (2, 2, 'failed')");
        throw new Error("rolled back");
      }),
    ).toThrow("rolled back");
    expect(db.sql.value("SELECT count(*) FROM run")).toBe(1);
    db.close();
  });

  it("openTestDatabase attaches sql and uses T0 as the clock", async () => {
    expect(T0).toBe(Date.UTC(2026, 11, 1, 12));
    const db = await openTestDatabase();
    expect(db.driver).toBe("memory");
    expect(db.sql.value("PRAGMA user_version")).toBe(SCHEMA_VERSION);
    db.close();
  });

  it("rejects an OPFS open where the SAH-pool VFS is missing with a DbOpenError", async () => {
    await expect(openDatabase({ driver: "opfs", vault: createTokenVault(memoryKeyStore()) })).rejects.toMatchObject({
      name: "DbOpenError",
      code: "unsupported",
    });
  });
});
