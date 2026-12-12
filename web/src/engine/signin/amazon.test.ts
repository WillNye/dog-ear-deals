// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { AMAZON_PENDING_TTL_MS } from "../../core";
import { openTestDatabase } from "../../db/testing/testDb";
import type { Database } from "../../db";
import { FAKE_SECRETS, FAKE_TOKENS } from "../../transport/fakeTransport";
import { EngineError } from "../env";
import { makeServiceEnv, scriptedRunOp, T0, type ScriptedOp } from "../testing/fakes";
import { amazonBegin, amazonComplete, deregisterAmazon, disconnectAmazon } from "./amazon";
import { failure, SIGN_IN_MESSAGE } from "./common";

const mapUrl = (code: string) => `Page not found https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=${code}&x=1`;
// The tokens are spread because token interfaces are not assignable to Record<string, unknown>.
const amazonTokens: Record<string, unknown> = { ...FAKE_TOKENS.amazon };

describe("amazon sign-in", () => {
  it("begin stores a 15-minute pending sign-in and returns the OAuth URL", async () => {
    const db = await openTestDatabase({ now: () => T0, settings: { region: "uk" } });
    const r = await amazonBegin(makeServiceEnv(db));
    expect(r.url).toMatch(/^https:\/\/www\.amazon\.co\.uk\/ap\/signin\?/); expect(r.expiresAt).toBe(T0 + AMAZON_PENDING_TTL_MS);
    expect(await db.connections.getPending("amazon", T0)).toMatchObject({ provider: "amazon", locale: "uk" });
  });

  it("complete registers with the pending verifier and stores tokens", async () => {
    const db = await openTestDatabase({ now: () => T0 }); const run = scriptedRunOp({ "amazon.register": { tokens: [["amazon", amazonTokens]] } });
    const env = makeServiceEnv(db, { runOp: run }); await amazonBegin(env);
    const pending = await db.connections.getPending("amazon", T0);
    expect(await amazonComplete(env, mapUrl("CODE1"))).toMatchObject({ ok: true, connection: { provider: "amazon", state: "connected" } });
    expect(run.calls[0]).toMatchObject({ op: "amazon.register", args: { code: "CODE1", codeVerifier: (pending as { codeVerifier: string }).codeVerifier } });
    expect(await db.connections.getPending("amazon", T0)).toBeNull();
  });

  it("a wrong address keeps the pending sign-in; none pending → expired; brazil refused", async () => {
    const db = await openTestDatabase({ now: () => T0 }); const env = makeServiceEnv(db);
    expect(await amazonComplete(env, mapUrl("X"))).toEqual(failure("expired"));
    await amazonBegin(env); expect(await amazonComplete(env, "https://www.amazon.com/")).toEqual(failure("wrong_url"));
    expect(await db.connections.getPending("amazon", T0)).not.toBeNull();
    const br = await openTestDatabase({ settings: { region: "br" } }); await expect(amazonBegin(makeServiceEnv(br))).rejects.toThrow(/^unavailable/);
  });

  it("disconnect removes locally first and deregisters best effort", async () => {
    const db = await openTestDatabase(); await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon);
    const run = scriptedRunOp({ "amazon.deregister": { outcome: { ok: false, code: "upstream_error", retryable: true } } });
    await disconnectAmazon(makeServiceEnv(db, { runOp: run }));
    expect(db.connections.get("amazon")).toBeNull(); await Promise.resolve();
    expect(run.calls[0]).toMatchObject({ op: "amazon.deregister", tokens: { amazon: FAKE_TOKENS.amazon } });
  });

  // Extras beyond the brief.

  it("register goes to the pending locale with the pending serial, and stores the locale with the tokens", async () => {
    const db = await openTestDatabase({ now: () => T0, settings: { region: "de" } });
    const run = scriptedRunOp({ "amazon.register": { tokens: [["amazon", amazonTokens]] } });
    const env = makeServiceEnv(db, { runOp: run });
    await amazonBegin(env);
    const pending = await db.connections.getPending("amazon", T0) as { serial: string; codeVerifier: string };
    const r = await amazonComplete(env, "https://www.amazon.de/ap/maplanding?openid.oa2.authorization_code=ANabc123");
    expect(r).toMatchObject({ ok: true, connection: { provider: "amazon", retailers: ["audible", "kindle"], label: null, pending: null } });
    expect(run.calls).toHaveLength(1);
    expect(run.calls[0]).toMatchObject({ retailer: null, locale: "de", args: { code: "ANabc123", serial: pending.serial } });
    expect(Object.keys(run.calls[0].args).sort()).toEqual(["code", "codeVerifier", "serial"]);
    expect(db.connections.get("amazon")).toMatchObject({ state: "connected", locale: "de", label: null });
    expect(env.events.events).toContainEqual({ type: "signin", provider: "amazon", state: "connected", message: null });
  });

  it("begin emits waiting, and the view never exposes the verifier or serial", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const env = makeServiceEnv(db);
    const r = await amazonBegin(env);
    expect(env.events.events).toContainEqual({ type: "signin", provider: "amazon", state: "waiting", message: null });
    const pending = await db.connections.getPending("amazon", T0) as { serial: string; codeVerifier: string };
    expect(r.url).not.toContain(pending.codeVerifier);
    expect(JSON.stringify(env.events.events)).not.toContain(pending.codeVerifier);
  });

  it("only an https maplanding address on the pending locale's Amazon domain is accepted", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const run = scriptedRunOp({ "amazon.register": { tokens: [["amazon", amazonTokens]] } });
    const env = makeServiceEnv(db, { runOp: run });
    await amazonBegin(env);
    const q = "/ap/maplanding?openid.oa2.authorization_code=CODE1";
    for (const bad of [
      `https://www.amazon.com.evil.example${q}`,
      `https://www.amazon.co.uk${q}`,
      `https://amazon.co.jp${q}`,
      `https://evil.example/ap/maplanding?openid.oa2.authorization_code=CODE1&r=https://www.amazon.com`,
      `https://www.evil.example${q}`,
      `http://www.amazon.com${q}`,
      `https://www.amazon.com:8443${q}`,
      `https://user:pw@www.amazon.com${q}`,
      `https://www.amazon.com/x/ap/maplanding?openid.oa2.authorization_code=CODE1`,
      "https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=",
      "https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=A%22B",
      "https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=A&openid.oa2.authorization_code=B",
      "https://www.amazon.com/ap/maplanding",
      "",
    ]) {
      expect(await amazonComplete(env, bad), bad).toEqual(failure("wrong_url"));
    }
    expect(run.calls).toHaveLength(0);
    // A non-Amazon look-alike first does not stop a real one later in the same shared text.
    expect(await amazonComplete(env, `look https://www.amazon.com.evil.example${q} then https://www.amazon.com${q}`))
      .toMatchObject({ ok: true });
    expect(run.calls[0].args).toMatchObject({ code: "CODE1" });
  });

  it("a wrong address keeps the pending sign-in and emits nothing terminal", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const env = makeServiceEnv(db);
    await amazonBegin(env);
    const before = env.events.events.length;
    expect(await amazonComplete(env, "https://www.amazon.co.uk/ap/maplanding?openid.oa2.authorization_code=CODE1"))
      .toEqual(failure("wrong_url"));
    expect(env.events.events.slice(before).filter((e) => e.type === "signin")).toEqual([]);
    expect(await db.connections.getPending("amazon", T0)).not.toBeNull();
  });

  it("wrapping punctuation around a pasted address is trimmed before the code is read", async () => {
    for (const text of [
      "(https://www.amazon.com/ap/maplanding?x=1&openid.oa2.authorization_code=CODE1).",
      "<https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=CODE1>",
      "\"https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=CODE1\",",
    ]) {
      const db = await openTestDatabase({ now: () => T0 });
      const run = scriptedRunOp({ "amazon.register": { tokens: [["amazon", amazonTokens]] } });
      const env = makeServiceEnv(db, { runOp: run });
      await amazonBegin(env);
      expect(await amazonComplete(env, text), text).toMatchObject({ ok: true });
      expect(run.calls[0].args).toMatchObject({ code: "CODE1" });
    }
  });

  it("a successful register with missing or malformed tokens clears the pending sign-in and is unavailable", async () => {
    for (const script of [{}, { tokens: [["amazon", { ...amazonTokens, refreshToken: "" }]] }] as ScriptedOp[]) {
      const db = await openTestDatabase({ now: () => T0 });
      const env = makeServiceEnv(db, { runOp: scriptedRunOp({ "amazon.register": script }) });
      await amazonBegin(env);
      expect(await amazonComplete(env, mapUrl("CODE1"))).toEqual(failure("unavailable"));
      expect(await db.connections.getPending("amazon", T0)).toBeNull();
      expect(await db.connections.getTokens("amazon")).toBeNull();
      expect(env.events.events).toContainEqual({ type: "signin", provider: "amazon", state: "failed", message: SIGN_IN_MESSAGE.unavailable });
    }
  });

  it("a local failure saving the new tokens deregisters the just-registered device and throws a code-only unavailable", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const connections: Database["connections"] = Object.assign(Object.create(db.connections) as Database["connections"], {
      saveTokens: async () => { throw new Error("vault unavailable fake-secret-amazon-access-token"); },
    });
    const broken: Database = Object.assign(Object.create(db) as Database, { connections });
    const run = scriptedRunOp({ "amazon.register": { tokens: [["amazon", amazonTokens]] } });
    const env = makeServiceEnv(db, { db: () => broken, runOp: run });
    await amazonBegin(env);
    const error = await amazonComplete(env, mapUrl("CODE1")).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect(error).toMatchObject({ code: "unavailable", message: "unavailable" });
    for (const secret of FAKE_SECRETS) expect((error as Error).message).not.toContain(secret);
    expect(run.calls.map((c) => c.op)).toEqual(["amazon.register", "amazon.deregister"]);
    expect(run.calls[1]).toMatchObject({ tokens: { amazon: FAKE_TOKENS.amazon }, locale: FAKE_TOKENS.amazon.locale });
    expect(await db.connections.getPending("amazon", T0)).toBeNull();
    expect(env.events.events).toContainEqual({ type: "signin", provider: "amazon", state: "failed", message: SIGN_IN_MESSAGE.unavailable });
  });

  it("signing in again over an existing connection deregisters the previous device before storing the new tokens", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon);
    db.connections.setState("amazon", "expired");
    const fresh = { ...amazonTokens, deviceSerial: "fake-secret-amazon-new-serial", accessToken: "fake-secret-amazon-new-access" };
    const order: string[] = [];
    const connections: Database["connections"] = Object.assign(Object.create(db.connections) as Database["connections"], {
      saveTokens: (...a: Parameters<Database["connections"]["saveTokens"]>) => { order.push("save"); return db.connections.saveTokens(...a); },
    });
    const logged: Database = Object.assign(Object.create(db) as Database, { connections });
    const run = scriptedRunOp({
      "amazon.register": { tokens: [["amazon", fresh]] },
      "amazon.deregister": () => { order.push("deregister"); return {}; },
    });
    const env = makeServiceEnv(db, { db: () => logged, runOp: run });
    await amazonBegin(env);
    expect(await amazonComplete(env, mapUrl("CODE1"))).toMatchObject({ ok: true, connection: { state: "connected" } });
    expect(run.calls.map((c) => c.op)).toEqual(["amazon.register", "amazon.deregister"]);
    expect(run.calls[1]).toMatchObject({ tokens: { amazon: FAKE_TOKENS.amazon }, locale: FAKE_TOKENS.amazon.locale });
    expect(await db.connections.getTokens("amazon")).toEqual(fresh);
    expect(order).toEqual(["deregister", "save"]);
  });

  it("a reconnect whose save fails marks the connection expired: the previous device was already deregistered", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon);
    const fresh = { ...amazonTokens, deviceSerial: "fake-secret-amazon-new-serial" };
    const connections: Database["connections"] = Object.assign(Object.create(db.connections) as Database["connections"], {
      saveTokens: async () => { throw new Error("vault unavailable"); },
    });
    const broken: Database = Object.assign(Object.create(db) as Database, { connections });
    const run = scriptedRunOp({ "amazon.register": { tokens: [["amazon", fresh]] } });
    const env = makeServiceEnv(db, { db: () => broken, runOp: run });
    await amazonBegin(env);
    await expect(amazonComplete(env, mapUrl("CODE1"))).rejects.toMatchObject({ code: "unavailable" });
    expect(run.calls.map((c) => c.op)).toEqual(["amazon.register", "amazon.deregister", "amazon.deregister"]);
    expect(db.connections.get("amazon")?.state).toBe("expired");
    expect(env.events.topics()).toContain("connections");
  });

  it("a reconnect whose save fails clears the pending sign-in even when marking the connection expired fails too", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon);
    const fresh = { ...amazonTokens, deviceSerial: "fake-secret-amazon-new-serial" };
    const connections: Database["connections"] = Object.assign(Object.create(db.connections) as Database["connections"], {
      saveTokens: async () => { throw new Error("vault unavailable"); },
      setState: () => { throw new Error("disk I/O error"); },
    });
    const broken: Database = Object.assign(Object.create(db) as Database, { connections });
    const env = makeServiceEnv(db, { db: () => broken, runOp: scriptedRunOp({ "amazon.register": { tokens: [["amazon", fresh]] } }) });
    await amazonBegin(env);
    await expect(amazonComplete(env, mapUrl("CODE1"))).rejects.toMatchObject({ code: "unavailable" });
    expect(await db.connections.getPending("amazon", T0)).toBeNull();
  });

  it("a failed save on a first sign-in leaves no connection to mark", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const connections: Database["connections"] = Object.assign(Object.create(db.connections) as Database["connections"], {
      saveTokens: async () => { throw new Error("vault unavailable"); },
    });
    const broken: Database = Object.assign(Object.create(db) as Database, { connections });
    const env = makeServiceEnv(db, { db: () => broken, runOp: scriptedRunOp({ "amazon.register": { tokens: [["amazon", amazonTokens]] } }) });
    await amazonBegin(env);
    await expect(amazonComplete(env, mapUrl("CODE1"))).rejects.toMatchObject({ code: "unavailable" });
    expect(db.connections.get("amazon")).toBeNull();
  });

  it("a pending sign-in with a locale Amazon doesn't serve is cleared, not left until it times out", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    await db.connections.setPending("amazon", { provider: "amazon", codeVerifier: "v", serial: "s", locale: "br", createdAt: T0, expiresAt: T0 + AMAZON_PENDING_TTL_MS });
    const env = makeServiceEnv(db);
    expect(await amazonComplete(env, mapUrl("CODE1"))).toEqual(failure("expired"));
    expect(await db.connections.getPending("amazon", T0)).toBeNull();
    expect(env.events.topics()).toContain("connections");
  });

  it("deregister drops any tokens the call sends back: they belong to a device being removed", async () => {
    const db = await openTestDatabase();
    await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon);
    let handlers: Parameters<typeof run>[1];
    const run = scriptedRunOp({});
    const spy: typeof run = Object.assign(async (...a: Parameters<typeof run>) => {
      handlers = a[1];
      return run(...a);
    }, { calls: run.calls });
    deregisterAmazon(makeServiceEnv(db, { runOp: spy }), { ...FAKE_TOKENS.amazon, deviceSerial: "old" });
    await vi.waitFor(() => expect(run.calls).toHaveLength(1));
    expect(typeof handlers?.tokens).toBe("function");
    await handlers?.tokens?.("amazon", { ...amazonTokens, accessToken: "fake-secret-amazon-refreshed" });
    expect(await db.connections.getTokens("amazon")).toEqual(FAKE_TOKENS.amazon);
  });

  it("a re-registration of the same device does not deregister it", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon);
    const run = scriptedRunOp({ "amazon.register": { tokens: [["amazon", amazonTokens]] } });
    const env = makeServiceEnv(db, { runOp: run });
    await amazonBegin(env);
    expect(await amazonComplete(env, mapUrl("CODE1"))).toMatchObject({ ok: true });
    expect(run.calls.map((c) => c.op)).toEqual(["amazon.register"]);
  });

  it("register failures map by the amazon flow; only unavailable keeps the pending sign-in", async () => {
    for (const [code, error, kept] of [
      ["bad_request", "wrong_url", false], ["auth_expired", "expired", false], ["disabled", "disabled", false],
      ["upstream_error", "unavailable", true],
    ] as const) {
      const db = await openTestDatabase({ now: () => T0 });
      const env = makeServiceEnv(db, { runOp: scriptedRunOp({ "amazon.register": { outcome: { ok: false, code, retryable: false } } }) });
      await amazonBegin(env);
      expect(await amazonComplete(env, mapUrl("CODE1"))).toEqual(failure(error));
      expect(await db.connections.getPending("amazon", T0) !== null).toBe(kept);
      expect(await db.connections.getTokens("amazon")).toBeNull();
    }
  });

  it("a pending sign-in older than 15 minutes is expired", async () => {
    let now = T0;
    const db = await openTestDatabase({ now: () => now });
    const run = scriptedRunOp({ "amazon.register": { tokens: [["amazon", amazonTokens]] } });
    const env = makeServiceEnv(db, { runOp: run, now: () => now });
    await amazonBegin(env);
    now = T0 + AMAZON_PENDING_TTL_MS;
    expect(await amazonComplete(env, mapUrl("CODE1"))).toEqual(failure("expired"));
    expect(run.calls).toHaveLength(0);
  });

  it("deregister never throws or rejects, even when runOp throws synchronously", () => {
    const db = { } as never;
    const env = makeServiceEnv(db, { runOp: () => { throw new Error("boom"); } });
    expect(() => deregisterAmazon(env, FAKE_TOKENS.amazon)).not.toThrow();
  });

  it("deregister sends the tokens' own locale", async () => {
    const db = await openTestDatabase();
    const run = scriptedRunOp({});
    deregisterAmazon(makeServiceEnv(db, { runOp: run }), { ...FAKE_TOKENS.amazon, locale: "uk" });
    expect(run.calls[0]).toMatchObject({ op: "amazon.deregister", retailer: null, args: {}, locale: "uk" });
  });

  it("disconnect with no stored tokens removes locally without a deregister call", async () => {
    const db = await openTestDatabase();
    const run = scriptedRunOp({});
    const env = makeServiceEnv(db, { runOp: run });
    await disconnectAmazon(env);
    expect(run.calls).toHaveLength(0);
    expect(env.events.topics()).toEqual(["connections"]);
  });
});
