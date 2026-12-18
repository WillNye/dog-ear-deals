// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { RESUME_WINDOW_MS, type Run } from "../../core";
import type { RunRepo } from "../../db";
import { openTestDatabase as openPlan4TestDatabase, type TestDatabase } from "../../db/testing/testDb";
import { T0 } from "../testing/fakes";
import { newRunState } from "./context";
import { emptySummary } from "./ledger";
import { createResumeStore, parseState, RESUME_SAVE_MS, resumeOrCancel, serializeState } from "./resume";

/**
 * Until Plan 4 lane B lands, `db.runs` is a stub that throws `not implemented (Plan 4 ...)`. This stand-in implements
 * the RunRepo contract in memory so these tests check resume, not the stub. Once the real repository exists, it is
 * used and this fallback is dead code.
 */
function memoryRuns(): RunRepo {
  const rows: Run[] = [];
  const find = (id: number) => {
    const r = rows.find((x) => x.id === id);
    if (!r) throw new Error("run not found");
    return r;
  };
  const unused = () => { throw new Error("not used by these tests"); };
  return {
    start: (now) => {
      if (rows.some((r) => r.status === "running")) throw new Error("a run is already running");
      const r: Run = { id: rows.length + 1, startedAt: now, updatedAt: now, finishedAt: null, status: "running",
        error: null, summary: null, resume: null };
      rows.push(r);
      return { ...r };
    },
    saveProgress: (id, patch, now) => {
      const r = find(id);
      if (patch.summary !== undefined) r.summary = structuredClone(patch.summary);
      if (patch.resume !== undefined) r.resume = patch.resume;
      r.updatedAt = now;
    },
    finish: (id, f, now) => {
      const r = find(id);
      Object.assign(r, { status: f.status, error: f.error, summary: structuredClone(f.summary), finishedAt: now, updatedAt: now });
      return { ...r };
    },
    get: (id) => { const r = rows.find((x) => x.id === id); return r ? { ...r } : null; },
    running: () => { const r = rows.find((x) => x.status === "running"); return r ? { ...r } : null; },
    lastSucceeded: unused, list: unused,
  };
}

async function openTestDatabase(o: { now?: () => number } = {}): Promise<TestDatabase> {
  const db = await openPlan4TestDatabase(o);
  try {
    db.runs.running();
  } catch (e) {
    if (!(e instanceof Error && e.message.startsWith("not implemented (Plan 4"))) throw e;
    Object.assign(db, { runs: memoryRuns() });
  }
  return db;
}

it("round-trips state and rejects bad input", () => {
  const s = { ...newRunState("job-9", ["kobo_ebook"]), cursors: { k: "c1" } };
  expect(parseState(serializeState(s))).toEqual(s);
  for (const bad of [null, "{", JSON.stringify({ ...s, v: 2 }), JSON.stringify({ ...s, cursors: [] })]) expect(parseState(bad)).toBeNull();
});
it("persist throttles to one trailing save; flush saves now", async () => {
  const db = await openTestDatabase({ now: () => T0 }); const run = db.runs.start(T0);
  const timers: (() => void)[] = []; const state = newRunState("j", []);
  const store = createResumeStore({ db, runId: run.id, state: () => state, summary: emptySummary, now: () => T0 + 5,
    schedule: (fn) => { timers.push(fn); return () => {}; } });
  store.persist(); store.persist();
  expect(timers).toHaveLength(1); expect(db.runs.get(run.id)?.resume).toBeNull();
  timers[0](); expect(parseState(db.runs.get(run.id)!.resume)).toEqual(state);
  state.phasesDone.push("libraries"); store.flush();
  expect(parseState(db.runs.get(run.id)!.resume)?.phasesDone).toEqual(["libraries"]);
});
describe("resumeOrCancel", () => {
  it("returns null with no running run", async () => expect(resumeOrCancel(await openTestDatabase(), T0)).toBeNull());
  it("resumes inside the window", async () => {
    const db = await openTestDatabase(); const r = db.runs.start(T0);
    db.runs.saveProgress(r.id, { resume: serializeState(newRunState("j", [])) }, T0);
    expect(resumeOrCancel(db, T0 + RESUME_WINDOW_MS)).toMatchObject({ action: "resume", state: { jobId: "j" } });
  });
  it("cancels as interrupted outside the window or without state", async () => {
    const db = await openTestDatabase(); const r = db.runs.start(T0);
    db.runs.saveProgress(r.id, { resume: serializeState(newRunState("j", [])) }, T0);
    expect(resumeOrCancel(db, T0 + RESUME_WINDOW_MS + 1)).toMatchObject({ action: "cancelled" });
    expect(db.runs.get(r.id)).toMatchObject({ status: "cancelled", error: "interrupted" });
    const r2 = db.runs.start(T0);
    expect(resumeOrCancel(db, T0 + 1)).toMatchObject({ action: "cancelled", run: { id: r2.id } });
  });

  // Beyond the brief.
  it("keeps the stored summary when cancelling, and uses an empty one when none was saved", async () => {
    const db = await openTestDatabase(); const r = db.runs.start(T0);
    const summary = { ...emptySummary(), proxyCalls: 7 };
    db.runs.saveProgress(r.id, { summary, resume: "{" }, T0);
    expect(resumeOrCancel(db, T0 + 1)).toMatchObject({ action: "cancelled", run: { status: "cancelled", summary } });
    const r2 = db.runs.start(T0);
    resumeOrCancel(db, T0 + RESUME_WINDOW_MS + 1);
    expect(db.runs.get(r2.id)?.summary).toEqual(emptySummary());
  });
  it("leaves a resumable run running", async () => {
    const db = await openTestDatabase(); const r = db.runs.start(T0);
    db.runs.saveProgress(r.id, { resume: serializeState(newRunState("j", [])) }, T0);
    resumeOrCancel(db, T0 + 1);
    expect(db.runs.get(r.id)?.status).toBe("running");
  });
});

describe("parseState", () => {
  const candidate = {
    title: "Salt Road", authors: "Ines Varga", retailer: "kobo_ebook", format: "ebook", currency: "USD", listPrice: 1299,
    currentPrice: 499, altPrice: null, audiblePlus: false, productUrl: "https://example.com/b", imageUrl: null, isInternal: false,
    customDeal: null,
  };
  const unknown = { title: "Paper Tide", authors: "Ola Brandt", retailer: "audible", format: "audiobook" };
  const good = () => ({ ...newRunState("j", ["chirp"]), phasesDone: ["libraries"], batchesDone: ["b1"], cursors: { b2: "c" },
    candidates: [candidate], unknowns: [unknown] });
  it("accepts a full state", () => expect(parseState(JSON.stringify(good()))).toEqual(good()));
  it.each([
    ["a non-object", "[]"],
    ["JSON null", "null"],
    ["a missing jobId", JSON.stringify({ ...good(), jobId: undefined })],
    ["a numeric jobId", JSON.stringify({ ...good(), jobId: 1 })],
    ["an unknown retailer in skip", JSON.stringify({ ...good(), skip: ["nook"] })],
    ["an unknown phase", JSON.stringify({ ...good(), phasesDone: ["dance"] })],
    ["a non-string batch key", JSON.stringify({ ...good(), batchesDone: [1] })],
    ["a non-string cursor", JSON.stringify({ ...good(), cursors: { b: 1 } })],
    ["null cursors", JSON.stringify({ ...good(), cursors: null })],
    ["candidates that aren't objects", JSON.stringify({ ...good(), candidates: [1] })],
    ["unknowns that aren't an array", JSON.stringify({ ...good(), unknowns: {} })],
    // The inner shapes (Lane B M4): a saved state that would break the write phase is not resumed.
    ["a candidate without a title", JSON.stringify({ ...good(), candidates: [{ ...candidate, title: undefined }] })],
    ["a candidate at an unknown retailer", JSON.stringify({ ...good(), candidates: [{ ...candidate, retailer: "nook" }] })],
    ["a candidate with a text price", JSON.stringify({ ...good(), candidates: [{ ...candidate, currentPrice: "4.99" }] })],
    ["a candidate with a fractional price", JSON.stringify({ ...good(), candidates: [{ ...candidate, listPrice: 12.5 }] })],
    ["a candidate without audiblePlus", JSON.stringify({ ...good(), candidates: [{ ...candidate, audiblePlus: undefined }] })],
    ["a candidate with a numeric product URL", JSON.stringify({ ...good(), candidates: [{ ...candidate, productUrl: 1 }] })],
    ["a candidate in an unknown format", JSON.stringify({ ...good(), candidates: [{ ...candidate, format: "scroll" }] })],
    ["an unknown with numeric authors", JSON.stringify({ ...good(), unknowns: [{ ...unknown, authors: 3 }] })],
    ["an unknown without a retailer", JSON.stringify({ ...good(), unknowns: [{ ...unknown, retailer: undefined }] })],
  ])("rejects %s", (_name, json) => expect(parseState(json)).toBeNull());
  it("accepts a candidate with an alt price and a custom deal", () => {
    const s = { ...good(), candidates: [{ ...candidate, altPrice: 0, customDeal: { type: "kindle_unlimited", details: null } }] };
    expect(parseState(JSON.stringify(s))).toEqual(s);
  });
});

describe("createResumeStore", () => {
  const setup = async (o: { saveMs?: number } = {}) => {
    const db = await openTestDatabase(); const run = db.runs.start(T0);
    const timers: { fn: () => void; ms: number; cancelled: boolean }[] = []; const state = newRunState("j", []);
    let t = T0;
    const store = createResumeStore({ db, runId: run.id, state: () => state, summary: emptySummary, now: () => t, ...o,
      schedule: (fn, ms) => { const timer = { fn, ms, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true; }; } });
    return { db, run, timers, state, store, tick: (ms: number) => { t += ms; } };
  };
  it("schedules with the default RESUME_SAVE_MS and stamps the save with now()", async () => {
    const { db, run, timers, store, tick } = await setup();
    store.persist(); expect(timers[0].ms).toBe(RESUME_SAVE_MS); expect(RESUME_SAVE_MS).toBe(10_000);
    tick(RESUME_SAVE_MS); timers[0].fn();
    expect(db.runs.get(run.id)).toMatchObject({ updatedAt: T0 + RESUME_SAVE_MS, summary: emptySummary() });
    store.persist(); expect(timers).toHaveLength(2);
  });
  it("saveMs 0 saves on every persist without scheduling", async () => {
    const { db, run, timers, store } = await setup({ saveMs: 0 });
    store.persist();
    expect(timers).toHaveLength(0); expect(parseState(db.runs.get(run.id)!.resume)).not.toBeNull();
  });
  it("rewrites the resume state only when it changed: a touch saves the summary and the time alone", async () => {
    const { db, run, timers, state, store, tick } = await setup();
    const saves: { resume?: string | null }[] = [];
    const real = db.runs.saveProgress.bind(db.runs);
    db.runs.saveProgress = (id, patch, now) => { saves.push({ ...patch }); real(id, patch, now); };
    store.persist(); timers[0].fn();
    expect(saves.at(-1)?.resume).toBe(serializeState(state));
    tick(30_000);
    store.touch(); expect(timers).toHaveLength(2); timers[1].fn();
    expect(saves.at(-1)).not.toHaveProperty("resume");
    expect(db.runs.get(run.id)?.updatedAt).toBe(T0 + 30_000);
    state.cursors.b1 = "c2"; store.persist(); store.touch(); expect(timers).toHaveLength(3); timers[2].fn();
    expect(parseState(saves.at(-1)?.resume ?? null)?.cursors).toEqual({ b1: "c2" });
  });
  it("a timed save that fails is logged as a code, never thrown or logged with its message", async () => {
    const { db, timers, store } = await setup();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      db.runs.saveProgress = () => { throw new Error("SQLITE_FULL near fake-secret-value"); };
      store.persist();
      expect(() => timers[0].fn()).not.toThrow();
      expect(error.mock.calls).toEqual([[{ op: "check", code: "resume_save_failed" }]]);
      store.touch(); expect(timers).toHaveLength(2); // the next save is scheduled as usual
    } finally {
      error.mockRestore();
    }
  });
  it("flush and dispose cancel the pending save", async () => {
    const { timers, store } = await setup();
    store.persist(); store.flush(); expect(timers[0].cancelled).toBe(true);
    store.persist(); store.dispose(); expect(timers[1].cancelled).toBe(true);
  });
  it("saves nothing once disposed: an op still ending after the run finished can't touch its row", async () => {
    const { db, run, timers, store } = await setup({ saveMs: 0 });
    store.dispose(); store.persist(); store.touch();
    const later = await setup();
    later.store.dispose(); later.store.touch(); later.store.persist();
    expect(timers).toHaveLength(0); expect(later.timers).toHaveLength(0);
    expect(db.runs.get(run.id)?.resume).toBeNull();
  });
});
