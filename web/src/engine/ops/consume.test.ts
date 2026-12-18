// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { ProviderCode } from "../../core";
import type { Connection, ConnectionRepo, ProviderTokens } from "../../db";
import { openTestDatabase as openPlan4TestDatabase, type TestDatabase } from "../../db/testing/testDb";
import type { OpRequest, StreamLine } from "../../schema/generated";
import { FAKE_TOKENS, FakeTransport, line, type FakeRoute } from "../../transport/fakeTransport";
import { CHALLENGE_FAILED, RELAY_UNREACHABLE, type Transport } from "../../transport/proxyTransport";
import { T0 } from "../testing/fakes";
import { createOpRunner, TOKEN_SAVE_FAILED, type OpRunnerDeps } from "./consume";
import { createSignInGenerations } from "./signInGenerations";
import { persistTokensLine } from "./tokens";

/**
 * Until Plan 4 lane E lands, `db.connections` is a stub that throws `not implemented (Plan 4 ...)`. This stand-in
 * implements the ConnectionRepo contract in memory so these tests check the runner, not the stub. Once the real
 * repository exists, it is used and this fallback is dead code.
 */
function memoryConnections(now: () => number): ConnectionRepo {
  const rows = new Map<ProviderCode, { conn: Connection; tokens: Record<string, unknown> }>();
  const unused = () => { throw new Error("not used by these tests"); };
  return {
    list: () => [...rows.values()].map((r) => ({ ...r.conn })),
    get: (p) => { const r = rows.get(p); return r ? { ...r.conn } : null; },
    getTokens: async <P extends ProviderCode>(p: P) =>
      (rows.has(p) ? structuredClone(rows.get(p)!.tokens) : null) as ProviderTokens[P] | null,
    saveTokens: async (p, tokens, meta) => {
      rows.set(p, {
        conn: { provider: p, state: "connected", label: meta?.label ?? null, locale: meta?.locale ?? null, updatedAt: now(), markers: {} },
        tokens: structuredClone(tokens) as unknown as Record<string, unknown>,
      });
    },
    mergeTokens: async (p, partial) => {
      const r = rows.get(p);
      if (r) r.tokens = { ...r.tokens, ...structuredClone(partial) };
    },
    setState: (p, state) => { const r = rows.get(p); if (r) r.conn = { ...r.conn, state, updatedAt: now() }; },
    setMarkers: unused, getPending: unused, setPending: unused,
    remove: (p) => { rows.delete(p); },
    removeAll: () => { rows.clear(); },
  };
}

async function openTestDatabase(o: { now?: () => number } = {}): Promise<TestDatabase> {
  const db = await openPlan4TestDatabase(o);
  try {
    db.connections.list();
  } catch (e) {
    if (!(e instanceof Error && e.message.startsWith("not implemented (Plan 4"))) throw e;
    Object.assign(db, { connections: memoryConnections(o.now ?? (() => T0)) });
  }
  return db;
}

const setup = async (routes: Record<string, FakeRoute>, o: Partial<OpRunnerDeps> = {}) => {
  const db = await openTestDatabase({ now: () => T0 }); const transport = new FakeTransport(routes);
  return { db, transport, run: createOpRunner({ transport, db, locale: () => "uk", ...o }) };
};

describe("createOpRunner", () => {
  it("sends op, version, locale, args and the stored tokens, with idempotent from the catalog", async () => {
    const { db, transport, run } = await setup({ "kobo.search": () => [line.done()] });
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    await run({ op: "kobo.search", retailer: "kobo_ebook", args: { format: "ebook", books: [] } });
    expect(transport.calls[0].req).toEqual({ op: "kobo.search", v: 1, locale: "uk", cursor: null,
      args: { format: "ebook", books: [] }, tokens: { kobo: FAKE_TOKENS.kobo } });
    expect(transport.calls[0].opts?.idempotent).toBe(true);
  });
  it("an optional-token op (chirp.search) sends the stored tokens only while the connection is connected", async () => {
    const { db, transport, run } = await setup({ "chirp.search": () => [line.done()] });
    await db.connections.saveTokens("chirp", FAKE_TOKENS.chirp);
    await run({ op: "chirp.search", retailer: "chirp", args: {} });
    expect(transport.calls[0].req.tokens).toEqual({ chirp: FAKE_TOKENS.chirp });
    db.connections.setState("chirp", "expired");
    await run({ op: "chirp.search", retailer: "chirp", args: {} });
    expect(transport.calls[1].req.tokens).toBeUndefined();
  });
  it("chirp.search without a sign-in sends no tokens; a missing required token never calls the transport", async () => {
    const { transport, run } = await setup({ "chirp.search": () => [line.done()], "chirp.library": () => [line.done()] });
    await run({ op: "chirp.search", retailer: "chirp", args: {} });
    expect(transport.calls[0].req.tokens).toBeUndefined();
    expect(await run({ op: "chirp.library", retailer: "chirp", args: {} })).toMatchObject({ ok: false, code: "not_connected" });
    expect(transport.calls).toHaveLength(1);
  });
  it("hands each continued done.state to the continuation handler", async () => {
    const { db, transport, run } = await setup({ "kobo.library": () => [{ continued: { removed: [1] } }, { continued: { removed: [2] } }, line.done({ removed: [3] })] });
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    const seen: unknown[] = [];
    const out = await run({ op: "kobo.library", retailer: "kobo_ebook", args: {} }, { continuation: (s) => { seen.push(s.removed); } });
    expect(seen).toEqual([[1], [2]]);
    expect(out).toMatchObject({ ok: true, state: { removed: [3] } });
    expect(transport.calls[0].opts?.onContinuation).toBeDefined();
  });
  it("a done line without retryAfterMs or state (as the proxy sends it) reads both as null, and progress without total as null", async () => {
    const { db, run } = await setup({ "kobo.search": () => [line.progress(1), { type: "done" }] });
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    const progress: [number, number | null][] = [];
    const out = await run({ op: "kobo.search", retailer: "kobo_ebook", args: {} }, { progress: (d, t) => { progress.push([d, t]); } });
    expect(out).toEqual({ ok: true, state: null, retryAfterMs: null, cursor: null, items: 0, warnings: [] });
    expect(progress).toEqual([[1, null]]);
  });
  it("an upstream_error the transport gave up with because the relay never answered is unreachable", async () => {
    const { run } = await setup({
      "chirp.search": () => [{ type: "error", code: "upstream_error", message: RELAY_UNREACHABLE, retryable: true }],
      "chirp.library": () => [line.error("upstream_error", true)],
    });
    expect(await run({ op: "chirp.search", retailer: "chirp", args: {} })).toMatchObject({ ok: false, code: "unreachable", retryable: true });
    expect(await run({ op: "chirp.library", retailer: "chirp", args: {}, tokens: { chirp: {} } }))
      .toMatchObject({ ok: false, code: "upstream_error", retryable: true });
  });
  it("an op that ended because Turnstile failed is challenge_failed", async () => {
    const { run } = await setup({ "chirp.search": () => [{ type: "error", code: "upstream_error", message: CHALLENGE_FAILED, retryable: false }] });
    expect(await run({ op: "chirp.search", retailer: "chirp", args: {} })).toMatchObject({ ok: false, code: "challenge_failed", retryable: false });
  });
  it("persists tokens before the next line", async () => {
    const { db, run } = await setup({ "kobo.library": () => [line.tokens("kobo", { accessToken: "fake-secret-new" }), line.item({ n: 1 }), line.done()] });
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    let seen: string | undefined;
    await run({ op: "kobo.library", retailer: "kobo_ebook", args: {} }, { item: async () => { seen = (await db.connections.getTokens("kobo"))?.accessToken; } });
    expect(seen).toBe("fake-secret-new");
  });
  it("persists tokens even when the stream then errors", async () => {
    const { db, run } = await setup({ "kobo.library": () => [line.tokens("kobo", { refreshToken: "fake-secret-r2" }), line.error("upstream_error", true)] });
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    expect(await run({ op: "kobo.library", retailer: "kobo_ebook", args: {} })).toMatchObject({ ok: false, code: "upstream_error", retryable: true });
    expect((await db.connections.getTokens("kobo"))?.refreshToken).toBe("fake-secret-r2");
  });
  it("tokens that can't be stored don't fail the op: it reads on, and reports token_save_failed with the provider", async () => {
    const { db, run } = await setup({ "kobo.library": () => [line.tokens("kobo", { refreshToken: "fake-secret-r2" }), line.item({ n: 1 }), line.done()] });
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    vi.spyOn(db.connections, "mergeTokens").mockRejectedValue(new Error("SQLITE_FULL near fake-secret-r2"));
    const items: unknown[] = [];
    const out = await run({ op: "kobo.library", retailer: "kobo_ebook", args: {} }, { item: (d) => { items.push(d); } });
    expect(out).toMatchObject({ ok: true, items: 1, warnings: [{ code: TOKEN_SAVE_FAILED, message: "kobo" }] });
    expect(items).toEqual([{ n: 1 }]);
    expect(JSON.stringify(out)).not.toContain("fake-secret");
  });
  it("a tokens handler replaces default persistence", async () => {
    const { db, run } = await setup({ "chirp.signIn": () => [line.tokens("chirp", { token: "fake-secret-c" }), line.done()] });
    const tokens = vi.fn(async () => {});
    await run({ op: "chirp.signIn", retailer: null, args: {} }, { tokens });
    expect(tokens).toHaveBeenCalledWith("chirp", { token: "fake-secret-c" }); expect(await db.connections.getTokens("chirp")).toBeNull();
  });
  it("auth_expired marks the connection expired; disabled and done report proxy state", async () => {
    const onProxyState = vi.fn(); const onAuthExpired = vi.fn();
    const { db, run } = await setup({ "kobo.search": () => [line.error("auth_expired")], "system.ping": () => [line.done()],
      "chirp.search": () => [line.error("disabled")] }, { onProxyState, onAuthExpired });
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    await run({ op: "kobo.search", retailer: "kobo_ebook", args: {} });
    expect(db.connections.get("kobo")?.state).toBe("expired"); expect(onAuthExpired).toHaveBeenCalledWith("kobo");
    await run({ op: "chirp.search", retailer: "chirp", args: {} }); await run({ op: "system.ping", retailer: null, args: {} });
    expect(onProxyState.mock.calls).toEqual([[true], [false]]);
  });
  it("returns the last checkpoint and collected warnings on failure", async () => {
    const { run } = await setup({ "chirp.search": () => [line.warning("throttled"), line.checkpoint("c2"), line.error("throttled", true)] });
    expect(await run({ op: "chirp.search", retailer: "chirp", args: {} })).toEqual({ ok: false, code: "throttled", retryable: true,
      cursor: "c2", items: 0, warnings: [{ code: "throttled", message: "throttled" }] });
  });
  it("an abort ends with aborted, not retryable", async () => {
    const { run } = await setup({ "chirp.search": () => [{ hang: true }] }); const ac = new AbortController();
    const p = run({ op: "chirp.search", retailer: "chirp", args: {}, signal: ac.signal }); ac.abort();
    expect(await p).toMatchObject({ ok: false, code: "aborted", retryable: false });
  });
  it("call.tokens overrides stored tokens", async () => {
    const { transport, run } = await setup({ "amazon.deregister": () => [line.done()] });
    await run({ op: "amazon.deregister", retailer: null, args: {}, tokens: { amazon: { ...FAKE_TOKENS.amazon } } });
    expect(transport.calls[0].req.tokens).toEqual({ amazon: FAKE_TOKENS.amazon }); expect(transport.calls[0].opts?.idempotent).toBe(false);
  });

  // Beyond the brief.
  it("returns ok with the done state, the last cursor, item count and warnings, and passes progress and checkpoints on", async () => {
    const { run } = await setup({ "chirp.search": () => [line.progress(0, 2), line.item({ n: 1 }), line.checkpoint("c1"),
      line.warning("partial", "Some rows skipped"), line.item({ n: 2 }), line.progress(2, 2), line.done({ more: false }, 5)] });
    const seen: unknown[] = [];
    const out = await run({ op: "chirp.search", retailer: "chirp", args: {}, cursor: "c0", locale: "us" }, {
      item: (d) => { seen.push(["item", d]); }, progress: (d, t) => { seen.push(["progress", d, t]); },
      checkpoint: (c) => { seen.push(["checkpoint", c]); },
    });
    expect(out).toEqual({ ok: true, state: { more: false }, retryAfterMs: 5, cursor: "c1", items: 2,
      warnings: [{ code: "partial", message: "Some rows skipped" }] });
    expect(seen).toEqual([["progress", 0, 2], ["item", { n: 1 }], ["checkpoint", "c1"], ["item", { n: 2 }], ["progress", 2, 2]]);
  });
  it("sends call.cursor and call.locale, and returns call.cursor when no checkpoint arrives", async () => {
    const { transport, run } = await setup({ "chirp.search": () => [line.error("upstream_error", true)] });
    expect(await run({ op: "chirp.search", retailer: "chirp", args: {}, cursor: "c9", locale: "us" }))
      .toMatchObject({ ok: false, cursor: "c9" });
    expect(transport.calls[0].req).toMatchObject({ cursor: "c9", locale: "us" });
  });
  it("not_connected returns call.cursor", async () => {
    const { run } = await setup({});
    expect(await run({ op: "kobo.library", retailer: "kobo_ebook", args: {}, cursor: "c3" }))
      .toEqual({ ok: false, code: "not_connected", retryable: false, cursor: "c3", items: 0, warnings: [] });
  });
  it("a stream that ends without done or error is a retryable upstream_error", async () => {
    const { run } = await setup({ "chirp.search": () => [line.item({ n: 1 })] });
    expect(await run({ op: "chirp.search", retailer: "chirp", args: {} }))
      .toEqual({ ok: false, code: "upstream_error", retryable: true, cursor: null, items: 1, warnings: [] });
  });
  it("auth_expired on a provider-less op touches no connection", async () => {
    const onAuthExpired = vi.fn();
    const { run } = await setup({ "system.ping": () => [line.error("auth_expired")] }, { onAuthExpired });
    expect(await run({ op: "system.ping", retailer: null, args: {} })).toMatchObject({ ok: false, code: "auth_expired" });
    expect(onAuthExpired).not.toHaveBeenCalled();
  });
  it("auth_expired on an op that sent no stored tokens leaves the stored connection alone", async () => {
    // A sign-in with a wrong password, a register, a deregister of old tokens or an anonymous search: the stored
    // sign-in wasn't what the store turned down.
    const onAuthExpired = vi.fn();
    const { db, run } = await setup({
      "librofm.signIn": () => [line.error("auth_expired")],
      "amazon.deregister": () => [line.error("auth_expired")],
      "chirp.search": () => [line.error("auth_expired")],
    }, { onAuthExpired });
    await db.connections.saveTokens("librofm", FAKE_TOKENS.librofm);
    await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon);
    await db.connections.saveTokens("chirp", FAKE_TOKENS.chirp);
    db.connections.setState("chirp", "expired");
    expect(await run({ op: "librofm.signIn", retailer: null, args: { username: "u", password: "wrong" } }))
      .toMatchObject({ ok: false, code: "auth_expired" });
    expect(await run({ op: "amazon.deregister", retailer: null, args: {}, tokens: { amazon: { ...FAKE_TOKENS.amazon, deviceSerial: "old" } } }))
      .toMatchObject({ ok: false, code: "auth_expired" });
    db.connections.setState("chirp", "expired"); // anonymous: no tokens go out
    expect(await run({ op: "chirp.search", retailer: "chirp", args: {} })).toMatchObject({ ok: false, code: "auth_expired" });
    expect(db.connections.get("librofm")?.state).toBe("connected");
    expect(db.connections.get("amazon")?.state).toBe("connected");
    expect(onAuthExpired).not.toHaveBeenCalled();
  });
  /** A runner whose sign-in saves go through `signIns.track(db)`, as the engine's sign-in services' do. */
  const setupSignIns = async (routes: Record<string, FakeRoute>, o: Partial<OpRunnerDeps> = {}) => {
    const signIns = createSignInGenerations();
    const s = await setup(routes, { signIns, ...o });
    return { ...s, signIns, signInDb: signIns.track(s.db) };
  };
  const hold = () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    return { held, release };
  };

  it("a late auth_expired leaves a sign-in made after the request went out alone, and doesn't ask to reconnect", async () => {
    const onAuthExpired = vi.fn();
    const { held, release } = hold();
    let out = false;
    const { db, signInDb, run } = await setupSignIns({
      "kobo.search": async () => {
        out = true;
        await held;
        return [line.error("auth_expired")];
      },
    }, { onAuthExpired });
    await signInDb.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    const pending = run({ op: "kobo.search", retailer: "kobo_ebook", args: {} });
    await vi.waitFor(() => expect(out).toBe(true)); // the request (with the stored sign-in) is out
    // The user signs in to Kobo again while the old request is still out.
    await signInDb.connections.saveTokens("kobo", { ...FAKE_TOKENS.kobo, accessToken: "fake-secret-kobo-new-access" });
    release();
    // The run must not say "reconnect" while the connection reads connected: it is a retryable miss, not an expiry.
    expect(await pending).toMatchObject({ ok: false, code: "upstream_error", retryable: true });
    expect(db.connections.get("kobo")?.state).toBe("connected");
    expect(onAuthExpired).not.toHaveBeenCalled();
  });

  it("a sign-in landing while the stored one is being read counts as newer, so the old one's refusal can't expire it", async () => {
    const onAuthExpired = vi.fn();
    const { held, release } = hold();
    const { db, signInDb, run } = await setupSignIns({ "kobo.search": () => [line.error("auth_expired")] }, { onAuthExpired });
    await signInDb.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    // The read takes the old sign-in, then a new sign-in is saved before the read returns.
    const getTokens = db.connections.getTokens.bind(db.connections);
    let reading = false;
    vi.spyOn(db.connections, "getTokens").mockImplementationOnce(async (p) => {
      const old = await getTokens(p);
      reading = true;
      await held;
      return old;
    });
    const pending = run({ op: "kobo.search", retailer: "kobo_ebook", args: {} });
    await vi.waitFor(() => expect(reading).toBe(true));
    await signInDb.connections.saveTokens("kobo", { ...FAKE_TOKENS.kobo, accessToken: "fake-secret-kobo-new-access" });
    release();
    expect(await pending).toMatchObject({ ok: false, code: "upstream_error", retryable: true });
    expect(db.connections.get("kobo")?.state).toBe("connected");
    expect(onAuthExpired).not.toHaveBeenCalled();
  });

  it("a sibling op's token refresh doesn't hide a real expiry: it isn't a new sign-in", async () => {
    const onAuthExpired = vi.fn();
    const { held, release } = hold();
    let kindleWaiting = false;
    // Both Amazon ops refresh up front (the proxy refreshes a token near expiry). Kindle's refresh is saved first, then
    // Audible's, then Kindle's request is refused.
    const transport = {
      async *op(req: OpRequest): AsyncGenerator<StreamLine> {
        if (req.op === "kindle.library") {
          yield line.tokens("amazon", { accessToken: "fake-secret-amazon-refreshed-k" });
          kindleWaiting = true;
          await held;
          yield line.error("auth_expired");
        } else {
          yield line.tokens("amazon", { accessToken: "fake-secret-amazon-refreshed-a" });
          yield line.done();
        }
      },
    } as unknown as Transport;
    const db = await openTestDatabase({ now: () => T0 });
    const signIns = createSignInGenerations();
    await signIns.track(db).connections.saveTokens("amazon", FAKE_TOKENS.amazon);
    const run = createOpRunner({ transport, db, locale: () => "us", signIns, onAuthExpired });
    const kindle = run({ op: "kindle.library", retailer: "kindle", args: {} });
    await vi.waitFor(() => expect(kindleWaiting).toBe(true));
    expect(await run({ op: "audible.library", retailer: "audible", args: {} })).toMatchObject({ ok: true });
    release();
    expect(await kindle).toMatchObject({ ok: false, code: "auth_expired" });
    expect(db.connections.get("amazon")?.state).toBe("expired");
    expect(onAuthExpired).toHaveBeenCalledWith("amazon");
  });

  it("an auth_expired after the op's own token refresh still expires the sign-in it used", async () => {
    const onAuthExpired = vi.fn();
    const { db, signInDb, run } = await setupSignIns({
      "kobo.search": () => [line.tokens("kobo", { accessToken: "fake-secret-kobo-refreshed" }), line.error("auth_expired")],
    }, { onAuthExpired });
    await signInDb.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    expect(await run({ op: "kobo.search", retailer: "kobo_ebook", args: {} })).toMatchObject({ code: "auth_expired" });
    expect(db.connections.get("kobo")?.state).toBe("expired");
    expect(onAuthExpired).toHaveBeenCalledWith("kobo");
  });

  it("handler exceptions propagate, after tokens already in the stream were saved", async () => {
    const { db, run } = await setup({ "kobo.library": () => [line.tokens("kobo", { refreshToken: "fake-secret-r3" }), line.item({ n: 1 }), line.done()] });
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    await expect(run({ op: "kobo.library", retailer: "kobo_ebook", args: {} }, { item: () => { throw new Error("boom"); } }))
      .rejects.toThrow("boom");
    expect((await db.connections.getTokens("kobo"))?.refreshToken).toBe("fake-secret-r3");
  });
  it("never logs", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      const { db, run } = await setup({ "kobo.library": () => [line.tokens("kobo", { refreshToken: "fake-secret-r4" }), line.error("auth_expired")] });
      await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
      await run({ op: "kobo.library", retailer: "kobo_ebook", args: {} });
      for (const s of spies) expect(s).not.toHaveBeenCalled();
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

describe("persistTokensLine", () => {
  it("merges the line's tokens into the stored bundle", async () => {
    const db = await openTestDatabase();
    await db.connections.saveTokens("kobo", FAKE_TOKENS.kobo);
    await persistTokensLine(db, { type: "tokens", provider: "kobo", tokens: { accessToken: "fake-secret-a2" } });
    expect(await db.connections.getTokens("kobo")).toEqual({ ...FAKE_TOKENS.kobo, accessToken: "fake-secret-a2" });
  });
});
