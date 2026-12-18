export interface KeyStore { load(): Promise<CryptoKey | null>; save(k: CryptoKey): Promise<void>; destroy(): Promise<void> }

export interface EncryptedBlob { v: 1; iv: string /* base64 */; ct: string /* base64 */ }

/**
 * AES-GCM 256; the key is generated non-extractable on first use. `context` names where the blob is stored, such as
 * `connection:<provider>:tokens`, and is bound to it as additional authenticated data: a blob decrypts only under the
 * context it was encrypted with, so one copied to another provider's row or field fails as decrypt_failed.
 */
export interface TokenVault {
  encrypt(value: unknown, context: string): Promise<EncryptedBlob>;
  decrypt<T>(blob: EncryptedBlob, context: string): Promise<T>;
  destroy(): Promise<void>;
}

export type VaultErrorCode = "decrypt_failed" | "bad_blob";

/**
 * A blob that cannot be opened. The message is fixed per code and no cause is attached, so neither the blob nor the
 * plaintext can reach a log through it.
 */
export class VaultError extends Error {
  readonly code: VaultErrorCode;
  constructor(code: VaultErrorCode) {
    super(code === "bad_blob" ? "token vault: malformed blob" : "token vault: decrypt failed");
    this.name = "VaultError";
    this.code = code;
  }
}

const KEY_DB = "dogear-keys";
const KEY_STORE = "keys";
const KEY_ID = "token-key-v1";
const IV_BYTES = 12;

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(KEY_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(KEY_STORE)) req.result.createObjectStore(KEY_STORE);
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error("key store: open failed"));
  });
}

async function withKeyStore<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openKeyDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(KEY_STORE, mode);
      const req = op(tx.objectStore(KEY_STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error ?? new Error("key store: transaction failed"));
      tx.onabort = () => reject(tx.error ?? new Error("key store: transaction aborted"));
    });
  } finally {
    db.close();
  }
}

/** IndexedDB "dogear-keys", store "keys", id "token-key-v1". */
export function indexedDbKeyStore(): KeyStore {
  return {
    async load() {
      // Structured clone keeps the CryptoKey itself, non-extractable; its bytes are never exposed.
      const v: unknown = await withKeyStore("readonly", (s) => s.get(KEY_ID));
      return v instanceof CryptoKey ? v : null;
    },
    async save(k) {
      await withKeyStore("readwrite", (s) => s.put(k, KEY_ID));
    },
    async destroy() {
      await withKeyStore("readwrite", (s) => s.delete(KEY_ID));
    },
  };
}

/** Tests. */
export function memoryKeyStore(): KeyStore {
  let key: CryptoKey | null = null;
  return {
    load: async () => key,
    save: async (k) => {
      key = k;
    },
    destroy: async () => {
      key = null;
    },
  };
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> | null {
  let s: string;
  try {
    s = atob(b64);
  } catch {
    return null;
  }
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function parseBlob(blob: unknown): { iv: Uint8Array<ArrayBuffer>; ct: Uint8Array<ArrayBuffer> } {
  if (typeof blob !== "object" || blob === null) throw new VaultError("bad_blob");
  const b = blob as Record<string, unknown>;
  if (b.v !== 1 || typeof b.iv !== "string" || typeof b.ct !== "string") throw new VaultError("bad_blob");
  const iv = fromBase64(b.iv);
  const ct = fromBase64(b.ct);
  if (!iv || iv.length !== IV_BYTES || !ct) throw new VaultError("bad_blob");
  return { iv, ct };
}

/**
 * Only a non-extractable AES-GCM 256 key that can encrypt and decrypt is used. Anything else found in the store (a
 * tampered or legacy key) counts as no key: a new one replaces it, so blobs made with it fail closed as decrypt_failed.
 */
function usableKey(k: CryptoKey): boolean {
  const algorithm = k.algorithm as Partial<AesKeyAlgorithm>;
  return k.type === "secret" && k.extractable === false && algorithm.name === "AES-GCM" && algorithm.length === 256
    && k.usages.includes("encrypt") && k.usages.includes("decrypt");
}

const aad = (context: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(context);

export function createTokenVault(store: KeyStore): TokenVault {
  let keyPromise: Promise<CryptoKey> | null = null;

  const setUpKey = async (): Promise<CryptoKey> => {
    const stored = await store.load();
    if (stored && usableKey(stored)) return stored;
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await store.save(key);
    return key;
  };

  /** One setup per vault; concurrent first calls share it. A failed setup is forgotten so a later call retries. */
  const getKey = (): Promise<CryptoKey> => {
    if (!keyPromise) {
      const p = setUpKey();
      keyPromise = p;
      p.catch(() => {
        if (keyPromise === p) keyPromise = null;
      });
    }
    return keyPromise;
  };

  return {
    async encrypt(value, context) {
      const key = await getKey();
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const json = JSON.stringify(value) as string | undefined;
      if (json === undefined) throw new TypeError("token vault: value is not JSON-serializable");
      const plain = new TextEncoder().encode(json);
      const ct = new Uint8Array(
        await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(context) }, key, plain),
      );
      return { v: 1, iv: toBase64(iv), ct: toBase64(ct) };
    },

    async decrypt<T>(blob: EncryptedBlob, context: string): Promise<T> {
      const { iv, ct } = parseBlob(blob);
      const key = await getKey();
      let plain: ArrayBuffer;
      try {
        plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: aad(context) }, key, ct);
      } catch {
        throw new VaultError("decrypt_failed");
      }
      try {
        return JSON.parse(new TextDecoder().decode(plain)) as T;
      } catch {
        throw new VaultError("decrypt_failed");
      }
    },

    async destroy() {
      await store.destroy();
      keyPromise = null;
    },
  };
}
