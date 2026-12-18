// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { KINDLE_PACING, RESUME_WINDOW_MS, RETAILER_FORMAT } from "../core";
import type { RetailerCode } from "../core";
import { openTestDatabase, T0 as DB_T0, type TestDatabase } from "../db/testing/testDb";
import { scenarios } from "../transport/fakeScenarios";
import { FAKE_SECRETS, FAKE_TOKENS, FAKE_WRONG_PASSWORD, line, type FakeRoute } from "../transport/fakeTransport";
import { ProxyTransport, RELAY_UNREACHABLE } from "../transport/proxyTransport";
import { SessionManager } from "../transport/session";
import type { EngineEvent, JobSnapshot } from "./api";
import type { BookArg } from "./ops/catalog";
import { createEngine } from "./engine";
import { fixedClock, seedTbr } from "./testing/fakes";
import { createTestEngine } from "./testing/testEngine";

/**
 * Scenario integration: the real engine (createEngine) over FakeTransport and an in-memory database, end to end.
 * Behaviour here exists only when every piece runs together: the scheduler, the pipeline, the job events, resume and
 * the services' logging.
 */

const tracked: RetailerCode[] = ["audible", "kindle", "chirp", "librofm", "kobo_ebook", "kobo_audiobook"];

async function engineWith(routes: Record<string, FakeRoute>, o: { db?: TestDatabase; now?: () => number } = {}) {
  const db = o.db ?? await openTestDatabase({ now: o.now, settings: { trackedRetailers: tracked } });
  if (!o.db) {
    for (const p of ["amazon", "librofm", "kobo"] as const) await db.connections.saveTokens(p, FAKE_TOKENS[p]);
    seedTbr(db, [
      { title: "The Lantern Keeper", authors: "Mara Quill" },
      { title: "Salt Road", authors: "Ines Varga" },
      { title: "Paper Tide", authors: "Ola Brandt" },
    ]);
  }
  return watch({ ...(await createTestEngine({ db, routes, now: o.now })), db });
}

const ACTIVE: readonly JobSnapshot["status"][] = ["running", "resuming", "cancelling"];

/** The job's terminal snapshot, once it has been sent. */
const lastJob = (events: EngineEvent[]): Promise<JobSnapshot> =>
  vi.waitFor(() => {
    const j = events.filter((e) => e.type === "job").at(-1);
    if (j?.type !== "job" || ACTIVE.includes(j.job.status)) throw new Error("running");
    return j.job;
  }, { timeout: 10_000 });

/**
 * Every scenario runs with the console watched. Global constraint: the engine logs nothing but
 * `console.error({ op, code })`, and never a token, password, CSV contents or item payload. So after each test every
 * call to any console method must be exactly one `{ op, code }` object of strings, and no scanned secret may appear in
 * the calls or in any event sent to the UI.
 */
const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug", "trace", "dir", "dirxml", "table", "group", "groupCollapsed"] as const;
let consoleSpies: MockInstance[] = [];
/** Secrets a test adds to FAKE_SECRETS (a sign-in's own credentials, a PKCE verifier read back from the database). */
let extraSecrets: string[] = [];
let watchedEvents: EngineEvent[][] = [];
/** Registers a test's events for the secret scan. */
const watch = <T extends { events: EngineEvent[] }>(e: T): T => {
  watchedEvents.push(e.events);
  return e;
};

beforeEach(() => {
  consoleSpies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
  extraSecrets = [];
  watchedEvents = [];
});

afterEach(() => {
  try {
    const calls = consoleSpies.flatMap((s) => s.mock.calls as unknown[][]);
    for (const args of calls) {
      expect(args).toHaveLength(1);
      const [entry] = args;
      expect(entry).toEqual({ op: expect.any(String), code: expect.any(String) });
    }
    const logged = JSON.stringify(calls);
    const sent = JSON.stringify(watchedEvents);
    for (const secret of [...FAKE_SECRETS, ...extraSecrets]) {
      expect(logged).not.toContain(secret);
      expect(sent).not.toContain(secret);
    }
    expect(sent).not.toMatch(/fake-secret/);
  } finally {
    vi.restoreAllMocks();
  }
});

describe("engine scenarios", () => {
  it("happy: succeeds, emits deals, stores markers and library syncs", async () => {
    const { api, db, events } = await engineWith(scenarios.happy);
    expect(await api.startCheck({ skip: [] })).toMatchObject({ ok: true });
    const job = await lastJob(events);
    expect(job.status).toBe("succeeded");
    expect(events.some((e) => e.type === "deal")).toBe(true);
    expect(db.connections.get("kobo")?.markers.koboSyncToken).toBe("kobo-sync-1");
    // Every connected store's library synced; Chirp is tracked without a sign-in, so it has no library to sync.
    const syncs = db.owned.syncStatus().filter((s) => tracked.includes(s.retailer));
    expect(syncs.filter((s) => s.lastAttemptOk === true).map((s) => s.retailer).sort())
      .toEqual(tracked.filter((r) => r !== "chirp").sort());
    expect(syncs.find((s) => s.retailer === "chirp")?.lastAttemptAt ?? null).toBeNull();
    const deals = await api.deals({ mode: "latest", sort: "discount", dir: "desc", window: { offset: 0, limit: 50 } });
    expect(deals.items.length).toBeGreaterThan(0);
  });

  it("throttledKindle: succeeds, Kindle partial or failed, one kindle_throttled warning, no calls after give-up", async () => {
    const { api, transport, events } = await engineWith(scenarios.throttledKindle);
    await api.startCheck({ skip: [] });
    const job = await lastJob(events);
    expect(job.status).toBe("succeeded");
    expect(job.summary?.retailers.kindle?.status).toMatch(/partial|failed/);
    expect(job.summary?.warnings.filter((w) => w.code === "kindle_throttled")).toHaveLength(1);
    expect(transport.calls.filter((c) => c.req.op === "kindle.price").length).toBeLessThanOrEqual(KINDLE_PACING.attempts);
  });

  it("authExpired: Kobo fails and is marked expired; the run still succeeds", async () => {
    const { api, db, events } = await engineWith(scenarios.authExpired);
    await api.startCheck({ skip: [] });
    const job = await lastJob(events);
    expect(job.status).toBe("succeeded");
    expect(job.summary?.retailers.kobo_ebook?.status).toBe("failed");
    expect(db.connections.get("kobo")?.state).toBe("expired");
    expect(job.summary?.warnings.map((w) => w.code)).toContain("auth_expired");
  });

  it("a Kobo sign-in made while a refused Kobo request was out: no reconnect warning, and Kobo stays connected", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let libraryOut = false;
    const { api, db, events } = await engineWith({
      ...scenarios.happy,
      // The first request (with the old sign-in) is refused; a retry with the new sign-in reads the library.
      "kobo.library": async (req, callIndex) => {
        if (callIndex > 0) return scenarios.happy["kobo.library"](req, callIndex);
        libraryOut = true;
        await held;
        return [line.error("auth_expired")];
      },
    });
    expect(await api.startCheck({ skip: [] })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(libraryOut).toBe(true));
    // The user pairs Kobo again while the old request is still out.
    expect(await api.koboBegin()).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(events).toContainEqual({ type: "signin", provider: "kobo", state: "connected", message: null }));
    release();
    const job = await lastJob(events);
    // The run and the connection agree: Kobo is connected, so nothing asks to reconnect it.
    expect(db.connections.get("kobo")?.state).toBe("connected");
    expect(job.summary?.warnings.map((w) => w.code)).not.toContain("auth_expired");
    expect(job.summary?.retailers.kobo_ebook?.error?.code ?? null).not.toBe("auth_expired");
    expect(job.status).toBe("succeeded");
  });

  it("midRunDrop: resumes from the checkpoint without duplicate observations", async () => {
    const { api, db, transport, events } = await engineWith(scenarios.midRunDrop);
    await api.startCheck({ skip: [] });
    await lastJob(events);
    expect(transport.calls.filter((c) => c.req.op === "audible.search").map((c) => c.req.cursor ?? null)).toEqual([null, "drop-1"]);
    const run = db.runs.lastSucceeded();
    expect(run).not.toBeNull();
    // The replayed half of the stream wrote nothing twice: one observation per Audible book at most.
    const audible = db.sql.all<{ n: number; distinctBooks: number }>(
      `SELECT count(*) AS n, count(DISTINCT title || char(31) || authors || char(31) || format) AS distinctBooks
       FROM price_observation WHERE run_id = ? AND retailer = 'audible'`, [run?.id ?? -1])[0];
    expect(audible.n).toBeGreaterThan(0);
    expect(audible.n).toBe(audible.distinctBooks);
    const eligible = db.tbr.list({ includeInternal: false }).filter((b) => b.format === "any" || b.format === RETAILER_FORMAT.audible);
    expect(audible.n).toBeLessThanOrEqual(eligible.length);
  });

  it("bigLibrary2000: stores 2,000 Kindle books with throttled job events", async () => {
    const { api, db, events } = await engineWith(scenarios.bigLibrary2000);
    await api.startCheck({ skip: [] });
    await lastJob(events);
    expect(db.owned.listFor(["kindle"])).toHaveLength(2000);
    expect(events.filter((e) => e.type === "job").length).toBeLessThan(200); // coalesced, not one per item
  });

  it("a reload within the window resumes the run from the saved cursor", async () => {
    const clock = fixedClock();
    const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db, Array.from({ length: 3 }, (_, i) => ({ title: `Book ${i}`, authors: "X" })), clock.now());
    const first = watch(await createTestEngine({
      db, now: clock.now, routes: {
        ...scenarios.happy,
        "chirp.search": (r) => {
          const book = (r.args?.books as BookArg[])[0];
          return [
            line.item({
              key: book.key, retailer: "chirp", format: RETAILER_FORMAT.chirp, status: "unknown", reason: "not_found",
              currency: null, listPrice: null, currentPrice: null, altPrice: null, plusCatalog: null, productUrl: null,
              imageUrl: null,
            }),
            line.checkpoint("c-chirp-1"),
            { hang: true },
          ];
        },
      },
    }));
    await first.api.startCheck({ skip: [] });
    await vi.waitFor(() => expect(db.runs.running()?.resume ?? "").toContain("c-chirp-1"));

    // The page reloads inside the window: the second engine resumes the run from the saved cursor.
    clock.advance(RESUME_WINDOW_MS - 1);
    const second = watch(await createTestEngine({ db, now: clock.now }));
    await vi.waitFor(() =>
      expect(second.transport.calls.find((c) => c.req.op === "chirp.search")?.req.cursor).toBe("c-chirp-1"));
    expect((await lastJob(second.events)).status).toBe("succeeded");
    await first.api.cancelJob();
  });

  it("a reload after the window cancels the run as interrupted and starts nothing", async () => {
    const clock = fixedClock();
    const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: ["chirp"] } });
    seedTbr(db, [{ title: "Book", authors: "X" }], clock.now());
    const first = watch(await createTestEngine({
      db, now: clock.now, routes: { ...scenarios.happy, "chirp.search": () => [line.checkpoint("c-1"), { hang: true }] },
    }));
    await first.api.startCheck({ skip: [] });
    await vi.waitFor(() => expect(db.runs.running()?.resume ?? "").toContain("c-1"));
    const runId = db.runs.running()?.id;

    clock.advance(RESUME_WINDOW_MS + 1);
    const second = watch(await createTestEngine({ db, now: clock.now }));
    expect(db.runs.get(runId as number)).toMatchObject({ status: "cancelled", error: "interrupted" });
    expect(await second.api.getJob()).toBeNull();
    expect(second.transport.calls).toHaveLength(0);
    await first.api.cancelJob();
  });

  it("never logs a secret: every sign-in flow, a failed one included, then a check with a failing store", async () => {
    // The scan in afterEach covers these too; each credential carries the "fake-secret" mark.
    const chirpEmail = "fake-secret-chirp-reader@example.com", libroUser = "fake-secret-libro-reader";
    extraSecrets.push(chirpEmail, libroUser, FAKE_WRONG_PASSWORD);
    const { api, db, events } = await engineWith({ ...scenarios.happy, "audible.search": () => [line.error("upstream_error", true)] });
    expect(await api.signInChirp({ email: chirpEmail, password: "fake-secret-password" })).toMatchObject({ ok: true });
    expect(await api.signInLibro({ username: libroUser, password: FAKE_WRONG_PASSWORD })).toMatchObject({ ok: false, error: "bad_credentials" });
    // A failed sign-in attempt leaves the working Libro.fm connection as it was.
    expect(db.connections.get("librofm")?.state).toBe("connected");

    // Amazon: the PKCE verifier, device serial and auth code are secrets too.
    await api.amazonBegin();
    const pending = await db.connections.getPending("amazon", DB_T0) as { codeVerifier: string; serial: string } | null;
    expect(pending).not.toBeNull();
    const authCode = "fake-secret-amazon-auth-code";
    extraSecrets.push(pending!.codeVerifier, pending!.serial, authCode);
    expect(await api.amazonComplete(`https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=${authCode}&x=1`))
      .toMatchObject({ ok: true });

    // Kobo: the poll hands back every Kobo token, the account email included.
    expect(await api.koboBegin()).toMatchObject({ ok: true, code: "DOGEAR" });
    await vi.waitFor(() => expect(events).toContainEqual({ type: "signin", provider: "kobo", state: "connected", message: null }));
    expect(await db.connections.getTokens("kobo")).toEqual(FAKE_TOKENS.kobo);

    expect(await api.startCheck({ skip: [] })).toMatchObject({ ok: true });
    await lastJob(events);
  });

  it("never logs a secret when a check fails inside the pipeline", async () => {
    const { api, db, events } = await engineWith(scenarios.happy);
    // A database failure mid-check whose message quotes a token: only `{ op, code }` may reach the console.
    vi.spyOn(db.maintenance, "housekeeping").mockImplementation(() => {
      throw new Error(`disk full near ${FAKE_TOKENS.kobo.accessToken}`);
    });
    await api.startCheck({ skip: [] });
    const job = await lastJob(events);
    expect(job.status).toBe("failed");
    // It was logged, as `{ op, code }` only (afterEach checks the shape and scans for the token).
    expect(consoleSpies.flatMap((s) => s.mock.calls)).toContainEqual([{ op: "check", code: "pipeline_error" }]);
  });
});

describe("a relay that can't be reached", () => {
  /** The real engine over the real ProxyTransport and SessionManager, whose every request fails at the network. */
  async function unreachableEngine(o: { online?: boolean; stalled?: boolean; turnstile?: "blocked" } = {}) {
    const clock = fixedClock(DB_T0);
    const db = await openTestDatabase({ now: clock.now, settings: { trackedRetailers: tracked } });
    for (const p of ["amazon", "librofm", "kobo"] as const) await db.connections.saveTokens(p, FAKE_TOKENS[p]);
    seedTbr(db, [{ title: "The Lantern Keeper", authors: "Mara Quill" }, { title: "Salt Road", authors: "Ines Varga" }]);
    const requests: string[] = [];
    const offline = vi.fn(async (url: unknown) => {
      requests.push(String(url));
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    const sleep = async (ms: number, signal?: AbortSignal) => {
      if (!signal?.aborted) clock.advance(ms);
      await Promise.resolve();
    };
    // Stalled: Turnstile never answers (a blocked script) and neither does the rates request.
    // Blocked: Turnstile rejects every ask (a blocked script, a dismissed challenge).
    const getTurnstileToken = vi.fn(() => (o.stalled ? new Promise<string>(() => {})
      : o.turnstile === "blocked" ? Promise.reject(new Error("turnstile_cancelled")) : Promise.resolve("fake-secret-turnstile")));
    const events: EngineEvent[] = [];
    const api = createEngine({
      openDb: async () => db,
      transport: (token) => new ProxyTransport({
        proxyUrl: "https://relay.test", fetch: offline, sleep,
        sessions: new SessionManager({ proxyUrl: "https://relay.test", getTurnstileToken: token, fetch: offline, now: clock.now }),
      }),
      fetchFx: o.stalled ? () => new Promise<never>(() => {}) : async () => { throw new TypeError("Failed to fetch"); },
      now: clock.now, sleep, siteVersion: "test", online: () => o.online ?? true,
      tuning: { resumeSaveMs: 0, jobEventMinMs: 0 },
    });
    await api.subscribe((e) => { events.push(e); });
    await api.init({ getTurnstileToken });
    extraSecrets.push("fake-secret-turnstile");
    return watch({ api, db, events, clock, requests, getTurnstileToken });
  }

  it("a check stops with relay_unreachable after one op's retries, in seconds, asking Turnstile once", async () => {
    const { api, db, events, clock, requests, getTurnstileToken } = await unreachableEngine();
    expect(await api.startCheck({ skip: [] })).toMatchObject({ ok: true });
    const job = await lastJob(events);
    expect(job.status).toBe("failed");
    expect(db.runs.get(job.runId as number)).toMatchObject({ status: "failed", error: "relay_unreachable" });
    expect(job.warnings.map((w) => w.code)).toContain("network");
    // One op's budget: 4 transport attempts per scheduler attempt, 3 scheduler attempts; ops in flight are stopped.
    expect(clock.now() - DB_T0).toBeLessThan(60_000);
    expect(requests.length).toBeLessThanOrEqual(4 * 3 * 4);
    expect(getTurnstileToken).toHaveBeenCalledTimes(1);
  });

  it("says offline when the browser reports no network", async () => {
    const { api, db, events } = await unreachableEngine({ online: false });
    await api.startCheck({ skip: [] });
    const job = await lastJob(events);
    expect(db.runs.get(job.runId as number)).toMatchObject({ status: "failed", error: "offline" });
  });

  it("Cancel and Delete all never wait on a stalled rates request or a session renewal waiting on Turnstile", async () => {
    for (const stop of ["cancel", "delete"] as const) {
      const { api, events } = await unreachableEngine({ stalled: true });
      await api.startCheck({ skip: [] });
      if (stop === "cancel") await api.cancelJob();
      else await api.deleteAllData();
      expect((await lastJob(events)).status).toBe("cancelled");
    }
    // A check past the rates: its ops wait on a session renewal that waits on Turnstile.
    const { api, events, getTurnstileToken, db } = await unreachableEngine({ stalled: true });
    db.fx.upsert({ date: "2026-12-10", perEur: { USD: 1.05 } }, DB_T0);
    await api.startCheck({ skip: [] });
    await vi.waitFor(() => expect(getTurnstileToken).toHaveBeenCalled());
    await api.deleteAllData();
    expect((await lastJob(events)).status).toBe("cancelled");
  });

  it("a blocked or dismissed Turnstile is asked at most twice, then the check stops with verification_failed", async () => {
    const { api, db, events, getTurnstileToken, requests } = await unreachableEngine({ turnstile: "blocked" });
    await api.startCheck({ skip: [] });
    const job = await lastJob(events);
    expect(db.runs.get(job.runId as number)).toMatchObject({ status: "failed", error: "verification_failed" });
    expect(job.warnings.map((w) => w.code)).toContain("verification_failed");
    expect(getTurnstileToken.mock.calls.length).toBeLessThanOrEqual(2);
    expect(requests).toEqual([]); // no request goes out without a session
  });

  it("a sync stops the same way", async () => {
    const { api, events, clock } = await unreachableEngine();
    expect(await api.syncNow()).toMatchObject({ ok: true });
    const job = await lastJob(events);
    expect(job).toMatchObject({ kind: "sync", status: "failed" });
    expect(job.warnings.map((w) => w.code)).toContain("network");
    expect(clock.now() - DB_T0).toBeLessThan(60_000);
  });

  it("after an op reached the relay, ops that can't reach it fail one by one, as any failure does", async () => {
    const unreachable: FakeRoute = () => [{ type: "error", code: "upstream_error", message: RELAY_UNREACHABLE, retryable: true }];
    const routes: Record<string, FakeRoute> = { ...scenarios.happy };
    for (const op of Object.keys(routes)) if (op.endsWith(".price") || op.endsWith(".search")) routes[op] = unreachable;
    const { api, db, events } = await engineWith(routes);
    await api.startCheck({ skip: [] });
    const job = await lastJob(events);
    const run = db.runs.get(job.runId as number);
    expect(run?.error).not.toBe("relay_unreachable");
    expect(run?.error).not.toBe("offline");
    expect(job.warnings.map((w) => w.code)).not.toContain("network");
    // The libraries reached the relay; each price op failed on its own.
    expect(db.owned.syncStatus().some((x) => x.lastAttemptOk === true)).toBe(true);
    expect(job.warnings.map((w) => w.code)).toContain("price_failed");
  });
});

