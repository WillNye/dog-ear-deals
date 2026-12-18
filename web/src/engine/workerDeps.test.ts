// @vitest-environment node
import * as Comlink from "comlink";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DbOpenError, type Database, type TokenVault } from "../db";
import { classifyOpenError, openMemoryDb, type SqlDb } from "../db/driver";
import { migrate } from "../db/migrations";
import { openTestDatabase } from "../db/testing/testDb";
import type { OpRequest, StreamLine } from "../schema/generated";
import { E2E_FX } from "../transport/fakeScenarios";
import { FakeTransport, line, type FakeRoute } from "../transport/fakeTransport";
import { ProxyTransport } from "../transport/proxyTransport";
import type { EngineApi, EngineEvent } from "./api";
import { asEngineApi } from "./client";
import { createEngine } from "./engine";
import { exposeEngine } from "./expose";
import {
  abortableSleep, e2eDeps, noProxyTransport, openWithFallback, productionDeps, scenarioFor, type E2eFakes, type OpenDatabase,
} from "./workerDeps";

const ports: MessagePort[] = [];
afterEach(() => {
  for (const p of ports.splice(0)) p.close();
  vi.useRealTimers();
});

const fakeDb = (driver: "opfs" | "memory") => ({ driver }) as unknown as Database;
const vaults = { persistent: { kind: "persistent" } as unknown as TokenVault, memory: { kind: "memory" } as unknown as TokenVault };
const vault = (kind: "persistent" | "memory") => vaults[kind];

async function lines(it: AsyncIterable<StreamLine>): Promise<StreamLine[]> {
  const out: StreamLine[] = [];
  for await (const l of it) out.push(l);
  return out;
}

const req = (op: string) => ({ op, args: {} }) as unknown as OpRequest;

describe("openWithFallback", () => {
  it("opens OPFS with the persistent key store and nothing else when that works", async () => {
    const open = vi.fn<OpenDatabase>(async (o) => fakeDb(o.driver));
    const db = await openWithFallback({ open, vault });
    expect(db.driver).toBe("opfs");
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith({ driver: "opfs", vault: vaults.persistent });
  });

  it("falls back to memory with an in-memory key store when this browser can't store data (unsupported)", async () => {
    const open = vi.fn<OpenDatabase>(async (o) => {
      if (o.driver === "opfs") throw new DbOpenError("unsupported", "unsupported");
      return fakeDb("memory");
    });
    const db = await openWithFallback({ open, vault });
    expect(db.driver).toBe("memory");
    expect(open.mock.calls.map(([o]) => o)).toEqual([
      { driver: "opfs", vault: vaults.persistent },
      { driver: "memory", vault: vaults.memory },
    ]);
  });

  // Ruling (Task 28 fix round 1): only a database that is there but can't be used gets a hard start card. Any other
  // failure to reach the browser's storage falls back to memory, which the app always tells the user about.
  it.each([
    ["a SecurityError cause (Firefox private windows)", new DbOpenError("failed", "x", { cause: Object.assign(new Error("insecure"), { name: "SecurityError" }) })],
    ["a NotAllowedError cause", new DbOpenError("failed", "x", { cause: new Error("init", { cause: Object.assign(new Error("no"), { name: "NotAllowedError" }) }) })],
    ["sqlite-wasm's missing-OPFS-APIs error", new DbOpenError("failed", "x", { cause: new Error("Missing required OPFS APIs.") })],
    ["a storage error this code doesn't recognise (another browser's private mode)", new DbOpenError("failed", "x", { cause: Object.assign(new Error("UnknownError"), { name: "UnknownError" }) })],
    ["a failure with no cause", new DbOpenError("failed", "x")],
  ])("falls back to memory on %s", async (_name, error) => {
    const open = vi.fn<OpenDatabase>(async (o) => {
      if (o.driver === "opfs") throw error;
      return fakeDb("memory");
    });
    expect((await openWithFallback({ open, vault, sleep: async () => {} })).driver).toBe("memory");
  });

  // An empty in-memory database would hide the saved one: another tab holding it, a newer version's schema, or a
  // saved file that is damaged must each be reported, never papered over.
  it.each<[string, DbOpenError]>([
    ["locked", new DbOpenError("locked", "locked")],
    ["newer_schema", new DbOpenError("newer_schema", "newer")],
    ["a corrupt database (SQLITE_CORRUPT)", new DbOpenError("failed", "x", { cause: Object.assign(new Error("SQLITE_CORRUPT: sqlite3 result code 11: database disk image is malformed"), { resultCode: 11 }) })],
    ["a file that isn't a database (SQLITE_NOTADB)", new DbOpenError("failed", "x", { cause: Object.assign(new Error("file is not a database"), { resultCode: 26 }) })],
    ["an extended corruption code (SQLITE_CORRUPT_INDEX)", new DbOpenError("failed", "x", { cause: Object.assign(new Error("index corrupt"), { resultCode: 779 }) })],
  ])("never falls back to memory on %s: it rejects with that error", async (_name, error) => {
    const open = vi.fn<OpenDatabase>(async (o) => {
      if (o.driver === "opfs") throw error;
      return fakeDb("memory");
    });
    await expect(openWithFallback({ open, vault, sleep: async () => {} })).rejects.toBe(error);
    expect(open.mock.calls.every(([o]) => o.driver === "opfs")).toBe(true);
  });

  // Failures while opening (no after_open stage: openDatabase tags those, see dbOpenStage.test.ts) are classified by
  // code. A SQLite error code says the file was reached and couldn't be used; only the storage-access codes mean it
  // wasn't reached.
  const sqliteError = (message: string, resultCode: number) =>
    new DbOpenError("failed", `The database could not be opened: ${message}`, { cause: Object.assign(new Error(message), { resultCode }) });
  it.each<[string, DbOpenError]>([
    ["a constraint error (SQLITE_CONSTRAINT_UNIQUE)", sqliteError("UNIQUE constraint failed: book.key", 2067)],
    ["a constraint error (SQLITE_CONSTRAINT)", sqliteError("constraint failed", 19)],
    ["a full disk (SQLITE_FULL)", sqliteError("database or disk is full", 13)],
    ["a bad statement (SQLITE_ERROR)", sqliteError("duplicate column name: partial_source", 1)],
    ["a read-only database (SQLITE_READONLY)", sqliteError("attempt to write a readonly database", 8)],
  ])("never falls back to memory on %s while opening: it rejects with that error", async (_name, error) => {
    const open = vi.fn<OpenDatabase>(async (o) => {
      if (o.driver === "opfs") throw error;
      return fakeDb("memory");
    });
    await expect(openWithFallback({ open, vault, sleep: async () => {} })).rejects.toBe(error);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("reports any failure tagged after_open, even one that would fall back while opening", async () => {
    const error = Object.assign(new DbOpenError("failed", "x", { cause: Object.assign(new Error("disk I/O error"), { resultCode: 10 }) }), { stage: "after_open" });
    const open = vi.fn<OpenDatabase>(async (o) => {
      if (o.driver === "opfs") throw error;
      return fakeDb("memory");
    });
    await expect(openWithFallback({ open, vault, sleep: async () => {} })).rejects.toBe(error);
  });

  it("a real migration failing on a constraint, as sqlite-wasm reports it, is reported, not hidden behind memory", async () => {
    const failingMigration = {
      version: 1, name: "duplicate keys",
      up: (sql: SqlDb) => sql.exec("CREATE TABLE t(k TEXT UNIQUE); INSERT INTO t VALUES ('a'), ('a');"),
    };
    const open = vi.fn<OpenDatabase>(async (o) => {
      if (o.driver === "memory") return fakeDb("memory");
      const sql = await openMemoryDb(); // the same SQLite build an OPFS open uses
      try {
        migrate(sql, [failingMigration]);
      } catch (e) {
        sql.close();
        throw classifyOpenError(e); // as openDatabase wraps it
      }
      return fakeDb("opfs");
    });
    const error = await openWithFallback({ open, vault, sleep: async () => {} }).then(() => null, (e: unknown) => e);
    expect(error).toMatchObject({ name: "DbOpenError", code: "failed" });
    expect(open.mock.calls.map(([o]) => o.driver)).toEqual(["opfs"]);
  });

  it.each<[string, number]>([
    ["SQLITE_PERM", 3], ["SQLITE_NOMEM", 7], ["SQLITE_IOERR", 10], ["SQLITE_IOERR_SHORT_READ", 522], ["SQLITE_CANTOPEN", 14],
  ])("falls back to memory when SQLite couldn't reach the storage (%s)", async (_name, resultCode) => {
    const open = vi.fn<OpenDatabase>(async (o) => {
      if (o.driver === "opfs") throw sqliteError("storage", resultCode);
      return fakeDb("memory");
    });
    expect((await openWithFallback({ open, vault, sleep: async () => {} })).driver).toBe("memory");
  });

  it("retries a locked database 3 times over about 1.5 s before reporting it (a reload can briefly find it held)", async () => {
    const waits: number[] = [];
    const open = vi.fn<OpenDatabase>(async () => {
      throw new DbOpenError("locked", "locked");
    });
    await expect(openWithFallback({ open, vault, sleep: async (ms) => { waits.push(ms); } })).rejects.toMatchObject({ code: "locked" });
    expect(open).toHaveBeenCalledTimes(3);
    expect(waits.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(1000);
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(2000);
  });

  it("opens once the lock is let go, without falling back", async () => {
    let tries = 0;
    const open = vi.fn<OpenDatabase>(async (o) => {
      if (o.driver === "opfs" && ++tries < 3) throw new DbOpenError("locked", "locked");
      return fakeDb(o.driver);
    });
    expect((await openWithFallback({ open, vault, sleep: async () => {} })).driver).toBe("opfs");
    expect(open.mock.calls.map(([o]) => o.driver)).toEqual(["opfs", "opfs", "opfs"]);
  });

  it("retries only a lock: any other failure is decided on the first try", async () => {
    const open = vi.fn<OpenDatabase>(async (o) => {
      if (o.driver === "opfs") throw new DbOpenError("newer_schema", "newer");
      return fakeDb("memory");
    });
    const sleep = vi.fn(async () => {});
    await expect(openWithFallback({ open, vault, sleep })).rejects.toMatchObject({ code: "newer_schema" });
    expect(open).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("rejects when memory fails too", async () => {
    const open = vi.fn<OpenDatabase>(async (o) => {
      throw new DbOpenError(o.driver === "opfs" ? "unsupported" : "failed", "failed");
    });
    await expect(openWithFallback({ open, vault })).rejects.toBeInstanceOf(DbOpenError);
    expect(open).toHaveBeenCalledTimes(2);
  });
});

describe("productionDeps", () => {
  it("with no proxy: ops end with a non-retryable upstream_error and FX fails without any request", async () => {
    const request = vi.fn<typeof fetch>();
    const deps = productionDeps({ proxyUrl: "", siteVersion: "1.2.3", fetch: request });
    const transport = deps.transport(async () => "tok");
    expect(transport).toBe(noProxyTransport);
    expect(await lines(transport.op(req("system.ping")))).toEqual([
      { type: "error", code: "upstream_error", message: "upstream_error", retryable: false },
    ]);
    await expect(deps.fetchFx()).rejects.toThrow("proxy_unavailable");
    expect(request).not.toHaveBeenCalled();
    expect(deps.siteVersion).toBe("1.2.3");
  });

  it("the relay probe is a no-cors GET of /v1/fx: true when anything answers, false when the request fails", async () => {
    const request = vi.fn<typeof fetch>(async () => new Response(null, { status: 403 }));
    const deps = productionDeps({ proxyUrl: "https://proxy.example", siteVersion: "1", fetch: request });
    const signal = new AbortController().signal;
    expect(await deps.probeRelay?.(signal)).toBe(true);
    expect(request).toHaveBeenCalledWith("https://proxy.example/v1/fx", { mode: "no-cors", cache: "no-store", credentials: "omit", signal });
    request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await deps.probeRelay?.(signal)).toBe(false);
    expect(await productionDeps({ proxyUrl: "", siteVersion: "1", fetch: request }).probeRelay?.(signal)).toBe(false);
  });

  it("with a proxy: ProxyTransport, and FX from <proxy>/v1/fx, throwing on a non-OK answer", async () => {
    const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(E2E_FX), { status: 200 }));
    const deps = productionDeps({ proxyUrl: "https://proxy.example", siteVersion: "1", fetch: request });
    expect(deps.transport(async () => "tok")).toBeInstanceOf(ProxyTransport);
    expect(await deps.fetchFx()).toEqual(E2E_FX);
    expect(request).toHaveBeenCalledWith("https://proxy.example/v1/fx", { signal: expect.any(AbortSignal) });

    // The job's signal reaches the request, so cancelling a check aborts the rates fetch.
    const job = new AbortController();
    await deps.fetchFx(job.signal);
    const sent = (request.mock.calls.at(-1)?.[1] as RequestInit).signal as AbortSignal;
    expect(sent.aborted).toBe(false);
    job.abort();
    expect(sent.aborted).toBe(true);

    request.mockResolvedValueOnce(new Response("nope", { status: 503 }));
    await expect(deps.fetchFx()).rejects.toThrow("fx_http_503");
  });

  it("init over the worker boundary reports db_open_failed and fatal when no database opens", async () => {
    const open = vi.fn<OpenDatabase>(async () => {
      throw new DbOpenError("unsupported", "unsupported");
    });
    const deps = productionDeps({ proxyUrl: "", siteVersion: "1", openDb: () => openWithFallback({ open, vault }) });
    const { port1, port2 } = new MessageChannel();
    ports.push(port1, port2);
    exposeEngine(createEngine(deps), port2);
    const engine = asEngineApi(Comlink.wrap<EngineApi>(port1));
    const events: EngineEvent[] = [];
    await engine.subscribe((e) => {
      events.push(e);
    });
    expect(await engine.init({ getTurnstileToken: async () => "tok" })).toMatchObject({ ready: false, error: "db_open_failed" });
    await vi.waitFor(() => expect(events).toContainEqual({ type: "fatal", message: "db_open_failed" }));
    await expect(engine.getSettings()).rejects.toThrow(/^not_ready/);
  });

  it("init over the worker boundary opens the memory fallback when OPFS fails", async () => {
    const memory = await openTestDatabase();
    const open = vi.fn<OpenDatabase>(async (o) => {
      if (o.driver === "opfs") throw new DbOpenError("unsupported", "unsupported");
      return memory;
    });
    const deps = productionDeps({ proxyUrl: "", siteVersion: "1", openDb: () => openWithFallback({ open, vault }) });
    const { port1, port2 } = new MessageChannel();
    ports.push(port1, port2);
    exposeEngine(createEngine(deps), port2);
    const engine = asEngineApi(Comlink.wrap<EngineApi>(port1));
    expect(await engine.init({ getTurnstileToken: async () => "tok" })).toMatchObject({ ready: true, driver: "memory" });
    memory.close();
  });
});

describe("abortableSleep", () => {
  it("resolves after the delay", async () => {
    vi.useFakeTimers();
    let done = false;
    void abortableSleep(1000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it("resolves at once on abort, and at once when already aborted", async () => {
    vi.useFakeTimers();
    const ac = new AbortController();
    let done = false;
    void abortableSleep(60_000, ac.signal).then(() => (done = true));
    ac.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    await expect(abortableSleep(60_000, ac.signal)).resolves.toBeUndefined();
  });
});

describe("e2e deps", () => {
  it("reads the scenario from the worker name, falling back to happy", () => {
    const known = ["happy", "midRunDrop"];
    expect(scenarioFor("dogear-engine:midRunDrop", known)).toBe("midRunDrop");
    expect(scenarioFor("dogear-engine:nope", known)).toBe("happy");
    expect(scenarioFor("dogear-engine", known)).toBe("happy");
    expect(scenarioFor("", known)).toBe("happy");
  });

  function fakes(): E2eFakes {
    const route = (name: string): FakeRoute => () => [line.done({ scenario: name })];
    return {
      E2E_FX,
      SCENARIO_NAMES: ["happy", "midRunDrop"],
      scenarios: { happy: { "system.ping": route("happy") }, midRunDrop: { "system.ping": route("midRunDrop") } },
      FakeTransport,
    };
  }

  it("serves at once: an op and FX asked before the fakes load wait for them, which load once", async () => {
    let release!: (f: E2eFakes) => void;
    const load = vi.fn(() => new Promise<E2eFakes>((r) => (release = r)));
    const base = productionDeps({ proxyUrl: "", siteVersion: "1" });
    const deps = e2eDeps(base, "dogear-engine:midRunDrop", load);
    expect(load).not.toHaveBeenCalled(); // nothing loads until the engine needs it

    const got = lines(deps.transport(async () => "tok").op(req("system.ping")));
    const fx = deps.fetchFx();
    await Promise.resolve();
    release(fakes());
    expect(await got).toEqual([line.done({ scenario: "midRunDrop" })]);
    expect(await fx).toEqual(E2E_FX);
    expect(load).toHaveBeenCalledTimes(1);
    expect(deps.openDb).toBe(base.openDb); // same database as production
  });

  it("runs happy for an unknown scenario", async () => {
    const deps = e2eDeps(productionDeps({ proxyUrl: "", siteVersion: "1" }), "dogear-engine:bogus", async () => fakes());
    expect(await lines(deps.transport(async () => "tok").op(req("system.ping")))).toEqual([line.done({ scenario: "happy" })]);
  });
});
