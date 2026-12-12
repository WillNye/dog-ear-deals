import { describe, expect, it } from "vitest";
import type { DealCard, JobSnapshot, RunGate } from "../../../engine/api";
import { ago, countdown, dayMonthYear, duration, firstOfNextMonth, runWhen } from "./format";
import { friendly, runErrorText, warningText } from "./RunParts";
import { announcementsFor, dealsSoFar, INITIAL_JOB_STATE, jobReducer, pillStatus, retailersDone } from "./runState";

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

describe("progress", () => {
  it("counts only stores that finished, out of the stores this check works on", () => {
    const job = snap({
      retailers: [
        { retailer: "audible", phase: "prices", done: 10, total: 142, deals: 0, note: null },
        { retailer: "kindle", phase: "failed", done: 0, total: 142, deals: 0, note: null },
        { retailer: "kobo_ebook", phase: "skipped", done: 0, total: null, deals: 0, note: null },
        { retailer: "kobo_audiobook", phase: "skipped", done: 0, total: null, deals: 0, note: null },
      ],
    });
    expect(retailersDone(job)).toEqual({ done: 1, total: 2, skipped: 2 });
    const gate: RunGate = { state: "busy", nextCheckAt: null, lastSucceededAt: null, retailers: [] };
    expect(pillStatus(job, gate, false, 0)).toEqual({ kind: "checking", done: 1, total: 2 });
  });
});

describe("announcementsFor", () => {
  it("says the start, each store that finishes, and the end; nothing for counts", () => {
    const start = snap({ retailers: [{ retailer: "audible", phase: "prices", done: 1, total: 9, deals: 0, note: null }] });
    expect(announcementsFor(null, start, 0)).toEqual([{ kind: "start", text: "Checking for deals." }]);
    const moved = snap({ retailers: [{ retailer: "audible", phase: "prices", done: 5, total: 9, deals: 1, note: null }] });
    expect(announcementsFor(start, moved, 1)).toEqual([]);
    const done = snap({ retailers: [{ retailer: "audible", phase: "done", done: 9, total: 9, deals: 2, note: null }] });
    expect(announcementsFor(moved, done, 2)).toEqual([{ kind: "store", text: "Audible done · 2 deals." }]);
    expect(announcementsFor(done, snap({ status: "succeeded", retailers: done.retailers }), 2)).toEqual([
      { kind: "finish", text: "Check finished · 2 deals." },
    ]);
    expect(announcementsFor(done, snap({ status: "cancelled" }), 0)).toEqual([{ kind: "finish", text: "Check cancelled." }]);
    expect(announcementsFor(done, snap({ status: "failed" }), 0)).toEqual([{ kind: "finish", text: "The check didn’t finish." }]);
  });
  it("announces only the start for a first snapshot that is already past some stores", () => {
    expect(announcementsFor(null, snap({ status: "resuming" }), 0)).toEqual([{ kind: "start", text: "Checking for deals." }]);
  });
});

describe("engine text", () => {
  it("shows the engine's own words, counts and all, unless they name something we never say", () => {
    expect(friendly("450 books weren't checked because Kindle was busy. We'll try them next time.", "x")).toBe(
      "450 books weren't checked because Kindle was busy. We'll try them next time.",
    );
    expect(friendly("Couldn't fetch 18 books from Kindle", "x")).toBe("Couldn't fetch 18 books from Kindle");
    expect(friendly("proxy token rejected", "fallback")).toBe("fallback");
    expect(friendly("", "fallback")).toBe("fallback");
  });
  it("maps warnings and run errors by code", () => {
    const w = { code: "expired", message: "", retailer: "kobo_ebook" as const, at: 0 };
    expect(warningText(w, "Kobo")).toBe("Sign-in expired, so Kobo was skipped.");
    expect(runErrorText("network")).toBe("We couldn’t reach the stores. Check your connection, then try again.");
    expect(runErrorText("Couldn't reach the relay")).toBe("We couldn’t reach the stores. Check your connection, then try again.");
    expect(runErrorText("some_new_code")).toMatch(/^It stopped before the end\./);
    expect(runErrorText("TypeError: x is undefined")).toMatch(/^It stopped before the end\./);
    expect(runErrorText("Checks are paused for now. Your list is saved.")).toBe("Checks are paused for now. Your list is saved.");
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
