// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { VaultError, createTokenVault, indexedDbKeyStore, memoryKeyStore, type EncryptedBlob, type KeyStore } from "./vault";

/** The additional data every test blob is bound to. */
const CTX = "connection:chirp:tokens";

async function vaultError(p: Promise<unknown>): Promise<VaultError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(VaultError);
    return e as VaultError;
  }
  throw new Error("expected a VaultError");
}

describe("TokenVault", () => {
  it("round-trips objects, strings and numbers", async () => {
    const vault = createTokenVault(memoryKeyStore());
    const obj = { accessToken: "SECRET-123", nested: { list: [1, "two", null], flag: true } };
    const blob = await vault.encrypt(obj, CTX);
    expect(blob.v).toBe(1);
    expect(typeof blob.iv).toBe("string");
    expect(typeof blob.ct).toBe("string");
    expect(JSON.stringify(blob)).not.toContain("SECRET-123");
    expect(await vault.decrypt(blob, CTX)).toEqual(obj);
    expect(await vault.decrypt(await vault.encrypt("plain string", CTX), CTX)).toBe("plain string");
    expect(await vault.decrypt(await vault.encrypt(42, CTX), CTX)).toBe(42);
    await expect(vault.encrypt(undefined, CTX)).rejects.toThrow(TypeError);
  });

  it("uses a fresh IV per encryption", async () => {
    const vault = createTokenVault(memoryKeyStore());
    const a = await vault.encrypt({ token: "same" }, CTX);
    const b = await vault.encrypt({ token: "same" }, CTX);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ct).not.toBe(b.ct);
    expect(atob(a.iv)).toHaveLength(12);
  });

  it("keeps the key non-extractable", async () => {
    const store = memoryKeyStore();
    await createTokenVault(store).encrypt({ a: 1 }, CTX);
    const key = (await store.load())!;
    expect(key.extractable).toBe(false);
    expect(key.algorithm).toMatchObject({ name: "AES-GCM", length: 256 });
    await expect(crypto.subtle.exportKey("raw", key)).rejects.toThrow();
  });

  it("generates one key for concurrent first calls", async () => {
    const store = memoryKeyStore();
    const save = vi.spyOn(store, "save");
    const generate = vi.spyOn(crypto.subtle, "generateKey");
    try {
      const vault = createTokenVault(store);
      const blobs = await Promise.all([vault.encrypt(1, CTX), vault.encrypt(2, CTX), vault.encrypt(3, CTX)]);
      expect(save).toHaveBeenCalledTimes(1);
      expect(generate).toHaveBeenCalledTimes(1);
      expect(await Promise.all(blobs.map((b) => vault.decrypt(b, CTX)))).toEqual([1, 2, 3]);
      await vault.encrypt(4, CTX);
      expect(save).toHaveBeenCalledTimes(1);
    } finally {
      generate.mockRestore();
    }
  });

  it("a new vault on the same store decrypts earlier blobs", async () => {
    const store = memoryKeyStore();
    const blob = await createTokenVault(store).encrypt({ refreshToken: "r-1" }, CTX);
    const save = vi.spyOn(store, "save");
    const reloaded = createTokenVault(store);
    expect(await reloaded.decrypt(blob, CTX)).toEqual({ refreshToken: "r-1" });
    expect(save).not.toHaveBeenCalled();
  });

  it("rejects tampered ciphertext with decrypt_failed", async () => {
    const vault = createTokenVault(memoryKeyStore());
    const blob = await vault.encrypt({ accessToken: "SECRET-123" }, CTX);
    const bytes = Uint8Array.from(atob(blob.ct), (c) => c.charCodeAt(0));
    bytes[0] ^= 0xff;
    const tampered: EncryptedBlob = { ...blob, ct: btoa(String.fromCharCode(...bytes)) };
    const err = await vaultError(vault.decrypt(tampered, CTX));
    expect(err.code).toBe("decrypt_failed");
    expect(err.message).not.toContain(tampered.ct);
    expect(err.message).not.toContain(tampered.iv);
    expect(JSON.stringify(err)).not.toContain(tampered.ct);
    expect(err.cause).toBeUndefined();

    // a blob from another key fails the same way
    const foreign = await createTokenVault(memoryKeyStore()).encrypt({ accessToken: "x" }, CTX);
    expect((await vaultError(vault.decrypt(foreign, CTX))).code).toBe("decrypt_failed");
  });

  it("rejects malformed blobs with bad_blob", async () => {
    const vault = createTokenVault(memoryKeyStore());
    const good = await vault.encrypt("x", CTX);
    const bad: unknown[] = [
      null,
      undefined,
      "a string",
      42,
      [],
      {},
      { ...good, v: 2 },
      { v: 1, iv: good.iv },
      { v: 1, ct: good.ct },
      { v: 1, iv: 7, ct: good.ct },
      { v: 1, iv: good.iv, ct: null },
      { v: 1, iv: "not base64!!", ct: good.ct },
      { v: 1, iv: btoa("short"), ct: good.ct },
    ];
    for (const b of bad) {
      const err = await vaultError(vault.decrypt(b as EncryptedBlob, CTX));
      expect(err.code).toBe("bad_blob");
      expect(err.message).not.toContain(good.ct);
    }
  });

  it("cannot decrypt after destroy", async () => {
    const store = memoryKeyStore();
    const vault = createTokenVault(store);
    const old = await vault.encrypt({ accessToken: "a" }, CTX);
    const oldKey = await store.load();
    await vault.destroy();
    expect(await store.load()).toBeNull();
    expect((await vaultError(vault.decrypt(old, CTX))).code).toBe("decrypt_failed");

    const fresh = await vault.encrypt({ accessToken: "b" }, CTX);
    const newKey = await store.load();
    expect(newKey).not.toBeNull();
    expect(newKey).not.toBe(oldKey);
    expect(await vault.decrypt(fresh, CTX)).toEqual({ accessToken: "b" });
    expect((await vaultError(createTokenVault(store).decrypt(old, CTX))).code).toBe("decrypt_failed");
  });

  it("retries key setup after the key store fails", async () => {
    const store = memoryKeyStore();
    const save = vi.spyOn(store, "save").mockRejectedValueOnce(new Error("quota"));
    const vault = createTokenVault(store);
    await expect(vault.encrypt(1, CTX)).rejects.toThrow("quota");
    const blob = await vault.encrypt(2, CTX);
    expect(save).toHaveBeenCalledTimes(2);
    expect(await createTokenVault(store).decrypt(blob, CTX)).toBe(2);
  });

  it("binds each blob to its context: a blob moved to another provider or field does not decrypt", async () => {
    const vault = createTokenVault(memoryKeyStore());
    const blob = await vault.encrypt({ accessToken: "SECRET-123" }, "connection:chirp:tokens");
    expect(await vault.decrypt(blob, "connection:chirp:tokens")).toEqual({ accessToken: "SECRET-123" });
    for (const other of ["connection:librofm:tokens", "connection:chirp:pending", ""]) {
      expect((await vaultError(vault.decrypt(blob, other))).code).toBe("decrypt_failed");
    }
  });

  it("replaces a stored key that is extractable or not an AES-GCM 256 encrypt and decrypt key", async () => {
    const bad: CryptoKey[] = [
      await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]),
      await crypto.subtle.generateKey({ name: "AES-GCM", length: 128 }, false, ["encrypt", "decrypt"]),
      await crypto.subtle.generateKey({ name: "AES-CBC", length: 256 }, false, ["encrypt", "decrypt"]),
      await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt"]),
    ];
    for (const key of bad) {
      const store = memoryKeyStore();
      await store.save(key);
      const vault = createTokenVault(store);
      const blob = await vault.encrypt({ accessToken: "a" }, CTX);
      const replaced = (await store.load())!;
      expect(replaced).not.toBe(key);
      expect(replaced.extractable).toBe(false);
      expect(replaced.algorithm).toMatchObject({ name: "AES-GCM", length: 256 });
      expect(await createTokenVault(store).decrypt(blob, CTX)).toEqual({ accessToken: "a" });
    }
  });

  it("fails closed on an extractable stored key: blobs made with it no longer decrypt", async () => {
    const leaked = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(
      await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(CTX) }, leaked,
        new TextEncoder().encode('{"accessToken":"a"}')),
    );
    const blob: EncryptedBlob = { v: 1, iv: btoa(String.fromCharCode(...iv)), ct: btoa(String.fromCharCode(...ct)) };
    const store = memoryKeyStore();
    await store.save(leaked);
    expect((await vaultError(createTokenVault(store).decrypt(blob, CTX))).code).toBe("decrypt_failed");
    expect((await store.load())!.extractable).toBe(false);
  });
});

/**
 * A narrow stand-in for the IndexedDB API that indexedDbKeyStore uses: open with an upgrade, one object store, and
 * get, put and delete in a transaction that completes on a later task. Values are kept with structuredClone, as the
 * browser does. It records the names it was given, so the test can check the store's contract.
 */
function fakeIndexedDb() {
  const databases = new Map<string, Map<string, Map<IDBValidKey, unknown>>>();
  const seen = { names: new Set<string>(), stores: new Set<string>(), keys: new Set<IDBValidKey>(), opens: 0, closes: 0 };
  const later = (f: () => void) => setTimeout(f, 0);
  const request = <T>(result: () => T) => {
    const req = { result: undefined as T | undefined, error: null, onsuccess: null as (() => void) | null };
    return { req, settle: () => (req.result = result()) };
  };
  const factory = {
    open(name: string, version: number) {
      seen.names.add(name);
      seen.opens++;
      const fresh = !databases.has(name);
      if (fresh) databases.set(name, new Map());
      const stores = databases.get(name)!;
      const db = {
        version,
        objectStoreNames: { contains: (s: string) => stores.has(s) },
        createObjectStore: (s: string) => {
          seen.stores.add(s);
          stores.set(s, new Map());
        },
        onversionchange: null as (() => void) | null,
        close: () => void seen.closes++,
        transaction(storeName: string) {
          seen.stores.add(storeName);
          const store = stores.get(storeName);
          if (!store) throw new Error("NotFoundError");
          const pending: (() => void)[] = [];
          const tx = {
            error: null,
            oncomplete: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onabort: null as (() => void) | null,
            objectStore: () => ({
              get: (k: IDBValidKey) => {
                seen.keys.add(k);
                const r = request(() => (store.has(k) ? structuredClone(store.get(k)) : undefined));
                pending.push(r.settle);
                return r.req;
              },
              put: (v: unknown, k: IDBValidKey) => {
                seen.keys.add(k);
                const r = request(() => (store.set(k, structuredClone(v)), k));
                pending.push(r.settle);
                return r.req;
              },
              delete: (k: IDBValidKey) => {
                seen.keys.add(k);
                const r = request(() => void store.delete(k));
                pending.push(r.settle);
                return r.req;
              },
            }),
          };
          later(() => {
            for (const p of pending) p();
            tx.oncomplete?.();
          });
          return tx;
        },
      };
      const req = {
        result: db,
        error: null,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
      };
      later(() => {
        if (fresh) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
  return { factory, seen, databases };
}

describe("indexedDbKeyStore", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the key in dogear-keys / keys / token-key-v1 across reloads, and destroy removes it", async () => {
    const idb = fakeIndexedDb();
    vi.stubGlobal("indexedDB", idb.factory);
    const store: KeyStore = indexedDbKeyStore();
    expect(await store.load()).toBeNull();

    const blob = await createTokenVault(store).encrypt({ refreshToken: "r-1" }, CTX);
    expect([...idb.seen.names]).toEqual(["dogear-keys"]);
    expect([...idb.seen.stores]).toEqual(["keys"]);
    expect([...idb.seen.keys]).toEqual(["token-key-v1"]);
    const stored = await store.load();
    expect(stored).toBeInstanceOf(CryptoKey);
    expect(stored!.extractable).toBe(false);

    // A reload: a new store and vault over the same IndexedDB decrypt what the first one wrote.
    expect(await createTokenVault(indexedDbKeyStore()).decrypt(blob, CTX)).toEqual({ refreshToken: "r-1" });

    await createTokenVault(indexedDbKeyStore()).destroy();
    expect(await store.load()).toBeNull();
    expect(idb.databases.get("dogear-keys")!.get("keys")!.size).toBe(0);
    expect((await vaultError(createTokenVault(indexedDbKeyStore()).decrypt(blob, CTX))).code).toBe("decrypt_failed");
    // Every open is closed again, so a version change elsewhere is never blocked.
    expect(idb.seen.closes).toBe(idb.seen.opens);
  });

  it("reads anything but a CryptoKey under the id as no key", async () => {
    const idb = fakeIndexedDb();
    vi.stubGlobal("indexedDB", idb.factory);
    const store = indexedDbKeyStore();
    await store.destroy(); // creates the database and store
    idb.databases.get("dogear-keys")!.get("keys")!.set("token-key-v1", { raw: "not a key" });
    expect(await store.load()).toBeNull();
  });
});
