// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Run, RunSummary } from "../../core";
import { seed } from "../testing/seed";
import { T0, openTestDatabase } from "../testing/testDb";

const summary = (p: Partial<RunSummary> = {}): RunSummary => ({
  retailers: {}, warnings: [], durationMs: 0, proxyCalls: 0, dealsFound: 0, tbrCount: 0, ...p,
});

describe("RunRepo", () => {
  it("start opens a running run and refuses a second", async () => {
    const db = await openTestDatabase();
    const run = db.runs.start(T0);
    expect(run).toEqual<Run>({
      id: run.id, startedAt: T0, updatedAt: T0, finishedAt: null, status: "running", error: null, summary: null, resume: null,
    });
    expect(db.runs.running()).toEqual(run);
    expect(db.runs.get(run.id)).toEqual(run);
    expect(() => db.runs.start(T0 + 1)).toThrow("a run is already running");
    expect(db.sql.value("SELECT count(*) FROM run")).toBe(1);
  });

  it("saveProgress bumps updatedAt and stores resume verbatim", async () => {
    const db = await openTestDatabase();
    const { id } = db.runs.start(T0);
    const resume = '{ "step":"prices", "cursor": [1, 2],"note":"kept as is" }';
    db.runs.saveProgress(id, { resume }, T0 + 1000);
    expect(db.runs.get(id)).toMatchObject({ updatedAt: T0 + 1000, resume, summary: null, status: "running" });
    // A patch without resume keeps it; summary is stored as given.
    db.runs.saveProgress(id, { summary: summary({ tbrCount: 4 }) }, T0 + 2000);
    expect(db.runs.get(id)).toMatchObject({ updatedAt: T0 + 2000, resume, summary: summary({ tbrCount: 4 }) });
    db.runs.saveProgress(id, { resume: null }, T0 + 3000);
    expect(db.runs.get(id)).toMatchObject({ updatedAt: T0 + 3000, resume: null, summary: summary({ tbrCount: 4 }) });
  });

  it("finish records the outcome and clears resume", async () => {
    const db = await openTestDatabase();
    const { id } = db.runs.start(T0);
    db.runs.saveProgress(id, { resume: '{"step":"prices"}' }, T0 + 1000);
    const done = db.runs.finish(id, { status: "failed", error: "upstream_error", summary: summary({ dealsFound: 2 }) }, T0 + 5000);
    expect(done).toEqual<Run>({
      id, startedAt: T0, updatedAt: T0 + 5000, finishedAt: T0 + 5000, status: "failed", error: "upstream_error",
      summary: summary({ dealsFound: 2 }), resume: null,
    });
    expect(db.runs.get(id)).toEqual(done);
    expect(db.runs.running()).toBeNull();
    // A new run can start once the last one finished.
    expect(db.runs.start(T0 + 6000).status).toBe("running");
  });

  it("saveProgress and finish refuse a run that is not running", async () => {
    const db = await openTestDatabase();
    const old = seed(db).run({ status: "succeeded", startedAt: T0 - 1000 });
    const before = db.runs.get(old.id);
    expect(() => db.runs.saveProgress(old.id, { resume: "{}" }, T0)).toThrow("run is not running");
    expect(() => db.runs.finish(old.id, { status: "cancelled", error: null, summary: summary() }, T0)).toThrow(
      "run is not running",
    );
    expect(() => db.runs.saveProgress(999, {}, T0)).toThrow("run is not running");
    expect(db.runs.get(old.id)).toEqual(before);
    expect(db.runs.get(999)).toBeNull();
  });

  it("lastSucceeded ignores later failed and cancelled runs", async () => {
    const db = await openTestDatabase();
    expect(db.runs.lastSucceeded()).toBeNull();
    const s = seed(db);
    s.run({ status: "succeeded", startedAt: T0 - 4000 });
    const ok = s.run({ status: "succeeded", startedAt: T0 - 3000 });
    s.run({ status: "failed", startedAt: T0 - 2000 });
    s.run({ status: "cancelled", startedAt: T0 - 1000 });
    s.run({ status: "running", startedAt: T0 });
    expect(db.runs.lastSucceeded()).toEqual(ok);
  });

  it("list pages newest first with a total", async () => {
    const db = await openTestDatabase();
    const s = seed(db);
    const a = s.run({ startedAt: T0 - 2000 });
    const b = s.run({ startedAt: T0 - 1000 });
    const c = s.run({ startedAt: T0 });
    expect(db.runs.list({ offset: 1, limit: 1 })).toEqual({ items: [b], total: 3, offset: 1 });
    expect(db.runs.list({ offset: 0, limit: 10 }).items.map((r) => r.id)).toEqual([c.id, b.id, a.id]);
    // The window is clamped.
    expect(db.runs.list({ offset: -5, limit: 0 })).toEqual({ items: [c], total: 3, offset: 0 });
  });

  it("list breaks equal start times by id, newest first", async () => {
    const db = await openTestDatabase();
    const s = seed(db);
    const first = s.run({ startedAt: T0 });
    const second = s.run({ startedAt: T0 });
    expect(db.runs.list({ offset: 0, limit: 10 }).items.map((r) => r.id)).toEqual([second.id, first.id]);
  });
});
