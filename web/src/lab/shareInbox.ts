/**
 * Web Share Target inbox. The service worker answers the manifest's `POST ./share-target` itself (it never reaches
 * GitHub Pages), keeps the shared text in Cache Storage, and redirects to the Amazon sign-in in setup
 * (`#/setup/connect?connect=amazon&share=1`), which reads it once. The lab reads the same inbox.
 */

export const SHARE_INBOX_CACHE = "dogear-share-inbox";
const INBOX_TTL_MS = 15 * 60 * 1000;
const MAX_SHARED_CHARS = 8192;

/** The inbox entry's key: `./__share-inbox` within the app's scope. */
export function shareInboxKey(scope: string): string {
  return new URL("./__share-inbox", scope).href;
}

/** True only for a POST to `share-target` inside `scope` (same origin). */
export function isShareTargetRequest(request: Request, scope: string): boolean {
  if (request.method !== "POST") return false;
  const target = new URL("./share-target", scope);
  const url = new URL(request.url);
  return url.origin === target.origin && url.pathname === target.pathname;
}

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/** Where a share lands: the Amazon sign-in sheet, told to read the inbox once. */
export const SHARE_REDIRECT = "./#/setup/connect?connect=amazon&share=1";

/** Stores `{ shared, at }` (shared = url || text || title) and answers a 303 to SHARE_REDIRECT. */
export async function handleShareTarget(
  request: Request,
  cacheStorage: CacheStorage,
  scope: string,
  now: number,
): Promise<Response> {
  let shared = "";
  try {
    const form = await request.formData();
    shared = (field(form, "url") || field(form, "text") || field(form, "title")).slice(0, MAX_SHARED_CHARS);
  } catch {
    // Not form data: store nothing useful; the sign-in sheet then waits for Continue or a paste as usual.
  }
  await sweepShareInbox(cacheStorage, now);
  const cache = await cacheStorage.open(SHARE_INBOX_CACHE);
  await cache.put(
    shareInboxKey(scope),
    new Response(JSON.stringify({ shared, at: now }), { headers: { "content-type": "application/json" } }),
  );
  return Response.redirect(new URL(SHARE_REDIRECT, scope).href, 303);
}

/** The app's scope as seen from the page (Vite's base, e.g. `/dog-ear-deals/`). */
function pageScope(): string {
  return new URL(import.meta.env.BASE_URL, location.origin).href;
}

/**
 * Takes the inbox entry: reads and deletes it. Returns null when there is none, it is stale, Cache Storage is missing,
 * or another reader took it first. Only the caller whose delete removed the entry gets the address, so two readers
 * racing (the share landing and the visibility check) never both submit the same single-use sign-in code.
 */
export async function readShareInbox(scope: string = pageScope()): Promise<string | null> {
  if (typeof caches === "undefined") return null;
  const cache = await caches.open(SHARE_INBOX_CACHE);
  const key = shareInboxKey(scope);
  const res = await cache.match(key);
  if (!res) return null;
  if (!(await cache.delete(key))) return null;
  try {
    const { shared, at } = (await res.json()) as { shared?: unknown; at?: unknown };
    if (typeof shared !== "string" || !shared || typeof at !== "number") return null;
    if (Date.now() - at > INBOX_TTL_MS) return null;
    return shared;
  } catch {
    return null;
  }
}

/**
 * Deletes inbox entries older than 15 minutes, or unreadable. The entry can hold an Amazon sign-in code, so it must not
 * linger when nothing reads it (setup never opened, the app failed to start). The service worker sweeps on activate and
 * on every share POST.
 */
export async function sweepShareInbox(cacheStorage: CacheStorage, now: number): Promise<void> {
  const cache = await cacheStorage.open(SHARE_INBOX_CACHE);
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    let at: unknown;
    try {
      at = res ? ((await res.json()) as { at?: unknown }).at : null;
    } catch {
      at = null;
    }
    if (typeof at !== "number" || now - at > INBOX_TTL_MS) await cache.delete(req);
  }
}

/** Removes any unread inbox entry (Forget everything). */
export async function clearShareInbox(): Promise<void> {
  if (typeof caches === "undefined") return;
  await caches.delete(SHARE_INBOX_CACHE);
}
