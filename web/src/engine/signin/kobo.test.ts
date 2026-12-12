// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { KOBO_POLL_TIMEOUT_MS } from "../../core";
import type { Database } from "../../db";
import { openTestDatabase } from "../../db/testing/testDb";
import { FAKE_TOKENS } from "../../transport/fakeTransport";
import type { SignInError } from "../api";
import { fixedClock, makeServiceEnv, scriptedRunOp, T0, type ScriptedOp } from "../testing/fakes";
import { failure, SIGN_IN_MESSAGE } from "./common";
import { createSignInService } from "./index";
import { createKoboFlow } from "./kobo";

const activation = { activationUrl: "https://www.kobo.com/activate", code: "DOGEAR", pollUrl: "https://auth.kobobooks.com/p", deviceId: "d1", serialNumber: "s1" };
// The tokens are spread because token interfaces are not assignable to Record<string, unknown>.
const koboTokens: Record<string, unknown> = { ...FAKE_TOKENS.kobo };
const hangUntilAbort = (_ms: number, signal?: AbortSignal) => new Promise<void>((r) => signal?.addEventListener("abort", () => r()));

describe("kobo activation", () => {
  it("begin shows the code, polls until complete and stores tokens", async () => {
    const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now });
    const run = scriptedRunOp({ "kobo.activateStart": { items: [activation] },
      "kobo.activatePoll": [{ items: [{ status: "pending" }] }, { tokens: [["kobo", koboTokens]], items: [{ status: "complete" }] }] });
    const env = makeServiceEnv(db, { runOp: run, now: clock.now, sleep: async (ms) => clock.advance(ms) });
    const flow = createKoboFlow(env);
    expect(await flow.begin()).toEqual({ ok: true, code: "DOGEAR", activationUrl: activation.activationUrl, expiresAt: T0 + KOBO_POLL_TIMEOUT_MS });
    await vi.waitFor(() => expect(env.events.events).toContainEqual({ type: "signin", provider: "kobo", state: "connected", message: null }));
    expect(run.calls.filter((c) => c.op === "kobo.activatePoll")[0].args).toEqual({ pollUrl: activation.pollUrl, deviceId: "d1", serialNumber: "s1" });
    expect(await db.connections.getTokens("kobo")).toEqual(FAKE_TOKENS.kobo); expect(await db.connections.getPending("kobo", clock.now())).toBeNull();
  });

  it("times out after 10 minutes with an expired event", async () => {
    const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now });
    const env = makeServiceEnv(db, { runOp: scriptedRunOp({ "kobo.activateStart": { items: [activation] }, "kobo.activatePoll": { items: [{ status: "pending" }] } }),
      now: clock.now, sleep: async (ms) => clock.advance(ms) });
    await createKoboFlow(env).begin();
    await vi.waitFor(() => expect(env.events.events).toContainEqual({ type: "signin", provider: "kobo", state: "expired", message: SIGN_IN_MESSAGE.timeout }));
  });

  it("cancel stops polling and clears the pending activation", async () => {
    const db = await openTestDatabase({ now: () => T0 }); const run = scriptedRunOp({ "kobo.activateStart": { items: [activation] }, "kobo.activatePoll": { items: [{ status: "pending" }] } });
    const env = makeServiceEnv(db, { runOp: run, sleep: hangUntilAbort });
    const flow = createKoboFlow(env); await flow.begin(); await flow.cancel();
    expect(await db.connections.getPending("kobo", T0)).toBeNull();
    expect(env.events.events).toContainEqual({ type: "signin", provider: "kobo", state: "cancelled", message: SIGN_IN_MESSAGE.cancelled });
    expect(run.calls.filter((c) => c.op === "kobo.activatePoll")).toHaveLength(0);
  });

  it("reuses the stored device id and serial", async () => {
    const db = await openTestDatabase({ now: () => T0 }); await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo); db.connections.setState("kobo", "expired");
    const run = scriptedRunOp({ "kobo.activateStart": { items: [activation] } });
    await createKoboFlow(makeServiceEnv(db, { runOp: run, sleep: () => new Promise(() => {}) })).begin();
    expect(run.calls[0].args).toEqual({ deviceId: FAKE_TOKENS.kobo.deviceId, serialNumber: FAKE_TOKENS.kobo.serialNumber });
  });

  // Extras beyond the brief.

  it("a first pairing sends no device id, labels the connection with the Kobo email and emits waiting", async () => {
    const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now });
    const run = scriptedRunOp({ "kobo.activateStart": { items: [activation] },
      "kobo.activatePoll": { tokens: [["kobo", koboTokens]], items: [{ status: "complete" }] } });
    const env = makeServiceEnv(db, { runOp: run, now: clock.now, sleep: async (ms) => clock.advance(ms) });
    await createKoboFlow(env).begin();
    expect(run.calls[0]).toMatchObject({ op: "kobo.activateStart", retailer: null, args: {} });
    expect(env.events.events).toContainEqual({ type: "signin", provider: "kobo", state: "waiting", message: null });
    await vi.waitFor(() => expect(db.connections.get("kobo")).toMatchObject({ state: "connected", label: FAKE_TOKENS.kobo.userEmail }));
  });

  it("begin with a live activation returns it without starting another, and concurrent begins share one start", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const run = scriptedRunOp({ "kobo.activateStart": { items: [activation] } });
    const flow = createKoboFlow(makeServiceEnv(db, { runOp: run, sleep: hangUntilAbort }));
    const [a, b] = await Promise.all([flow.begin(), flow.begin()]);
    expect(b).toEqual(a);
    expect(await flow.begin()).toEqual(a);
    expect(run.calls.filter((c) => c.op === "kobo.activateStart")).toHaveLength(1);
    await flow.cancel();
  });

  it("an activateStart failure maps by the kobo flow; a malformed activation is unavailable", async () => {
    for (const [script, error] of [
      [{ outcome: { ok: false, code: "bad_request", retryable: false } }, "unavailable"],
      [{ outcome: { ok: false, code: "disabled", retryable: false } }, "disabled"],
      [{ outcome: { ok: false, code: "auth_expired", retryable: false } }, "bad_credentials"],
      [{ items: [{ ...activation, pollUrl: "http://auth.kobobooks.com/p" }] }, "unavailable"],
      [{}, "unavailable"],
    ] as [ScriptedOp, SignInError][]) {
      const db = await openTestDatabase({ now: () => T0 });
      const env = makeServiceEnv(db, { runOp: scriptedRunOp({ "kobo.activateStart": script }) });
      expect(await createKoboFlow(env).begin()).toEqual(failure(error));
      expect(await db.connections.getPending("kobo", T0)).toBeNull();
      expect(env.events.events).toContainEqual({ type: "signin", provider: "kobo", state: "failed", message: SIGN_IN_MESSAGE[error] });
    }
  });

  it("a retryable poll failure keeps polling; a non-retryable one ends with failed", async () => {
    const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now });
    const run = scriptedRunOp({ "kobo.activateStart": { items: [activation] }, "kobo.activatePoll": [
      { outcome: { ok: false, code: "throttled", retryable: true } },
      { items: [{ status: "pending" }] },
      { outcome: { ok: false, code: "bad_request", retryable: false } },
    ] });
    const env = makeServiceEnv(db, { runOp: run, now: clock.now, sleep: async (ms) => clock.advance(ms) });
    await createKoboFlow(env).begin();
    await vi.waitFor(() => expect(env.events.events).toContainEqual({ type: "signin", provider: "kobo", state: "failed", message: SIGN_IN_MESSAGE.unavailable }));
    expect(run.calls.filter((c) => c.op === "kobo.activatePoll")).toHaveLength(3);
    expect(await db.connections.getPending("kobo", clock.now())).toBeNull();
  });

  it("complete without tokens is a failure, not a connection", async () => {
    const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now });
    const run = scriptedRunOp({ "kobo.activateStart": { items: [activation] }, "kobo.activatePoll": { items: [{ status: "complete" }] } });
    const env = makeServiceEnv(db, { runOp: run, now: clock.now, sleep: async (ms) => clock.advance(ms) });
    await createKoboFlow(env).begin();
    await vi.waitFor(() => expect(env.events.events).toContainEqual({ type: "signin", provider: "kobo", state: "failed", message: SIGN_IN_MESSAGE.unavailable }));
    expect(db.connections.get("kobo")).toBeNull();
  });

  it("a local failure saving Kobo tokens ends the pairing with one failed event", async () => {
    const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now });
    const connections: Database["connections"] = Object.assign(Object.create(db.connections) as Database["connections"], {
      saveTokens: async () => { throw new Error("vault unavailable"); },
    });
    const broken: Database = Object.assign(Object.create(db) as Database, { connections });
    const run = scriptedRunOp({ "kobo.activateStart": { items: [activation] },
      "kobo.activatePoll": { tokens: [["kobo", koboTokens]], items: [{ status: "complete" }] } });
    const env = makeServiceEnv(db, { db: () => broken, runOp: run, now: clock.now, sleep: async (ms) => clock.advance(ms) });
    await createKoboFlow(env).begin();
    await vi.waitFor(async () => expect(await db.connections.getPending("kobo", clock.now())).toBeNull());
    await new Promise((r) => setTimeout(r, 0));
    expect(env.events.events.filter((e) => e.type === "signin" && e.state !== "waiting"))
      .toEqual([{ type: "signin", provider: "kobo", state: "failed", message: SIGN_IN_MESSAGE.unavailable }]);
  });

  it("resume restarts polling for a live pending activation", async () => {
    const clock = fixedClock(); const db = await openTestDatabase({ now: clock.now });
    await db.connections.setPending("kobo", { provider: "kobo", ...activation, createdAt: T0, expiresAt: T0 + KOBO_POLL_TIMEOUT_MS });
    const run = scriptedRunOp({ "kobo.activatePoll": { tokens: [["kobo", koboTokens]], items: [{ status: "complete" }] } });
    const env = makeServiceEnv(db, { runOp: run, now: clock.now, sleep: async (ms) => clock.advance(ms) });
    await createKoboFlow(env).resume();
    await vi.waitFor(() => expect(env.events.events).toContainEqual({ type: "signin", provider: "kobo", state: "connected", message: null }));
    expect(run.calls.filter((c) => c.op === "kobo.activateStart")).toHaveLength(0);
  });

  it("resume without a pending activation does nothing", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const run = scriptedRunOp({});
    await createKoboFlow(makeServiceEnv(db, { runOp: run })).resume();
    expect(run.calls).toHaveLength(0);
  });

  it("a cancel while activateStart is in flight stores no activation and starts no polling", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const script = scriptedRunOp({ "kobo.activateStart": { items: [activation] } });
    const runOp: typeof script = Object.assign(async (...a: Parameters<typeof script>) => { await gate; return script(...a); }, { calls: script.calls });
    const env = makeServiceEnv(db, { runOp, sleep: hangUntilAbort });
    const flow = createKoboFlow(env);
    const begun = flow.begin();
    begun.catch(() => {});   // observed below; keeps a failing cancel from leaving it unhandled
    await flow.cancel();
    release();
    expect(await begun).toEqual(failure("cancelled"));
    expect(await db.connections.getPending("kobo", T0)).toBeNull();
    expect(script.calls.filter((c) => c.op === "kobo.activatePoll")).toHaveLength(0);
  });

  it("tokens arriving after a cancel are not stored", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const controller = { cancel: async () => {} };
    const run = scriptedRunOp({ "kobo.activateStart": { items: [activation] },
      "kobo.activatePoll": () => { void controller.cancel(); return { tokens: [["kobo", koboTokens]], items: [{ status: "complete" }] }; } });
    const env = makeServiceEnv(db, { runOp: run });
    const flow = createKoboFlow(env);
    controller.cancel = () => flow.cancel();
    await flow.begin();
    await vi.waitFor(() => expect(env.events.events).toContainEqual({ type: "signin", provider: "kobo", state: "cancelled", message: SIGN_IN_MESSAGE.cancelled }));
    expect(await db.connections.getTokens("kobo")).toBeNull();
    expect(env.events.events.filter((e) => e.type === "signin" && e.state === "connected")).toHaveLength(0);
  });
});

describe("kobo activation races", () => {
  it("a begin while a cancel is clearing the pairing starts a fresh one instead of reviving the old one", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const run = scriptedRunOp({ "kobo.activateStart": { items: [activation] }, "kobo.activatePoll": { items: [{ status: "pending" }] } });
    const env = makeServiceEnv(db, { runOp: run, sleep: hangUntilAbort });
    const flow = createKoboFlow(env);
    await flow.begin();
    const cancelled = flow.cancel();
    const again = flow.begin();
    await cancelled;
    expect(await again).toMatchObject({ ok: true, code: "DOGEAR" });
    expect(run.calls.filter((c) => c.op === "kobo.activateStart")).toHaveLength(2);
    // The new pairing's code is stored, so a reload resumes it and the screen keeps showing it.
    expect(await db.connections.getPending("kobo", T0)).not.toBeNull();
    await flow.stop();
  });

  it("a save already under way when the user cancels ends connected, not cancelled", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    let releaseSave!: () => void;
    const saving = new Promise<void>((r) => { releaseSave = r; });
    let saveStarted!: () => void;
    const started = new Promise<void>((r) => { saveStarted = r; });
    const connections: Database["connections"] = Object.assign(Object.create(db.connections) as Database["connections"], {
      saveTokens: async (...a: Parameters<Database["connections"]["saveTokens"]>) => {
        saveStarted();
        await saving;
        return db.connections.saveTokens(...a);
      },
    });
    const slow: Database = Object.assign(Object.create(db) as Database, { connections });
    const run = scriptedRunOp({ "kobo.activateStart": { items: [activation] },
      "kobo.activatePoll": { tokens: [["kobo", koboTokens]], items: [{ status: "complete" }] } });
    const env = makeServiceEnv(db, { db: () => slow, runOp: run, sleep: async () => {} });
    const flow = createKoboFlow(env);
    await flow.begin();
    await started;
    const cancelled = flow.cancel();
    releaseSave();
    await cancelled;
    expect(await db.connections.getTokens("kobo")).toEqual(FAKE_TOKENS.kobo);
    const signins = env.events.events.filter((e) => e.type === "signin" && e.state !== "waiting");
    expect(signins).toEqual([{ type: "signin", provider: "kobo", state: "connected", message: null }]);
  });
});

describe("sign-in service", () => {
  it("cancelSignIn('amazon') clears the pending sign-in and emits cancelled", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const env = makeServiceEnv(db);
    const s = createSignInService(env);
    await s.amazonBegin();
    await s.cancelSignIn("amazon");
    expect(await db.connections.getPending("amazon", T0)).toBeNull();
    expect(env.events.events).toContainEqual({ type: "signin", provider: "amazon", state: "cancelled", message: SIGN_IN_MESSAGE.cancelled });
  });

  it("cancelSignIn('kobo') stops the Kobo flow", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const run = scriptedRunOp({ "kobo.activateStart": { items: [activation] } });
    const env = makeServiceEnv(db, { runOp: run, sleep: hangUntilAbort });
    const s = createSignInService(env);
    await s.koboBegin();
    await s.cancelSignIn("kobo");
    expect(await db.connections.getPending("kobo", T0)).toBeNull();
    expect(env.events.events).toContainEqual({ type: "signin", provider: "kobo", state: "cancelled", message: SIGN_IN_MESSAGE.cancelled });
  });

  it("disconnect deregisters Amazon, stops Kobo pairing first, and removes the others locally", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon);
    await db.connections.saveTokens("chirp", FAKE_TOKENS.chirp);
    const run = scriptedRunOp({ "kobo.activateStart": { items: [activation] } });
    const env = makeServiceEnv(db, { runOp: run, sleep: hangUntilAbort });
    const s = createSignInService(env);
    await s.koboBegin();
    await s.disconnect("kobo");
    expect(await db.connections.getPending("kobo", T0)).toBeNull();
    await s.disconnect("chirp");
    expect(db.connections.get("chirp")).toBeNull();
    await s.disconnect("amazon");
    expect(db.connections.get("amazon")).toBeNull();
    expect(run.calls.map((c) => c.op)).toEqual(["kobo.activateStart", "amazon.deregister"]);
  });

  it("cancelAll stops Kobo polling and clears the Amazon pending sign-in", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const run = scriptedRunOp({ "kobo.activateStart": { items: [activation] } });
    const s = createSignInService(makeServiceEnv(db, { runOp: run, sleep: hangUntilAbort }));
    await s.amazonBegin();
    await s.koboBegin();
    await s.cancelAll();
    expect(await db.connections.getPending("amazon", T0)).toBeNull();
    expect(await db.connections.getPending("kobo", T0)).toBeNull();
  });

  it("lists connections and passes deregistration through", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const run = scriptedRunOp({});
    const s = createSignInService(makeServiceEnv(db, { runOp: run }));
    expect((await s.listConnections()).map((c) => c.provider)).toEqual(["amazon", "chirp", "librofm", "kobo"]);
    s.deregisterAmazon(FAKE_TOKENS.amazon);
    expect(run.calls[0]).toMatchObject({ op: "amazon.deregister" });
  });
});
