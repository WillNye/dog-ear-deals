/**
 * The engine worker's deps (contract §4), kept apart from `worker.ts` so they can be tested: `worker.ts` serves the
 * engine as soon as it is imported.
 */
import {
  createTokenVault, DbOpenError, indexedDbKeyStore, memoryKeyStore, openDatabase, type Database, type DbOpenStage,
  type TokenVault,
} from "../db";
import type { FxResponse, StreamLine } from "../schema/generated";
import type { FakeRoute } from "../transport/fakeTransport";
import { ProxyTransport, type Transport } from "../transport/proxyTransport";
import { SessionManager } from "../transport/session";
import type { EngineDeps } from "./engine";
import { anySignal } from "./signals";

export type OpenDatabase = (o: { driver: "opfs" | "memory"; vault: TokenVault }) => Promise<Database>;

const defaultVault = (kind: "persistent" | "memory"): TokenVault =>
  createTokenVault(kind === "persistent" ? indexedDbKeyStore() : memoryKeyStore());

/** SQLite's primary result codes that mean the storage itself couldn't be reached: SQLITE_PERM (3), SQLITE_NOMEM (7),
 *  SQLITE_IOERR (10) and SQLITE_CANTOPEN (14). */
const STORAGE_ACCESS_CODES = new Set([3, 7, 10, 14]);
const DAMAGED_TEXT = /SQLITE_(CORRUPT|NOTADB)|database disk image is malformed|file is not a database/i;

/**
 * Whether a failed open reached the saved database and found it unusable: SQLite answered with a result code other than
 * a storage-access one (a damaged file, SQLITE_CORRUPT or SQLITE_NOTADB; a migration that hit a constraint or a bad
 * statement; a full disk; a read-only file), or the message names a damaged file. sqlite-wasm's SQLite3Error carries
 * `resultCode`; an extended code keeps the primary one in its low byte. A browser refusing storage reaches here as a
 * DOMException or a plain Error, never with a result code.
 */
function unusable(e: DbOpenError): boolean {
  let cur: unknown = e.cause;
  for (let depth = 0; cur instanceof Error && depth < 5; depth++) {
    const rc = (cur as { resultCode?: unknown }).resultCode;
    if (typeof rc === "number" && !STORAGE_ACCESS_CODES.has(rc & 0xff)) return true;
    if (DAMAGED_TEXT.test(cur.message)) return true;
    cur = cur.cause;
  }
  return false;
}

/**
 * Whether a failed OPFS open must be reported instead of falling back to memory: the saved database is there but
 * can't be used, so an empty memory database would stand in for it. That is any failure after the file opened
 * (`openDatabase` tags it `stage: "after_open"`), another tab holding it (`locked`), a newer version's schema
 * (`newer_schema`), or a file SQLite reached while opening and couldn't use (damaged). Anything else means this browser's storage couldn't be reached (no OPFS, a private window, a
 * browser's own refusal this code doesn't know), and memory is the honest choice.
 */
function mustReport(e: unknown): boolean {
  if (!(e instanceof DbOpenError)) return true;
  // Any failure once the file opened (a migration or set-up over the saved database), whatever its code or cause.
  if ((e as DbOpenError & { stage?: DbOpenStage }).stage === "after_open") return true;
  return e.code === "locked" || e.code === "newer_schema" || (e.code === "failed" && unusable(e));
}

/** Waits between tries at a locked database: about 1.5 s over 3 tries, enough for a reloaded page's old worker to
 *  let its access handles go. */
const LOCK_RETRY_MS: readonly number[] = [500, 1000];

/**
 * OPFS, falling back to memory when this browser's storage can't be reached (decision 13; ruling, Task 28 fix
 * round 1). `status().driver` says which, and the app tells the user their data isn't being kept. A locked database is
 * retried briefly first (a reload can find the old page still holding it). Then a locked, newer or damaged database
 * rejects with its DbOpenError, so the engine reports it instead of showing an empty database in place of the saved one.
 *
 * The fallback keeps its key in memory too: its rows die with the page, so a stored key gains nothing, and Delete all
 * in a fallback tab must not destroy the key another tab's OPFS sign-ins are locked with.
 */
export async function openWithFallback(
  o: { open?: OpenDatabase; vault?: (kind: "persistent" | "memory") => TokenVault; sleep?: (ms: number) => Promise<void> } = {},
): Promise<Database> {
  const open = o.open ?? openDatabase;
  const vault = o.vault ?? defaultVault;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await open({ driver: "opfs", vault: vault("persistent") });
    } catch (e) {
      const locked = e instanceof DbOpenError && e.code === "locked";
      if (locked && attempt < LOCK_RETRY_MS.length) {
        await sleep(LOCK_RETRY_MS[attempt]);
        continue;
      }
      if (mustReport(e)) throw e;
      return open({ driver: "memory", vault: vault("memory") });
    }
  }
}

/** Resolves after `ms`, or at once when `signal` aborts. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** The longest the exchange-rate request may take before the check goes on with the stored rates. */
export const FX_FETCH_TIMEOUT_MS = 15_000;

/** No proxy configured (a CI build): every op ends at once with a non-retryable `upstream_error`. */
export const noProxyTransport: Transport = {
  async *op(): AsyncGenerator<StreamLine> {
    yield { type: "error", code: "upstream_error", message: "upstream_error", retryable: false };
  },
};

/** The production deps over `proxyUrl` (VITE_PROXY_URL; empty when the build has none). */
export function productionDeps(o: {
  proxyUrl: string; siteVersion: string; fetch?: typeof fetch; openDb?: () => Promise<Database>;
}): EngineDeps {
  const { proxyUrl } = o;
  const request = o.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  return {
    openDb: o.openDb ?? (() => openWithFallback()),
    transport: (getTurnstileToken) =>
      proxyUrl
        ? new ProxyTransport({ proxyUrl, sessions: new SessionManager({ proxyUrl, getTurnstileToken }) })
        : noProxyTransport,
    fetchFx: async (signal?: AbortSignal): Promise<FxResponse> => {
      // Without a proxy there is nothing to ask: no request goes to the site's own origin.
      if (!proxyUrl) throw new Error("proxy_unavailable");
      // The job's cancel ends it, and so does FX_FETCH_TIMEOUT_MS: a check never stalls on the rates.
      const timeout = AbortSignal.timeout(FX_FETCH_TIMEOUT_MS);
      const res = await request(`${proxyUrl}/v1/fx`, { signal: signal ? anySignal([signal, timeout]) : timeout });
      if (!res.ok) throw new Error(`fx_http_${res.status}`);
      return (await res.json()) as FxResponse;
    },
    // A no-cors request resolves (opaque) for any HTTP answer, even a WAF 403 that has no CORS headers, and rejects only
    // when nothing answered. `signal` is guardRelay's: it carries the probe's timeout and the job's cancel.
    probeRelay: async (signal: AbortSignal): Promise<boolean> => {
      if (!proxyUrl) return false;
      try {
        await request(`${proxyUrl}/v1/fx`, { mode: "no-cors", cache: "no-store", credentials: "omit", signal });
        return true;
      } catch {
        return false;
      }
    },
    now: Date.now,
    sleep: abortableSleep,
    siteVersion: o.siteVersion,
  };
}

/** What the e2e deps need from `transport/fakeScenarios` and `transport/fakeTransport`. */
export interface E2eFakes {
  E2E_FX: FxResponse;
  SCENARIO_NAMES: readonly string[];
  scenarios: Readonly<Record<string, Record<string, FakeRoute>>>;
  FakeTransport: new (routes: Record<string, FakeRoute>) => Transport;
}

const loadFakes = (): Promise<E2eFakes> =>
  Promise.all([import("../transport/fakeScenarios"), import("../transport/fakeTransport")]).then(
    ([{ E2E_FX, SCENARIO_NAMES, scenarios }, { FakeTransport }]) => ({ E2E_FX, SCENARIO_NAMES, scenarios, FakeTransport }),
  );

/** The scenario a worker named `dogear-engine:<scenario>` runs (decision 8); `happy` when missing or unknown. */
export function scenarioFor(workerName: string, known: readonly string[]): string {
  const asked = workerName.split(":")[1];
  return asked !== undefined && known.includes(asked) ? asked : "happy";
}

/**
 * The e2e deps (`vite build --mode e2e`): FakeTransport with the worker name's scenario, and the fixed E2E rates.
 *
 * The fakes load on first use, so the engine is served at once: `worker.ts` has no top-level await, because messages
 * that reach a worker before its listener is attached are lost. Only reachable under `__DOGEAR_E2E__`, so production
 * builds drop it and the fakes.
 */
export function e2eDeps(base: EngineDeps, workerName: string, load: () => Promise<E2eFakes> = loadFakes): EngineDeps {
  let fakes: Promise<{ transport: Transport; fx: FxResponse }> | null = null;
  const ready = () =>
    (fakes ??= load().then((f) => ({
      transport: new f.FakeTransport(f.scenarios[scenarioFor(workerName, f.SCENARIO_NAMES)]),
      fx: f.E2E_FX,
    })));
  const transport: Transport = {
    async *op(req, opts) {
      yield* (await ready()).transport.op(req, opts);
    },
  };
  return { ...base, transport: () => transport, fetchFx: async () => (await ready()).fx };
}
