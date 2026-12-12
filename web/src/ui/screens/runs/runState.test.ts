import { describe, expect, it } from "vitest";
import type { DealCard, JobSnapshot, RunGate } from "../../../engine/api";
import { ago, countdown, dayMonthYear, duration, firstOfNextMonth, runWhen } from "./format";
import { dealsSoFar, INITIAL_JOB_STATE, jobReducer, pillStatus } from "./runState";

function snap(over: Partial<JobSnapshot> = {}): JobSnapshot {
  return {
    id: "j1",
    kind: "check",
    runId: 1,
    startedAt: 0,
    status: "running",
    retailers: [
      { retailer: "audible", phase: "done", done: 142, total: 142, deals: 2, note: null },
      { retailer: "kindle", phase: "prices", done: 84, total: 142, deals: 0, note: null },
      { retailer: "kobo_ebook", phase: "library", done: 1240, total: null, deals: 0, note: null },
    ],
    warnings: [],
    dealsFound: 0,
    summary: null,
    ...over,
  };
}

const deal = (title: string): DealCard => ({ title, authors: "A", format: "ebook", imageUrl: null }) as unknown as DealCard;

describe("jobReducer", () => {
  it("counts a deal that arrives before the snapshot that includes it", () => {
    let s = jobReducer(INITIAL_JOB_STATE, { type: "deal", jobId: "j1", deal: deal("One") });
    s = jobReducer(s, { type: "job", job: snap({ dealsFound: 0 }) });
    expect(dealsSoFar(s)).toEqual({ total: 1, fresh: 1 });
    s = jobReducer(s, { type: "job", job: snap({ dealsFound: 3 }) });
    expect(dealsSoFar(s)).toEqual({ total: 3, fresh: 1 });
  });

  it("ignores a repeated deal event", () => {
    let s = jobReducer(INITIAL_JOB_STATE, { type: "job", job: snap() });
    s = jobReducer(s, { type: "deal", jobId: "j1", deal: deal("One") });
    const again = jobReducer(s, { type: "deal", jobId: "j1", deal: deal("One") });
    expect(again).toBe(s);
  });

  it("keeps a finished snapshot when an older running one arrives late", () => {
    let s = jobReducer(INITIAL_JOB_STATE, { type: "job", job: snap({ status: "succeeded" }) });
    s = jobReducer(s, { type: "job", job: snap({ status: "running" }) });
    expect(s.job?.status).toBe("succeeded");
  });

  it("remembers a resumed job", () => {
    const s = jobReducer(INITIAL_JOB_STATE, { type: "job", job: snap({ status: "resuming" }) });
    expect(s.resumed).toEqual(["j1"]);
  });
});

describe("pillStatus", () => {
  const gate = (state: RunGate["state"], nextCheckAt: number | null = null): RunGate => ({ state, nextCheckAt, lastSucceededAt: null, retailers: [] });
  it("shows a running check with retailers done", () => {
    expect(pillStatus(snap(), gate("busy"), false, 0)).toEqual({ kind: "checking", done: 1, total: 3 });
  });
  it("shows the pause, then the cooldown, then ready", () => {
    expect(pillStatus(null, gate("ready"), true, 0)).toEqual({ kind: "paused" });
    expect(pillStatus(null, gate("cooldown", 3 * 3600e3 + 12 * 60e3), false, 0)).toEqual({ kind: "next", in: "3h 12m" });
    expect(pillStatus(null, gate("nothing_to_check"), false, 0)).toEqual({ kind: "ready" });
    expect(pillStatus(snap({ status: "succeeded" }), gate("ready"), false, 0)).toEqual({ kind: "ready" });
  });
});

describe("format", () => {
  const now = new Date(2026, 11, 11, 10, 0).getTime();
  it("formats run times, durations and countdowns", () => {
    expect(runWhen(new Date(2026, 11, 11, 9, 2).getTime(), now)).toBe("Today, 9:02 AM");
    expect(runWhen(new Date(2026, 11, 10, 21, 15).getTime(), now)).toBe("Yesterday, 9:15 PM");
    expect(runWhen(new Date(2026, 11, 8, 7, 48).getTime(), now)).toBe("8 Dec, 7:48 AM");
    expect(duration(252_000)).toBe("4m 12s");
    expect(duration(9_000)).toBe("0m 09s");
    expect(countdown(now + 42 * 60e3, now)).toBe("42m");
    expect(countdown(now + 10, now)).toBe("1m");
    expect(firstOfNextMonth(now)).toBe("1 Jan");
  });
  it("formats import dates", () => {
    expect(dayMonthYear(new Date(2026, 11, 2).getTime())).toBe("2 Dec 2026");
    expect(ago(new Date(2026, 11, 2).getTime(), now)).toBe("9 days ago");
    expect(ago(new Date(2026, 9, 28).getTime(), now)).toBe("6 weeks ago");
  });
});
