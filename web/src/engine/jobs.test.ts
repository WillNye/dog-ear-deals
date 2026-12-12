import { describe, expect, it } from "vitest";
import { JobRunner } from "./jobs";
import { createEventBus } from "./progress";
import { T0 } from "./testing/fakes";

describe("JobRunner", () => {
  it("allows one job at a time and clears it when done", async () => {
    const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) }); let release!: () => void;
    const h = jobs.start({ kind: "sync", runId: null, startedAt: T0, retailers: [] }, () => new Promise<void>((r) => { release = r; }))!;
    expect(jobs.busy()).toBe(true);
    expect(jobs.start({ kind: "check", runId: 1, startedAt: T0, retailers: [] }, async () => {})).toBeNull();
    release(); await h.done; expect(jobs.current()).toBeNull();
  });

  it("cancel aborts with the reason and waits for the body", async () => {
    const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) }); let reason: unknown;
    const h = jobs.start({ kind: "check", runId: 1, startedAt: T0, retailers: [] }, (j) => new Promise<void>((r) => j.signal.addEventListener("abort", () => { reason = j.signal.reason; r(); })))!;
    await jobs.cancel("interrupted"); expect(reason).toBe("interrupted");
    // The body ended without finishing the job: it ends cancelled (it was aborted), never left "cancelling".
    expect(h.tracker.snapshot().status).toBe("cancelled");
  });

  it("cancel defaults the reason and is a no-op when idle", async () => {
    const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) });
    await jobs.cancel();
    let reason: unknown;
    jobs.start({ kind: "check", runId: 1, startedAt: T0, retailers: [] }, (j) => new Promise<void>((r) => j.signal.addEventListener("abort", () => { reason = j.signal.reason; r(); })));
    await jobs.cancel(); expect(reason).toBe("cancelled");
  });

  it("a throwing body marks the job failed", async () => {
    const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) });
    const h = jobs.start({ kind: "sync", runId: null, startedAt: T0, retailers: [] }, async () => { throw new Error("boom"); })!;
    await h.done; expect(h.tracker.snapshot().status).toBe("failed");
  });

  it("a body that finished its job keeps that status even if it then throws", async () => {
    const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) });
    const h = jobs.start({ kind: "sync", runId: null, startedAt: T0, retailers: [] }, async (j) => { j.tracker.finish("cancelled", null); throw new Error("x"); })!;
    await h.done; expect(h.tracker.snapshot().status).toBe("cancelled");
  });

  it("uses newId when given", () => {
    const jobs = new JobRunner({ bus: createEventBus(), newId: () => "fixed" });
    expect(jobs.start({ kind: "sync", runId: null, startedAt: T0, retailers: [] }, async () => {})!.id).toBe("fixed");
  });

  it("a body that ends without finishing the job still ends it: failed, or cancelled when it was aborted", async () => {
    const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) });
    const quiet = jobs.start({ kind: "sync", runId: null, startedAt: T0, retailers: [] }, async () => {})!;
    await quiet.done;
    expect(quiet.tracker.snapshot().status).toBe("failed");
    const stopped = jobs.start({ kind: "check", runId: 1, startedAt: T0, retailers: [] },
      (j) => new Promise<void>((r) => j.signal.addEventListener("abort", () => r())))!;
    await jobs.cancel();
    expect(stopped.tracker.snapshot().status).toBe("cancelled");
  });

  it("a rejection after a cancel ends the job cancelled, not failed", async () => {
    const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) });
    const h = jobs.start({ kind: "check", runId: 1, startedAt: T0, retailers: [] },
      (j) => new Promise<void>((_, reject) => j.signal.addEventListener("abort", () => reject(j.signal.reason))))!;
    await jobs.cancel();
    expect(h.tracker.snapshot().status).toBe("cancelled");
  });

  it("done is the body's own from the start: a cancel made before the body's first await waits for it", async () => {
    const jobs = new JobRunner({ bus: createEventBus({ minJobMs: 0 }) });
    let ended = false;
    let cancelled: Promise<void> | null = null;
    jobs.start({ kind: "check", runId: 1, startedAt: T0, retailers: [] }, async (h) => {
      cancelled = jobs.cancel();
      await new Promise((r) => setTimeout(r, 5));
      ended = true;
      h.tracker.finish("cancelled", null);
    });
    await cancelled;
    expect(ended).toBe(true);
  });
});

