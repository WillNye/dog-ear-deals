// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { ProviderCode } from "../../core";
import type { BackupFileV1, Database } from "../../db";
import { openTestDatabase } from "../../db/testing/testDb";
import { FAKE_TOKENS } from "../../transport/fakeTransport";
import { createDataService } from "../data";
import type { OpName } from "../ops/catalog";
import type { OpCall, OpHandlers, OpOutcome } from "../ops/types";
import { fixedClock, makeServiceEnv } from "../testing/fakes";
import { amazonBegin, amazonComplete } from "./amazon";
import { signInChirp } from "./chirp";
import { failure, SIGN_IN_MESSAGE } from "./common";
import { createSignInService } from "./index";
import { signInLibro } from "./librofm";

const ok: OpOutcome = { ok: true, state: null, retryAfterMs: null, cursor: null, items: 0, warnings: [] };
const activation = { activationUrl: "https://www.kobo.com/activate", code: "DOGEAR", pollUrl: "https://auth.kobobooks.com/p", deviceId: "d1", serialNumber: "s1" };
const mapUrl = "Page not found https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=CODE1&x=1";

/**
 * A runOp whose sign-in op (`gated`) waits, once called, until `release()`: then it sends that provider's tokens
 * (and Kobo's `complete` status) and succeeds. `entered` resolves when the gated op starts. Every other op succeeds
 * at once (Kobo's start sends its activation). An aborted call ends `aborted`, like production's runOp.
 */
function gatedRunOp(gated: OpName, provider: ProviderCode) {
  const calls: OpCall[] = [];
  let release!: () => void;
  const released = new Promise<void>((r) => { release = r; });
  let entered!: () => void;
  const started = new Promise<void>((r) => { entered = r; });
  const run = async (call: OpCall, h: OpHandlers = {}): Promise<OpOutcome> => {
    calls.push(call);
    if (call.op === gated) {
      entered();
      await released;
      if (call.signal?.aborted) return { ok: false, code: "aborted", retryable: false, cursor: null, items: 0, warnings: [] };
    }
    if (call.op === "kobo.activateStart") {
      await h.item?.(activation);
      return ok;
    }
    if (call.op !== gated) return ok;
    await h.tokens?.(provider, { ...FAKE_TOKENS[provider] });
    if (provider === "kobo") await h.item?.({ status: "complete" });
    return ok;
  };
  return { run: Object.assign(run, { calls }), release, started };
}

async function setup(gated: OpName, provider: ProviderCode) {
  const clock = fixedClock();
  const db = await openTestDatabase({ now: clock.now });
  const gate = gatedRunOp(gated, provider);
  const env = makeServiceEnv(db, { runOp: gate.run, now: clock.now, sleep: async (ms) => clock.advance(ms) });
  const signIns = createSignInService(env);
  const data = createDataService(env, { deregisterAmazon: signIns.deregisterAmazon, cancelSignIns: signIns.cancelAll });
  const backup = new File([await (await data.exportBackup()).blob.text()], "b.json");
  return {
    db, env, gate, signIns, data, backup,
    replace: { "Delete all": () => data.deleteAllData(), restore: () => data.restoreBackup(backup) },
  };
}

const noConnection = (db: Database) => expect(db.connections.list()).toEqual([]);

describe("a sign-in in flight when the data is replaced stores nothing", () => {
  for (const what of ["Delete all", "restore"] as const) {
    it(`chirp, across ${what}`, async () => {
      const { db, env, gate, replace } = await setup("chirp.signIn", "chirp");
      const result = signInChirp(env, { email: "me@example.com", password: "fake-secret-password" });
      await gate.started;
      await replace[what]();
      gate.release();
      expect(await result).toEqual(failure("cancelled"));
      noConnection(db);
      expect(await db.connections.getTokens("chirp")).toBeNull();
      expect(env.events.events).toContainEqual({ type: "signin", provider: "chirp", state: "cancelled", message: SIGN_IN_MESSAGE.cancelled });
      expect(env.events.events).not.toContainEqual(expect.objectContaining({ type: "signin", state: "connected" }));
    });

    it(`libro.fm, across ${what}`, async () => {
      const { db, env, gate, replace } = await setup("librofm.signIn", "librofm");
      const result = signInLibro(env, { username: "reader", password: "fake-secret-password" });
      await gate.started;
      await replace[what]();
      gate.release();
      expect(await result).toEqual(failure("cancelled"));
      noConnection(db);
      expect(await db.connections.getTokens("librofm")).toBeNull();
    });

    it(`amazon, across ${what}: the just-registered device is deregistered`, async () => {
      const { db, env, gate, replace } = await setup("amazon.register", "amazon");
      await amazonBegin(env);
      const result = amazonComplete(env, mapUrl);
      await gate.started;
      await replace[what]();
      gate.release();
      expect(await result).toEqual(failure("cancelled"));
      noConnection(db);
      expect(await db.connections.getTokens("amazon")).toBeNull();
      const deregister = gate.run.calls.filter((c) => c.op === "amazon.deregister");
      expect(deregister).toHaveLength(1);
      expect(deregister[0].tokens).toEqual({ amazon: FAKE_TOKENS.amazon });
    });

    it(`kobo, across ${what}: a poll in flight when the data is replaced stores nothing`, async () => {
      const { db, env, gate, signIns, backup } = await setup("kobo.activatePoll", "kobo");
      expect(await signIns.koboBegin()).toMatchObject({ ok: true });
      await gate.started;
      // The data is replaced under the poll without the sign-in service hearing of it, the window between the
      // sign-in stop and the commit; the poll is still running.
      if (what === "Delete all") await db.maintenance.deleteAll();
      else await db.backup.restore(JSON.parse(await backup.text()) as BackupFileV1);
      gate.release();
      await vi.waitFor(() => expect(env.events.events).toContainEqual({ type: "signin", provider: "kobo", state: "cancelled", message: SIGN_IN_MESSAGE.cancelled }));
      noConnection(db);
      expect(await db.connections.getTokens("kobo")).toBeNull();
      expect(env.events.events).not.toContainEqual(expect.objectContaining({ type: "signin", state: "connected" }));
    });
  }

  it("a Kobo code fetched while the data was replaced never becomes a pending activation", async () => {
    const { db, env, gate, signIns } = await setup("kobo.activateStart", "kobo");
    const result = signIns.koboBegin();
    await gate.started;
    await db.maintenance.deleteAll();
    gate.release();
    expect(await result).toEqual(failure("cancelled"));
    expect(await db.connections.getPending("kobo", env.now())).toBeNull();
    noConnection(db);
    expect(gate.run.calls.filter((c) => c.op === "kobo.activatePoll")).toHaveLength(0);
  });

  /** The data is replaced while the save is under way (its write queued, the bundle being encrypted). */
  const replaceDuringSave = (db: Database) => {
    const real = db.connections.saveTokens.bind(db.connections);
    vi.spyOn(db.connections, "saveTokens").mockImplementation(async (...args) => {
      const saving = real(...args);
      await db.maintenance.deleteAll();
      await saving;
    });
  };

  it("a password sign-in whose save the data replacement dropped reports cancelled, not connected", async () => {
    const { db, env, gate } = await setup("chirp.signIn", "chirp");
    replaceDuringSave(db);
    const result = signInChirp(env, { email: "me@example.com", password: "fake-secret-password" });
    gate.release();
    expect(await result).toEqual(failure("cancelled"));
    noConnection(db);
    expect(env.events.events).not.toContainEqual(expect.objectContaining({ type: "signin", state: "connected" }));
  });

  it("an Amazon sign-in whose save the data replacement dropped deregisters the new device and reports cancelled", async () => {
    const { db, env, gate } = await setup("amazon.register", "amazon");
    await amazonBegin(env);
    replaceDuringSave(db);
    const result = amazonComplete(env, mapUrl);
    gate.release();
    expect(await result).toEqual(failure("cancelled"));
    noConnection(db);
    const deregister = gate.run.calls.filter((c) => c.op === "amazon.deregister");
    expect(deregister.map((c) => c.tokens)).toEqual([{ amazon: FAKE_TOKENS.amazon }]);
    expect(env.events.events).not.toContainEqual(expect.objectContaining({ type: "signin", state: "connected" }));
  });

  it("a Kobo pairing whose save the data replacement dropped reports cancelled, not connected", async () => {
    const { db, env, gate, signIns } = await setup("kobo.activatePoll", "kobo");
    replaceDuringSave(db);
    await signIns.koboBegin();
    gate.release();
    await vi.waitFor(() => expect(env.events.events).toContainEqual({ type: "signin", provider: "kobo", state: "cancelled", message: SIGN_IN_MESSAGE.cancelled }));
    noConnection(db);
    expect(env.events.events).not.toContainEqual(expect.objectContaining({ type: "signin", state: "connected" }));
  });

  it("a sign-in that started after the data was replaced still connects", async () => {
    const { db, env, gate, data } = await setup("chirp.signIn", "chirp");
    await data.deleteAllData();
    const result = signInChirp(env, { email: "me@example.com", password: "fake-secret-password" });
    gate.release();
    expect(await result).toMatchObject({ ok: true, connection: { provider: "chirp", state: "connected" } });
    expect(await db.connections.getTokens("chirp")).toEqual(FAKE_TOKENS.chirp);
  });
});
