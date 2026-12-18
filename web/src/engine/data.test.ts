// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { openTestDatabase } from "../db/testing/testDb";
import { FAKE_TOKENS } from "../transport/fakeTransport";
import { backupFilename, createDataService } from "./data";
import { ALL_TOPICS } from "./env";
import { T0, makeServiceEnv } from "./testing/fakes";

const none = { deregisterAmazon: vi.fn(), cancelSignIns: async () => {} };

describe("data service", () => {
  it("backupFilename uses the UTC date", () => expect(backupFilename(T0)).toBe("dog-ear-deals-backup-2026-12-11.json"));

  it("runs() never exposes resume state", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const r = db.runs.start(T0);
    db.runs.saveProgress(r.id, { resume: "{}" }, T0);
    const d = createDataService(makeServiceEnv(db), none);
    const page = await d.runs({ offset: 0, limit: 10 });
    expect(page.items[0]).not.toHaveProperty("resume");
    expect(await d.run(r.id)).not.toHaveProperty("resume");
    expect(await d.run(9999)).toBeNull();
  });

  it("setMuted invalidates prefs, wishlist and prices", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const env = makeServiceEnv(db);
    await createDataService(env, none).setMuted({ title: "One", authors: "A" }, true);
    expect(db.prefs.isMuted({ title: "One", authors: "A" })).toBe(true);
    expect(env.events.topics()).toEqual(["prefs", "wishlist", "prices"]);
  });

  it("previewBackup rejects non-JSON; restore deregisters Amazon and wipes connections", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon);
    const deregisterAmazon = vi.fn();
    const cancelSignIns = vi.fn(async () => {});
    const d = createDataService(makeServiceEnv(db), { deregisterAmazon, cancelSignIns });
    expect(await d.previewBackup(new File(["nope"], "x.json"))).toEqual({ ok: false, error: "not_backup" });
    const { blob } = await d.exportBackup();
    await d.restoreBackup(new File([await blob.text()], "b.json"));
    expect(cancelSignIns).toHaveBeenCalled();
    expect(deregisterAmazon).toHaveBeenCalledWith(FAKE_TOKENS.amazon);
    expect(db.connections.list()).toEqual([]);
  });

  it("restoreBackup refuses while busy and rejects a non-backup", async () => {
    const db = await openTestDatabase();
    const busy = createDataService(makeServiceEnv(db, { jobs: { busy: () => true, cancel: async () => {} } }), none);
    await expect(busy.restoreBackup(new File(["{}"], "b.json"))).rejects.toThrow(/^busy/);
    const d = createDataService(makeServiceEnv(db), none);
    await expect(d.restoreBackup(new File(["nope"], "b.json"))).rejects.toThrow(/^not_backup/);
  });

  it("restoreBackup refuses a job that started while sign-ins stopped before deregistering Amazon or restoring anything", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon);
    const file = new File([await (await createDataService(makeServiceEnv(db), none).exportBackup()).blob.text()], "b.json");
    let busy = false;
    const deregisterAmazon = vi.fn();
    const restore = vi.spyOn(db.backup, "restore");
    const d = createDataService(makeServiceEnv(db, { jobs: { busy: () => busy, cancel: async () => {} } }), {
      deregisterAmazon,
      cancelSignIns: async () => {
        busy = true; // a check started meanwhile
      },
    });
    await expect(d.restoreBackup(file)).rejects.toMatchObject({ name: "EngineError", message: "busy" });
    expect(deregisterAmazon).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
    expect(await db.connections.getTokens("amazon")).toEqual(FAKE_TOKENS.amazon);
  });

  it("restoreBackup rejects with a code the UI words, never the database's own error", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const valid = async () => new File([await (await createDataService(makeServiceEnv(db), none).exportBackup()).blob.text()], "b.json");

    vi.spyOn(db.backup, "restore").mockRejectedValueOnce(new Error("SQLITE_FULL: fake-secret-x"));
    const env = makeServiceEnv(db);
    await expect(createDataService(env, none).restoreBackup(await valid())).rejects.toMatchObject({ name: "EngineError", message: "restore_failed" });
    // Sign-ins were stopped before the restore failed: every screen reads again.
    expect(env.events.topics()).toEqual([...ALL_TOPICS]);

    // The database's own refusal of the file keeps its code.
    vi.spyOn(db.backup, "restore").mockRejectedValueOnce(new Error("backup_newer_version"));
    await expect(createDataService(makeServiceEnv(db), none).restoreBackup(await valid()))
      .rejects.toMatchObject({ name: "EngineError", message: "newer_version" });

    const failing = createDataService(makeServiceEnv(db), { ...none, cancelSignIns: async () => { throw new Error("vault"); } });
    await expect(failing.restoreBackup(await valid())).rejects.toMatchObject({ name: "EngineError", message: "restore_failed" });
  });

  it("deleteAllData cancels a running job first", async () => {
    const db = await openTestDatabase();
    const cancel = vi.fn(async () => {});
    const d = createDataService(makeServiceEnv(db, { jobs: { busy: () => true, cancel } }), none);
    await d.deleteAllData();
    expect(cancel).toHaveBeenCalled();
  });

  it("deleteAllData also cancels a job that started while it waited, before deleting", async () => {
    const db = await openTestDatabase();
    let busy = false;
    const order: string[] = [];
    const cancel = vi.fn(async () => {
      order.push("cancel");
      busy = false;
    });
    const deleteAll = db.maintenance.deleteAll.bind(db.maintenance);
    vi.spyOn(db.maintenance, "deleteAll").mockImplementation(async () => {
      order.push("deleteAll");
      await deleteAll();
    });
    const cancelSignIns = async () => {
      busy = true; // a check started meanwhile
    };
    const d = createDataService(makeServiceEnv(db, { jobs: { busy: () => busy, cancel } }), { ...none, cancelSignIns });
    await d.deleteAllData();
    expect(order).toEqual(["cancel", "deleteAll"]);
  });

  it("deleteAllData that deleted every row but kept the key rejects key_destroy_failed, after telling every screen", async () => {
    const db = await openTestDatabase();
    vi.spyOn(db.maintenance, "deleteAll").mockRejectedValue(new Error("key_destroy_failed"));
    const env = makeServiceEnv(db);
    const d = createDataService(env, none);
    await expect(d.deleteAllData()).rejects.toMatchObject({ name: "EngineError", message: "key_destroy_failed" });
    expect(env.events.topics()).toEqual([...ALL_TOPICS]);
  });

  it("deleteAllData that failed otherwise rejects delete_failed, never the database's own error, and tells no screen", async () => {
    const db = await openTestDatabase();
    vi.spyOn(db.maintenance, "deleteAll").mockRejectedValue(new Error("SQLITE_BUSY: database is locked"));
    const env = makeServiceEnv(db);
    await expect(createDataService(env, none).deleteAllData()).rejects.toMatchObject({ name: "EngineError", message: "delete_failed" });
    expect(env.events.topics()).toEqual([]);
    const failing = createDataService(makeServiceEnv(db), { ...none, cancelSignIns: async () => { throw new Error("vault"); } });
    await expect(failing.deleteAllData()).rejects.toMatchObject({ name: "EngineError", message: "delete_failed" });
  });

  it("storageInfo reports the driver and estimate", async () => {
    const db = await openTestDatabase();
    const d = createDataService(makeServiceEnv(db), { ...none, estimate: async () => ({ usage: 10, quota: 100 }) });
    expect(await d.storageInfo()).toEqual({ driver: "memory", usageBytes: 10, quotaBytes: 100 });
  });
});
