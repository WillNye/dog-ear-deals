// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { PendingSignIn } from "../api";
import { T0, openTestDatabase } from "../testing/testDb";
import { createTokenVault, memoryKeyStore, type TokenVault } from "../vault";

const rawRows = (db: Awaited<ReturnType<typeof openTestDatabase>>) => JSON.stringify(db.sql.all("SELECT * FROM connection"));

const amazonPending = (expiresAt: number): PendingSignIn => ({
  provider: "amazon", codeVerifier: "VERIFIER-SECRET", serial: "SERIAL-1", locale: "us", createdAt: T0, expiresAt,
});

describe("ConnectionRepo", () => {
  it("saveTokens stores an encrypted bundle and marks the provider connected", async () => {
    const db = await openTestDatabase();
    await db.connections.saveTokens("chirp", { accessToken: "SECRET-123" } as never, { label: "me@example.com" });
    expect(db.connections.get("chirp")).toMatchObject({ state: "connected", label: "me@example.com" });
    expect(JSON.stringify(db.sql.all("SELECT * FROM connection"))).not.toContain("SECRET-123");
    expect(await db.connections.getTokens("chirp")).toEqual({ accessToken: "SECRET-123" });
  });

  it("saveTokens applies label and locale only when given and bumps updated_at", async () => {
    let now = T0;
    const db = await openTestDatabase({ now: () => now });
    await db.connections.saveTokens("amazon", { accessToken: "a1" } as never, { label: "me", locale: "uk" });
    expect(db.connections.get("amazon")).toEqual({
      provider: "amazon", state: "connected", label: "me", locale: "uk", updatedAt: T0, markers: {},
    });
    db.connections.setState("amazon", "expired");
    now = T0 + 5000;
    await db.connections.saveTokens("amazon", { accessToken: "a2" } as never);
    expect(db.connections.get("amazon")).toMatchObject({ state: "connected", label: "me", locale: "uk", updatedAt: T0 + 5000 });
    await db.connections.saveTokens("amazon", { accessToken: "a3" } as never, { label: null });
    expect(db.connections.get("amazon")).toMatchObject({ label: null, locale: "uk" });
    expect(await db.connections.getTokens("amazon")).toEqual({ accessToken: "a3" });
  });

  it("mergeTokens applies partial updates", async () => {
    const db = await openTestDatabase();
    await db.connections.saveTokens("kobo", { accessToken: "old", refreshToken: "r1", userKey: "u" } as never);
    await db.connections.mergeTokens("kobo", { accessToken: "new", extra: 7 });
    expect(await db.connections.getTokens("kobo")).toEqual({ accessToken: "new", refreshToken: "r1", userKey: "u", extra: 7 });
    expect(rawRows(db)).not.toContain("r1");
    expect(db.connections.get("kobo")?.state).toBe("connected");
  });

  it("mergeTokens throws when there is no stored bundle", async () => {
    const db = await openTestDatabase();
    await expect(db.connections.mergeTokens("chirp", { accessToken: "SECRET-9" })).rejects.toThrow(/^no tokens stored$/);
    expect(db.connections.get("chirp")).toBeNull();
  });

  it("concurrent mergeTokens calls for one provider both persist", async () => {
    const db = await openTestDatabase();
    await db.connections.saveTokens("librofm", { accessToken: "t" } as never);
    await Promise.all([db.connections.mergeTokens("librofm", { a: "1" }), db.connections.mergeTokens("librofm", { b: "2" })]);
    expect(await db.connections.getTokens("librofm")).toEqual({ accessToken: "t", a: "1", b: "2" });
  });

  it("applies interleaved token calls in call order", async () => {
    const db = await openTestDatabase();
    const ops = [
      db.connections.saveTokens("chirp", { accessToken: "first" } as never),
      db.connections.mergeTokens("chirp", { accessToken: "second", x: 1 }),
      db.connections.saveTokens("chirp", { accessToken: "third" } as never),
      db.connections.mergeTokens("chirp", { y: 2 }),
    ];
    await Promise.all(ops);
    expect(await db.connections.getTokens("chirp")).toEqual({ accessToken: "third", y: 2 });
  });

  it("a failed call does not block later calls for the provider", async () => {
    const db = await openTestDatabase();
    const failed = db.connections.mergeTokens("chirp", { a: 1 });
    const saved = db.connections.saveTokens("chirp", { accessToken: "ok" } as never);
    await expect(failed).rejects.toThrow("no tokens stored");
    await saved;
    expect(await db.connections.getTokens("chirp")).toEqual({ accessToken: "ok" });
  });

  it("getTokens returns null and marks expired when the key is gone", async () => {
    const vault = createTokenVault(memoryKeyStore());
    const db = await openTestDatabase({ vault });
    await db.connections.saveTokens("chirp", { accessToken: "SECRET-123" } as never, { label: "me" });
    db.connections.setMarkers("chirp", { audibleSince: 5 });
    await vault.destroy();
    await expect(db.connections.getTokens("chirp")).resolves.toBeNull();
    expect(db.connections.get("chirp")).toMatchObject({ state: "expired", label: "me", markers: { audibleSince: 5 } });
    expect(db.sql.value("SELECT tokens FROM connection WHERE provider = 'chirp'")).toBeNull();
    await expect(db.connections.mergeTokens("chirp", { a: 1 })).rejects.toThrow("no tokens stored");
  });

  it("getTokens treats an unreadable stored bundle as expired, never throwing", async () => {
    const db = await openTestDatabase();
    await db.connections.saveTokens("kobo", { accessToken: "k" } as never);
    db.sql.run("UPDATE connection SET tokens = 'not json' WHERE provider = 'kobo'");
    await expect(db.connections.getTokens("kobo")).resolves.toBeNull();
    expect(db.connections.get("kobo")?.state).toBe("expired");

    await db.connections.saveTokens("kobo", { accessToken: "k" } as never);
    db.sql.run(`UPDATE connection SET tokens = '{"v":2}' WHERE provider = 'kobo'`);
    await expect(db.connections.getTokens("kobo")).resolves.toBeNull();
    expect(db.connections.get("kobo")?.state).toBe("expired");
  });

  it("getTokens returns null for unknown providers and providers without tokens", async () => {
    const db = await openTestDatabase();
    expect(await db.connections.getTokens("amazon")).toBeNull();
    await db.connections.setPending("amazon", amazonPending(T0 + 60_000));
    expect(await db.connections.getTokens("amazon")).toBeNull();
    expect(db.connections.get("amazon")?.state).toBe("disconnected");
  });

  it("setState and setMarkers update in place", async () => {
    let now = T0;
    const db = await openTestDatabase({ now: () => now });
    db.connections.setState("kobo", "expired");
    db.connections.setMarkers("kobo", { koboSyncToken: "s" });
    expect(db.connections.get("kobo")).toBeNull();

    await db.connections.saveTokens("kobo", { accessToken: "k" } as never);
    now = T0 + 10;
    db.connections.setState("kobo", "expired");
    expect(db.connections.get("kobo")).toMatchObject({ state: "expired", updatedAt: T0 + 10 });
    db.connections.setMarkers("kobo", { koboSyncToken: "s1" });
    db.connections.setMarkers("kobo", { audibleSince: 99 });
    expect(db.connections.get("kobo")?.markers).toEqual({ koboSyncToken: "s1", audibleSince: 99 });
    db.connections.setMarkers("kobo", { koboSyncToken: null });
    expect(db.connections.get("kobo")?.markers).toEqual({ koboSyncToken: null, audibleSince: 99 });
    expect(await db.connections.getTokens("kobo")).toEqual({ accessToken: "k" });
  });

  it("a corrupt markers cell reads as no markers and setMarkers replaces it", async () => {
    const db = await openTestDatabase();
    await db.connections.saveTokens("kobo", { accessToken: "k" } as never);
    await db.connections.saveTokens("amazon", { accessToken: "a" } as never);
    db.sql.run("UPDATE connection SET markers = 'not json{' WHERE provider = 'kobo'");
    db.sql.run(`UPDATE connection SET markers = '["B0"]' WHERE provider = 'amazon'`);
    expect(db.connections.get("kobo")?.markers).toEqual({});
    expect(db.connections.list().map((c) => c.markers)).toEqual([{}, {}]);

    db.connections.setMarkers("kobo", { koboSyncToken: "s1" });
    db.connections.setMarkers("amazon", { kindleNewestAsin: "B1" });
    expect(db.connections.get("kobo")?.markers).toEqual({ koboSyncToken: "s1" });
    expect(db.connections.get("amazon")?.markers).toEqual({ kindleNewestAsin: "B1" });
  });

  it("pending sign-ins are encrypted and expire", async () => {
    const db = await openTestDatabase();
    const p = amazonPending(T0 + 600_000);
    await db.connections.setPending("amazon", p);
    expect(rawRows(db)).not.toContain("VERIFIER-SECRET");
    expect(db.sql.get("SELECT state, tokens, pending_expires_at FROM connection")).toEqual({
      state: "disconnected", tokens: null, pending_expires_at: T0 + 600_000,
    });
    expect(await db.connections.getPending("amazon", T0)).toEqual(p);
    expect(await db.connections.getPending("amazon", T0 + 599_999)).toEqual(p);

    expect(await db.connections.getPending("amazon", T0 + 600_000)).toBeNull();
    expect(db.sql.value("SELECT count(*) FROM connection")).toBe(0);
    expect(await db.connections.getPending("kobo", T0)).toBeNull();
  });

  it("a token blob copied to another provider's row, or into the pending field, does not decrypt", async () => {
    const db = await openTestDatabase();
    await db.connections.saveTokens("chirp", { accessToken: "CHIRP-SECRET" } as never);
    await db.connections.saveTokens("librofm", { accessToken: "LIBRO" } as never);
    await db.connections.setPending("amazon", amazonPending(T0 + 600_000));
    const chirpBlob = db.sql.value<string>("SELECT tokens FROM connection WHERE provider = 'chirp'")!;

    db.sql.run("UPDATE connection SET tokens = ? WHERE provider = 'librofm'", [chirpBlob]);
    expect(await db.connections.getTokens("librofm")).toBeNull();
    expect(db.connections.get("librofm")?.state).toBe("expired");
    await expect(db.connections.mergeTokens("librofm", { a: 1 })).rejects.toThrow("no tokens stored");

    db.sql.run("UPDATE connection SET pending = ? WHERE provider = 'amazon'", [chirpBlob]);
    expect(await db.connections.getPending("amazon", T0)).toBeNull();

    // The blob still opens where it was written.
    expect(await db.connections.getTokens("chirp")).toEqual({ accessToken: "CHIRP-SECRET" });
  });

  it("clearing a pending sign-in keeps a row that has tokens", async () => {
    const db = await openTestDatabase();
    await db.connections.saveTokens("amazon", { accessToken: "a" } as never, { locale: "us" });
    await db.connections.setPending("amazon", amazonPending(T0 + 1000));
    expect(db.connections.get("amazon")?.state).toBe("connected");

    await db.connections.setPending("amazon", null);
    expect(db.sql.get("SELECT pending, pending_expires_at FROM connection")).toEqual({ pending: null, pending_expires_at: null });
    expect(await db.connections.getPending("amazon", T0)).toBeNull();
    expect(await db.connections.getTokens("amazon")).toEqual({ accessToken: "a" });

    await db.connections.setPending("amazon", amazonPending(T0 + 1000));
    expect(await db.connections.getPending("amazon", T0 + 1000)).toBeNull();
    expect(db.connections.get("amazon")?.state).toBe("connected");

    await db.connections.setPending("kobo", null);
    expect(db.connections.get("kobo")).toBeNull();
  });

  it("an unreadable pending sign-in is cleared", async () => {
    const vault = createTokenVault(memoryKeyStore());
    const db = await openTestDatabase({ vault });
    await db.connections.setPending("amazon", amazonPending(T0 + 1000));
    await vault.destroy();
    await expect(db.connections.getPending("amazon", T0)).resolves.toBeNull();
    expect(db.connections.get("amazon")).toBeNull();
  });

  it("remove deletes tokens, markers and pending", async () => {
    const db = await openTestDatabase();
    await db.connections.saveTokens("amazon", { accessToken: "a" } as never);
    db.connections.setMarkers("amazon", { kindleNewestAsin: "B0" });
    await db.connections.setPending("amazon", amazonPending(T0 + 1000));
    await db.connections.saveTokens("chirp", { accessToken: "c" } as never);
    db.connections.remove("amazon");
    expect(db.connections.get("amazon")).toBeNull();
    expect(db.sql.value("SELECT count(*) FROM connection WHERE provider = 'amazon'")).toBe(0);
    expect(await db.connections.getTokens("amazon")).toBeNull();
    expect(await db.connections.getPending("amazon", T0)).toBeNull();
    expect(await db.connections.getTokens("chirp")).toEqual({ accessToken: "c" });
    db.connections.remove("kobo");
  });

  it("remove wins over token writes still in flight", async () => {
    const db = await openTestDatabase();
    await db.connections.saveTokens("kobo", { accessToken: "k" } as never);
    const merge = db.connections.mergeTokens("kobo", { accessToken: "k2" });
    const save = db.connections.saveTokens("chirp", { accessToken: "c" } as never);
    const pending = db.connections.setPending("amazon", amazonPending(T0 + 1000));
    db.connections.remove("kobo");
    db.connections.remove("chirp");
    db.connections.remove("amazon");
    await Promise.allSettled([merge, save, pending]);
    expect(db.sql.value("SELECT count(*) FROM connection")).toBe(0);

    await db.connections.saveTokens("chirp", { accessToken: "after" } as never);
    expect(await db.connections.getTokens("chirp")).toEqual({ accessToken: "after" });
  });

  it("removeAll deletes every row and cancels every provider's token and pending writes", async () => {
    const db = await openTestDatabase();
    await db.connections.saveTokens("kobo", { accessToken: "k" } as never, { label: "Kobo reader" });
    const merge = db.connections.mergeTokens("kobo", { accessToken: "k2" });
    const save = db.connections.saveTokens("chirp", { accessToken: "c" } as never, { label: "me@example.com" });
    const pending = db.connections.setPending("amazon", amazonPending(T0 + 1000));
    db.connections.removeAll();
    await Promise.allSettled([merge, save, pending]);
    expect(db.sql.value("SELECT count(*) FROM connection")).toBe(0);
    expect(db.connections.list()).toEqual([]);

    await db.connections.saveTokens("chirp", { accessToken: "after" } as never);
    await db.connections.setPending("kobo", null);
    expect(await db.connections.getTokens("chirp")).toEqual({ accessToken: "after" });
  });

  it("list returns connections in provider order without tokens", async () => {
    const db = await openTestDatabase();
    expect(db.connections.list()).toEqual([]);
    await db.connections.saveTokens("kobo", { accessToken: "SECRET-K" } as never);
    await db.connections.saveTokens("chirp", { accessToken: "SECRET-C" } as never);
    await db.connections.setPending("amazon", amazonPending(T0 + 1000));
    await db.connections.saveTokens("librofm", { accessToken: "SECRET-L" } as never, { label: "reader" });
    const list = db.connections.list();
    expect(list.map((c) => c.provider)).toEqual(["amazon", "chirp", "librofm", "kobo"]);
    for (const c of list) expect(Object.keys(c).sort()).toEqual(["label", "locale", "markers", "provider", "state", "updatedAt"]);
    expect(list[0]).toEqual({ provider: "amazon", state: "disconnected", label: null, locale: null, updatedAt: T0, markers: {} });
    expect(JSON.stringify(list)).not.toMatch(/SECRET|VERIFIER/);
  });

  it("a vault failure writes nothing and getTokens still never throws", async () => {
    const failing: TokenVault = {
      encrypt: async () => {
        throw new Error("encrypt failed");
      },
      decrypt: async () => {
        throw new Error("key store unavailable");
      },
      destroy: async () => {},
    };
    const db = await openTestDatabase({ vault: failing });
    await expect(db.connections.saveTokens("chirp", { accessToken: "SECRET-123" } as never)).rejects.toThrow("encrypt failed");
    expect(db.connections.get("chirp")).toBeNull();

    // A failure that is not a VaultError (for example the key store is briefly unavailable) is not proof the key is
    // gone: the bundle is kept and the state left alone.
    db.sql.run(
      `INSERT INTO connection(provider, state, tokens, updated_at) VALUES ('chirp', 'connected', '{"v":1,"iv":"x","ct":"y"}', 1)`,
    );
    await expect(db.connections.getTokens("chirp")).resolves.toBeNull();
    expect(db.sql.get("SELECT state, tokens FROM connection")).toEqual({ state: "connected", tokens: '{"v":1,"iv":"x","ct":"y"}' });
  });
});
