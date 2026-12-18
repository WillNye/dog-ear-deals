// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ProviderCode } from "../../core";
import type { Database } from "../../db";
import { openTestDatabase } from "../../db/testing/testDb";
import { FAKE_SECRETS, FAKE_TOKENS } from "../../transport/fakeTransport";
import { EngineError } from "../env";
import { makeServiceEnv, scriptedRunOp, T0, type ScriptedOp } from "../testing/fakes";
import { failure, SIGN_IN_MESSAGE, signInError } from "./common";
import { listConnections, removeConnection } from "./connections";
import { signInChirp } from "./chirp";
import { signInLibro } from "./librofm";

// The tokens are spread because token interfaces are not assignable to Record<string, unknown>.
const tokensThen = (provider: ProviderCode, t: object): ScriptedOp => ({ tokens: [[provider, { ...t }]] });

describe("password sign-in", () => {
  it("chirp sign-in stores tokens with the email as label and reports connected", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const env = makeServiceEnv(db, { runOp: scriptedRunOp({ "chirp.signIn": tokensThen("chirp", FAKE_TOKENS.chirp) }) });
    const r = await signInChirp(env, { email: "me@example.com", password: "fake-secret-password" });
    expect(r).toMatchObject({ ok: true, connection: { provider: "chirp", state: "connected", label: "me@example.com", retailers: ["chirp"] } });
    expect(await db.connections.getTokens("chirp")).toEqual(FAKE_TOKENS.chirp);
    expect(env.events.events).toContainEqual({ type: "signin", provider: "chirp", state: "connected", message: null });
  });

  it("bad credentials map to a message that never echoes input", async () => {
    const db = await openTestDatabase();
    const env = makeServiceEnv(db, { runOp: scriptedRunOp({ "librofm.signIn": { outcome: { ok: false, code: "auth_expired", retryable: false } } }) });
    const r = await signInLibro(env, { username: "reader", password: "fake-secret-password" });
    expect(r).toEqual(failure("bad_credentials")); expect(JSON.stringify(r)).not.toContain("fake-secret-password");
    expect(await db.connections.getTokens("librofm")).toBeNull();
  });

  it("listConnections lists every provider with shared retailers", async () => {
    const db = await openTestDatabase();
    expect((await listConnections(makeServiceEnv(db))).map((c) => [c.provider, c.state, c.retailers])).toEqual([
      ["amazon", "disconnected", ["audible", "kindle"]], ["chirp", "disconnected", ["chirp"]],
      ["librofm", "disconnected", ["librofm"]], ["kobo", "disconnected", ["kobo_ebook", "kobo_audiobook"]]]);
  });

  it("signInError maps by flow", () => {
    expect(signInError("bad_request", "amazon")).toBe("wrong_url"); expect(signInError("auth_expired", "amazon")).toBe("expired");
    expect(signInError("upstream_error", "password")).toBe("unavailable"); expect(signInError("disabled", "kobo")).toBe("disabled");
  });

  // Extras beyond the brief.

  it("signInError covers every flow for auth_expired and bad_request", () => {
    expect(signInError("auth_expired", "password")).toBe("bad_credentials");
    expect(signInError("auth_expired", "kobo")).toBe("bad_credentials");
    expect(signInError("bad_request", "password")).toBe("bad_credentials");
    expect(signInError("bad_request", "kobo")).toBe("unavailable");
    expect(signInError("throttled", "amazon")).toBe("unavailable");
    expect(signInError("challenge_failed", "kobo")).toBe("verification_failed");
    expect(signInError("challenge_failed", "password")).toBe("verification_failed");
    expect(signInError("aborted", "password")).toBe("unavailable");
  });

  it("failure carries the fixed message", () => {
    expect(failure("timeout")).toEqual({ ok: false, error: "timeout", message: SIGN_IN_MESSAGE.timeout });
  });

  it("libro.fm sign-in sends the credentials once, with the username as label", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const run = scriptedRunOp({ "librofm.signIn": tokensThen("librofm", FAKE_TOKENS.librofm) });
    const env = makeServiceEnv(db, { runOp: run });
    const r = await signInLibro(env, { username: "reader", password: "fake-secret-password" });
    expect(r).toMatchObject({ ok: true, connection: { provider: "librofm", state: "connected", label: "reader" } });
    expect(run.calls).toHaveLength(1);
    expect(run.calls[0]).toMatchObject({ op: "librofm.signIn", retailer: null, args: { username: "reader", password: "fake-secret-password" } });
    expect(await db.connections.getTokens("librofm")).toEqual(FAKE_TOKENS.librofm);
    expect(env.events.topics()).toContain("connections");
  });

  it("a failure emits a failed event with the message, and no event or result carries a secret", async () => {
    const db = await openTestDatabase();
    const env = makeServiceEnv(db, { runOp: scriptedRunOp({ "chirp.signIn": { outcome: { ok: false, code: "upstream_error", retryable: true } } }) });
    const r = await signInChirp(env, { email: "me@example.com", password: "fake-secret-password" });
    expect(r).toEqual(failure("unavailable"));
    expect(env.events.events).toContainEqual({ type: "signin", provider: "chirp", state: "failed", message: SIGN_IN_MESSAGE.unavailable });
    const text = JSON.stringify([r, env.events.events]);
    for (const s of FAKE_SECRETS) expect(text).not.toContain(s);
  });

  it("success without tokens, or with tokens for another provider, is not a connection", async () => {
    const db = await openTestDatabase();
    const env = makeServiceEnv(db, { runOp: scriptedRunOp({ "chirp.signIn": tokensThen("librofm", FAKE_TOKENS.librofm) }) });
    expect(await signInChirp(env, { email: "me@example.com", password: "fake-secret-password" })).toEqual(failure("unavailable"));
    expect(await db.connections.getTokens("chirp")).toBeNull();
    expect(await db.connections.getTokens("librofm")).toBeNull();
  });

  it("malformed tokens are not stored", async () => {
    const db = await openTestDatabase();
    const env = makeServiceEnv(db, { runOp: scriptedRunOp({ "chirp.signIn": tokensThen("chirp", { token: "" }) }) });
    expect(await signInChirp(env, { email: "me@example.com", password: "fake-secret-password" })).toEqual(failure("unavailable"));
    expect(await db.connections.getTokens("chirp")).toBeNull();
  });

  it("empty credentials are refused without a proxy call", async () => {
    const db = await openTestDatabase();
    const run = scriptedRunOp({});
    const env = makeServiceEnv(db, { runOp: run });
    expect(await signInChirp(env, { email: "", password: "fake-secret-password" })).toEqual(failure("bad_credentials"));
    expect(await signInLibro(env, { username: "reader", password: "" })).toEqual(failure("bad_credentials"));
    expect(run.calls).toHaveLength(0);
    expect(env.events.events).toEqual([
      { type: "signin", provider: "chirp", state: "failed", message: SIGN_IN_MESSAGE.bad_credentials },
      { type: "signin", provider: "librofm", state: "failed", message: SIGN_IN_MESSAGE.bad_credentials },
    ]);
  });

  it("a runOp that throws becomes unavailable without leaking the error", async () => {
    const db = await openTestDatabase();
    const runOp = async () => { throw new Error("boom fake-secret-password"); };
    const env = makeServiceEnv(db, { runOp });
    const r = await signInChirp(env, { email: "me@example.com", password: "fake-secret-password" });
    expect(r).toEqual(failure("unavailable"));
    expect(JSON.stringify(env.events.events)).not.toContain("fake-secret-password");
  });

  it("a local storage failure while saving tokens emits failed and throws a code-only unavailable", async () => {
    const db = await openTestDatabase();
    const connections = { saveTokens: async () => { throw new Error("vault unavailable fake-secret-chirp-token"); } } as unknown as Database["connections"];
    const broken: Database = Object.assign(Object.create(db) as Database, { connections });
    const env = makeServiceEnv(db, { db: () => broken, runOp: scriptedRunOp({ "chirp.signIn": tokensThen("chirp", FAKE_TOKENS.chirp) }) });
    const error = await signInChirp(env, { email: "me@example.com", password: "fake-secret-password" }).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect(error).toMatchObject({ name: "EngineError", code: "unavailable", message: "unavailable" });
    for (const secret of FAKE_SECRETS) expect(String((error as Error).message)).not.toContain(secret);
    expect(env.events.events).toContainEqual({ type: "signin", provider: "chirp", state: "failed", message: SIGN_IN_MESSAGE.unavailable });
    expect(env.events.events.filter((e) => e.type === "signin" && e.state === "connected")).toHaveLength(0);
  });

  it("removeConnection removes locally and invalidates connections", async () => {
    const db = await openTestDatabase();
    await db.connections.saveTokens("chirp", FAKE_TOKENS.chirp, { label: "me@example.com" });
    const env = makeServiceEnv(db);
    removeConnection(env, "chirp");
    expect(db.connections.get("chirp")).toBeNull();
    expect(env.events.topics()).toEqual(["connections"]);
  });
});
