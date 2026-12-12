import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SHARE_INBOX_CACHE, handleShareTarget, isShareTargetRequest, readShareInbox, shareInboxKey, sweepShareInbox,
} from "./shareInbox";

const SCOPE = "https://example.test/dog-ear-deals/";

/** Minimal in-memory CacheStorage: enough for the inbox (open/match/put/delete). */
function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const open = vi.fn(async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name)!;
    const url = (k: string | Request) => (typeof k === "string" ? k : k.url);
    return {
      match: async (k: string | Request) => m.get(url(k))?.clone(),
      put: async (k: string | Request, r: Response) => void m.set(url(k), r),
      delete: async (k: string | Request) => m.delete(url(k)),
      keys: async () => [...m.keys()].map((k) => new Request(k)),
    } as unknown as Cache;
  });
  return { open, stores } as unknown as CacheStorage & { stores: Map<string, Map<string, Response>> };
}

function sharePost(fields: Record<string, string>, path = "share-target") {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return new Request(SCOPE + path, { method: "POST", body: form });
}

let caches: ReturnType<typeof fakeCaches>;
beforeEach(() => {
  caches = fakeCaches();
  vi.stubGlobal("caches", caches);
});
afterEach(() => vi.unstubAllGlobals());

describe("share inbox", () => {
  it("matches only a same-scope POST to share-target", () => {
    expect(isShareTargetRequest(sharePost({}), SCOPE)).toBe(true);
    expect(isShareTargetRequest(new Request(SCOPE + "share-target"), SCOPE)).toBe(false);
    expect(isShareTargetRequest(sharePost({}, "other"), SCOPE)).toBe(false);
    expect(isShareTargetRequest(new Request("https://proxy.test/share-target", { method: "POST" }), SCOPE)).toBe(false);
  });

  it("stores url || text || title and redirects 303 to the Amazon sign-in in setup", async () => {
    const res = await handleShareTarget(sharePost({ title: "T", text: "Page not found https://x" }), caches, SCOPE, 42);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(SCOPE + "#/setup/connect?connect=amazon&share=1");
    const stored = caches.stores.get(SHARE_INBOX_CACHE)!.get(shareInboxKey(SCOPE))!;
    expect(await stored.json()).toEqual({ shared: "Page not found https://x", at: 42 });
  });

  it("readShareInbox returns the shared text once and deletes it", async () => {
    await handleShareTarget(sharePost({ url: "https://www.amazon.com/ap/maplanding?a=1" }), caches, SCOPE, Date.now());
    expect(await readShareInbox(SCOPE)).toBe("https://www.amazon.com/ap/maplanding?a=1");
    expect(await readShareInbox(SCOPE)).toBeNull();
  });

  it("readShareInbox ignores entries older than 15 minutes", async () => {
    await handleShareTarget(sharePost({ url: "u" }), caches, SCOPE, Date.now() - 16 * 60 * 1000);
    expect(await readShareInbox(SCOPE)).toBeNull();
  });

  it("hands the address to exactly one of two readers racing for it", async () => {
    await handleShareTarget(sharePost({ url: "https://www.amazon.com/ap/maplanding?code=1" }), caches, SCOPE, Date.now());
    const got = await Promise.all([readShareInbox(SCOPE), readShareInbox(SCOPE), readShareInbox(SCOPE)]);
    expect(got.filter((g) => g !== null)).toEqual(["https://www.amazon.com/ap/maplanding?code=1"]);
  });

  it("sweeps entries older than 15 minutes, and keeps fresh ones", async () => {
    const now = Date.now();
    await handleShareTarget(sharePost({ url: "old" }), caches, SCOPE, now - 16 * 60 * 1000);
    await sweepShareInbox(caches, now);
    expect(caches.stores.get(SHARE_INBOX_CACHE)!.size).toBe(0);
    await handleShareTarget(sharePost({ url: "fresh" }), caches, SCOPE, now);
    await sweepShareInbox(caches, now + 60_000);
    expect(caches.stores.get(SHARE_INBOX_CACHE)!.size).toBe(1);
    // Unreadable entries go too.
    await caches.stores.get(SHARE_INBOX_CACHE)!.set("https://example.test/dog-ear-deals/other", new Response("junk"));
    await sweepShareInbox(caches, now);
    expect([...caches.stores.get(SHARE_INBOX_CACHE)!.keys()]).toEqual([shareInboxKey(SCOPE)]);
  });

  it("sweeps stale entries on every share POST", async () => {
    const now = Date.now();
    const stale = "https://example.test/dog-ear-deals/__old";
    const store = new Map<string, Response>([[stale, new Response(JSON.stringify({ shared: "x", at: now - 20 * 60 * 1000 }))]]);
    caches.stores.set(SHARE_INBOX_CACHE, store);
    await handleShareTarget(sharePost({ url: "new" }), caches, SCOPE, now);
    expect([...store.keys()]).toEqual([shareInboxKey(SCOPE)]);
  });
});
