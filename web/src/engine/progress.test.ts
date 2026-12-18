import { describe, expect, it, vi } from "vitest";
import type { DealCard, EngineEvent } from "./api";
import { emptySummary } from "./pipeline/ledger";
import { T0 } from "./testing/fakes";
import { JobTracker, createEventBus } from "./progress";

const flush = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };

describe("event bus and job tracker", () => {
  it("coalesces job snapshots and flushes on finish", async () => {
    const timers: (() => void)[] = [];
    const bus = createEventBus({ schedule: (fn) => { timers.push(fn); return () => { timers.length = 0; }; } });
    const seen: EngineEvent[] = []; bus.subscribe((e) => { seen.push(e); });
    const t = new JobTracker(bus, { id: "j", kind: "check", runId: 1, startedAt: T0, retailers: ["chirp"] });
    t.retailer("chirp", { phase: "prices", done: 1 }); t.retailer("chirp", { done: 2 });
    expect(timers).toHaveLength(1);
    t.finish("succeeded", emptySummary());
    await flush();
    const jobs = seen.filter((e) => e.type === "job");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ job: { status: "succeeded", retailers: [{ retailer: "chirp", done: 2 }] } });
  });

  it("emits the latest snapshot when the timer fires", async () => {
    const timers: (() => void)[] = [];
    const bus = createEventBus({ schedule: (fn) => { timers.push(fn); return () => {}; } });
    const seen: EngineEvent[] = []; bus.subscribe((e) => { seen.push(e); });
    const t = new JobTracker(bus, { id: "j", kind: "sync", runId: null, startedAt: T0, retailers: ["chirp"] });
    t.retailer("chirp", { done: 1 }); t.retailer("chirp", { done: 5 });
    timers[0]!(); await flush();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ job: { retailers: [{ done: 5, phase: "waiting", total: null, deals: 0, note: null }] } });
    t.retailer("chirp", { done: 6 });
    expect(timers).toHaveLength(2);
  });

  it("setStatus emits immediately", async () => {
    const bus = createEventBus({ schedule: () => () => {} });
    const seen: EngineEvent[] = []; bus.subscribe((e) => { seen.push(e); });
    const t = new JobTracker(bus, { id: "j", kind: "check", runId: 1, startedAt: T0, retailers: [] });
    t.setStatus("cancelling"); await flush();
    expect(seen).toMatchObject([{ type: "job", job: { status: "cancelling" } }]);
  });

  it("deal events are immediate and counted", async () => {
    const bus = createEventBus({ minJobMs: 0 }); const seen: EngineEvent[] = []; bus.subscribe((e) => { seen.push(e); });
    const t = new JobTracker(bus, { id: "j", kind: "check", runId: 1, startedAt: T0, retailers: ["chirp"] });
    t.deal({ best: { observation: { retailer: "chirp" } } } as DealCard); await Promise.resolve();
    expect(seen[0]).toMatchObject({ type: "deal", jobId: "j" });
    expect(t.snapshot()).toMatchObject({ dealsFound: 1, retailers: [{ deals: 1 }] });
  });

  it("a card sent again for the same book and format replaces it: counted once, under its best retailer", async () => {
    const bus = createEventBus({ minJobMs: 0 }); const seen: EngineEvent[] = []; bus.subscribe((e) => { seen.push(e); });
    const t = new JobTracker(bus, { id: "j", kind: "check", runId: 1, startedAt: T0, retailers: ["chirp", "audible"] });
    const card = (retailer: string, title = "One") =>
      ({ title, authors: "A", format: "audiobook", best: { observation: { retailer, currentPrice: 500 } }, others: [] }) as unknown as DealCard;
    t.deal(card("chirp")); t.deal(card("audible")); t.deal(card("chirp", "Two")); await Promise.resolve();
    expect(seen.filter((e) => e.type === "deal")).toHaveLength(3);
    expect(t.snapshot()).toMatchObject({ dealsFound: 2, retailers: [{ retailer: "chirp", deals: 1 }, { retailer: "audible", deals: 1 }] });
  });

  it("settleDeals keeps only the final cards and sends only the new or changed ones", async () => {
    const bus = createEventBus({ minJobMs: 0 }); const seen: EngineEvent[] = []; bus.subscribe((e) => { seen.push(e); });
    const t = new JobTracker(bus, { id: "j", kind: "check", runId: 1, startedAt: T0, retailers: ["chirp"] });
    const card = (title: string, currentPrice = 500, id = 0) => ({ title, authors: "A", format: "audiobook", imageUrl: null,
      best: { observation: { id, retailer: "chirp", currentPrice, listPrice: 2000, currency: "USD" } }, others: [] }) as unknown as DealCard;
    t.deal(card("Kept")); t.deal(card("Dropped")); t.deal(card("Changed")); await Promise.resolve();
    seen.length = 0;
    t.settleDeals([card("Kept", 500, 7), card("Changed", 400, 8), card("New", 500, 9)]); await Promise.resolve();
    expect(seen.filter((e) => e.type === "deal").map((e) => e.type === "deal" && e.deal.title)).toEqual(["Changed", "New"]);
    expect(t.snapshot()).toMatchObject({ dealsFound: 3, retailers: [{ deals: 3 }] });
  });

  it("a throwing listener does not stop others; unsubscribe works", async () => {
    const bus = createEventBus(); const good = vi.fn();
    bus.subscribe(() => { throw new Error("dead port"); }); const id = bus.subscribe(good);
    bus.data("prices", "prices", "tbr"); await Promise.resolve(); await Promise.resolve();
    expect(good).toHaveBeenCalledWith({ type: "data", topics: ["prices", "tbr"] });
    bus.unsubscribe(id); bus.data("runs"); await Promise.resolve(); expect(good).toHaveBeenCalledTimes(1);
  });

  it("snapshots are copies", () => {
    const bus = createEventBus({ schedule: () => () => {} });
    const t = new JobTracker(bus, { id: "j", kind: "check", runId: 1, startedAt: T0, retailers: ["chirp"] });
    const s = t.snapshot(); t.retailer("chirp", { done: 3 });
    expect(s.retailers[0]!.done).toBe(0);
  });

  it("keeps one pending snapshot per job: a later job's update never drops an earlier job's", async () => {
    const timers: (() => void)[] = [];
    const bus = createEventBus({ schedule: (fn) => { timers.push(fn); return () => {}; } });
    const seen: EngineEvent[] = []; bus.subscribe((e) => { seen.push(e); });
    const a = new JobTracker(bus, { id: "a", kind: "sync", runId: null, startedAt: T0, retailers: ["chirp"] });
    const b = new JobTracker(bus, { id: "b", kind: "sync", runId: null, startedAt: T0, retailers: ["chirp"] });
    a.finish("succeeded", emptySummary());
    a.retailer("chirp", { note: "late" });
    b.retailer("chirp", { done: 1 });
    for (const fire of timers) fire();
    await flush();
    const last = (id: string) => seen.filter((e) => e.type === "job" && e.job.id === id).at(-1);
    expect(last("a")).toMatchObject({ job: { status: "succeeded", retailers: [{ note: "late" }] } });
    expect(last("b")).toMatchObject({ job: { retailers: [{ done: 1 }] } });
  });
});

