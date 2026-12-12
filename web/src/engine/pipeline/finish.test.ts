// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { defaultCriteria, observationKey, planObservationWrites, postProcess } from "../../core";
import type { DealCard, FxRateSet, NewObservation, PriceCandidate, PriceObservation, RetailerRunSummary, Run, Settings } from "../../core";
import type { Database } from "../../db";
import { anOwnedBook } from "../../db/testing/builders";
import { openTestDatabase } from "../../db/testing/testDb";
import { makeRunContext, seedTbr, T0 } from "../testing/fakes";
import { decideStatus, finishRun, writeResults } from "./finish";
import { emptyRetailerSummary, emptySummary } from "./ledger";

/**
 * While Plan 3 still ships `postProcess` and `planObservationWrites` as throwing stubs, these stand in for them: the
 * real function runs first, and the stand-in answers only its `not implemented (Plan 3)`. Both are spies.
 */
vi.mock("../../core", async (importOriginal) => {
  const core = await importOriginal<typeof import("../../core")>();
  const orStandIn = <A extends unknown[], R>(real: (...a: A) => R, standIn: (...a: A) => R) => vi.fn((...a: A): R => {
    try {
      return real(...a);
    } catch (e) {
      if (e instanceof Error && e.message === "not implemented (Plan 3)") return standIn(...a);
      throw e;
    }
  });
  return {
    ...core,
    postProcess: orStandIn(core.postProcess, (cands) => cands.map((c) => ({ ...c }))),
    planObservationWrites: orStandIn(core.planObservationWrites, (_active, cands, at) => cands.map((c): NewObservation => ({
      runId: at.runId, retailer: c.retailer, title: c.title, authors: c.authors, format: c.format, currency: c.currency,
      listPrice: c.listPrice, currentPrice: c.currentPrice, observedAt: at.now, isInternal: c.isInternal, isHeartbeat: false,
      productUrl: c.productUrl, customDeal: c.customDeal }))),
  };
});

const cand = (p: Partial<PriceCandidate>): PriceCandidate => ({ title: "One", authors: "A", retailer: "chirp", format: "audiobook",
  currency: "USD", listPrice: 2000, currentPrice: 500, altPrice: null, audiblePlus: false, productUrl: null, imageUrl: null,
  isInternal: false, customDeal: null, ...p });
it("writes deduped candidates once and returns the run's deal cards", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["chirp"] } });
  seedTbr(db, [{ title: "One", authors: "A" }]); const run = db.runs.start(T0);
  const ctx = makeRunContext(db, { runId: run.id });
  ctx.state.candidates.push(cand({ currentPrice: 700 }), cand({ imageUrl: "https://img/x.jpg" }));
  const r = writeResults(ctx);
  expect(r.observations).toBe(1); expect(r.deals).toHaveLength(1);
  expect(db.prices.active({ includeInternal: false }).size).toBe(1);
  expect(db.tbr.list()[0].imageUrl).toBe("https://img/x.jpg"); expect(ctx.ledger.retailer("chirp").deals).toBe(1);
});
it("compares with the active list price: unchanged writes nothing, a list-only change is a heartbeat", async () => {
  const db = await openTestDatabase({ now: () => T0, settings: { trackedRetailers: ["chirp"] } });
  seedTbr(db, [{ title: "One", authors: "A" }]);
  const write = (c: PriceCandidate) => {
    const run = db.runs.start(T0); const ctx = makeRunContext(db, { runId: run.id });
    ctx.state.candidates.push(c); const n = writeResults(ctx).observations;
    db.runs.finish(run.id, { status: "succeeded", error: null, summary: emptySummary() }, T0); return n;
  };
  expect(write(cand({}))).toBe(1);
  expect(write(cand({}))).toBe(0);
  expect(write(cand({ listPrice: 2500 }))).toBe(1);
  const active = [...db.prices.active({ includeInternal: false }).values()][0];
  expect(active).toMatchObject({ listPrice: 2500, isHeartbeat: true });
});
it("adds deduped unknowns", async () => {
  const db = await openTestDatabase({ now: () => T0 }); const run = db.runs.start(T0);
  const ctx = makeRunContext(db, { runId: run.id }); const u = { title: "X", authors: "Y", retailer: "kobo_ebook" as const, format: "ebook" as const };
  ctx.state.unknowns.push(u, u); writeResults(ctx);
  expect(db.unknowns.activeKeys(T0).size).toBe(1);
});
it("decideStatus", () => {
  const s = (st: RetailerRunSummary["status"]) => ({ ...emptySummary(), retailers: { chirp: { ...emptyRetailerSummary(), status: st, priced: 1 } } });
  expect(decideStatus(s("partial"), ["chirp"]).status).toBe("succeeded");
  expect(decideStatus(s("failed"), ["chirp"])).toEqual({ status: "failed", error: "nothing_priced" });
  expect(decideStatus(emptySummary(), [])).toEqual({ status: "failed", error: "nothing_priced" });
});
it("decideStatus counts a partial store that gave definite 'not sold here' answers, even with nothing priced", () => {
  // Lane C parked minor: some books unknown (a definite answer), the rest unmatched. That store was checked.
  const mix = { ...emptySummary(), retailers: { chirp: { ...emptyRetailerSummary(), status: "partial" as const, unknown: 2 } } };
  expect(decideStatus(mix, ["chirp"])).toEqual({ status: "succeeded", error: null });
  // Skips alone are still no answer at all.
  const skipped = { ...emptySummary(), retailers: { chirp: { ...emptyRetailerSummary(), status: "partial" as const, skipped: 3 } } };
  expect(decideStatus(skipped, ["chirp"])).toEqual({ status: "failed", error: "nothing_priced" });
});
it("finishRun runs housekeeping and records status and summary; cancelled wins", async () => {
  const db = await openTestDatabase({ now: () => T0 }); const run = db.runs.start(T0);
  const hk = vi.spyOn(db.maintenance, "housekeeping");
  const ctx = makeRunContext(db, { runId: run.id, now: () => T0 + 1000 });
  const done = finishRun(ctx, { pricing: ["chirp"], cancelled: true, startedAt: T0, tbrCount: 3, dealsFound: 0 });
  expect(hk).toHaveBeenCalledWith(T0 + 1000);
  expect(done).toMatchObject({ status: "cancelled", summary: { durationMs: 1000, tbrCount: 3 } });
});

/** The same rules over a recording stand-in for the repositories this step touches (Plan 4's are still stubs). */
describe("over a recording database", () => {
  const settings: Settings = {
    region: "uk", trackedRetailers: ["audible", "kindle", "chirp"], criteria: defaultCriteria("uk"),
    memberships: { kindleUnlimited: true, audiblePlus: null, koboPlus: null },
    onboarding: { status: "finished", step: "ready", sourcesPicked: [], updatedAt: T0 },
  };
  const rates: FxRateSet = { date: "2026-12-10", perEur: { USD: 1.1, GBP: 0.85 } };
  const owned = [anOwnedBook({ retailer: "kindle", format: "ebook" })];
  const stored: PriceObservation = { id: 9, runId: 1, title: "One", authors: "A", retailer: "chirp", format: "audiobook", currency: "USD",
    listPrice: 2000, currentPrice: 600, observedAt: T0 - 5, isInternal: false, isHeartbeat: false, productUrl: "https://p/1", customDeal: null };
  const offer = (retailer: string) => ({ observation: { retailer } });
  const cards = [{ best: offer("chirp"), others: [offer("audible")] }, { best: offer("chirp"), others: [] }] as unknown as DealCard[];

  function setup(o: { runId?: number | null; now?: number } = {}) {
    let inTx = false;
    const seenInTx: string[] = [];
    const inside = (name: string) => () => { if (inTx) seenInTx.push(name); };
    const db = {
      tx: vi.fn(<T>(fn: () => T): T => {
        inTx = true;
        try { return fn(); } finally { inTx = false; }
      }),
      fx: { latest: vi.fn(() => rates) },
      owned: { listFor: vi.fn(() => owned) },
      prices: { active: vi.fn(() => new Map([[observationKey(stored), stored]])),
        insert: vi.fn((rows: readonly NewObservation[]) => { inside("insert")(); return rows.length; }) },
      tbr: { fillCovers: vi.fn(inside("fillCovers")) },
      unknowns: { add: vi.fn(inside("unknowns")) },
      views: { offersForRun: vi.fn(() => cards) },
      maintenance: { housekeeping: vi.fn() },
      runs: { finish: vi.fn((id: number, r: { status: Run["status"]; error: string | null; summary: Run["summary"] }, at: number): Run =>
        ({ id, startedAt: T0, updatedAt: at, finishedAt: at, resume: null, ...r })) },
    };
    const ctx = makeRunContext(db as unknown as Database, { runId: o.runId === undefined ? 7 : o.runId, settings, now: () => o.now ?? T0 });
    return { db, ctx, seenInTx };
  }

  it("post-processes the deduped candidates and writes observations, covers and unknowns in one transaction", () => {
    const s = setup();
    s.ctx.state.candidates.push(cand({ currentPrice: 700 }), cand({ retailer: "audible", imageUrl: "https://img/a.jpg" }),
      cand({ currentPrice: 400, imageUrl: null }), cand({ retailer: "kindle", format: "ebook", imageUrl: "https://img/k.jpg" }),
      cand({ title: "Two", imageUrl: "https://img/two.jpg" }));
    const u = { title: "X", authors: "Y", retailer: "kobo_ebook" as const, format: "ebook" as const };
    s.ctx.state.unknowns.push(u, { ...u }, { ...u, retailer: "kindle" });
    const r = writeResults(s.ctx);

    const deduped = [cand({ currentPrice: 400 }), cand({ retailer: "audible", imageUrl: "https://img/a.jpg" }),
      cand({ retailer: "kindle", format: "ebook", imageUrl: "https://img/k.jpg" }), cand({ title: "Two", imageUrl: "https://img/two.jpg" })];
    expect(postProcess).toHaveBeenLastCalledWith(deduped, { region: "uk", trackedRetailers: ["audible", "kindle", "chirp"],
      memberships: settings.memberships, criteria: settings.criteria, rates, ownedKindle: owned });
    expect(s.db.prices.active).toHaveBeenCalledWith({ includeInternal: true });
    expect(planObservationWrites).toHaveBeenLastCalledWith(new Map([[observationKey(stored),
      { observedAt: T0 - 5, currency: "USD", currentPrice: 600, listPrice: 2000, productUrl: "https://p/1", customDeal: null }]]), deduped, { runId: 7, now: T0 });
    expect(r.observations).toBe(4);
    expect(s.db.tbr.fillCovers).toHaveBeenCalledWith([{ key: { title: "One", authors: "A" }, imageUrl: "https://img/a.jpg" },
      { key: { title: "Two", authors: "A" }, imageUrl: "https://img/two.jpg" }]);
    expect(s.db.unknowns.add).toHaveBeenCalledWith([u, { ...u, retailer: "kindle" }], T0);
    expect(s.db.tx).toHaveBeenCalledTimes(1);
    expect(s.seenInTx).toEqual(["insert", "fillCovers", "unknowns"]);
    expect(s.db.views.offersForRun).toHaveBeenCalledWith(7);
    expect(r.deals).toBe(cards);
    expect(s.ctx.ledger.retailer("chirp").deals).toBe(2);
    expect(s.ctx.ledger.retailer("audible").deals).toBe(1);
  });

  it("skips empty cover and unknown writes, and needs a run id", () => {
    const s = setup();
    writeResults(s.ctx);
    expect(s.db.tbr.fillCovers).not.toHaveBeenCalled();
    expect(s.db.unknowns.add).not.toHaveBeenCalled();
    expect(() => writeResults(setup({ runId: null }).ctx)).toThrow();
  });

  it("finishRun: an error fails the run; otherwise decideStatus; the summary carries the run totals", () => {
    const failed = setup({ now: T0 + 5000 });
    failed.ctx.ledger.retailer("chirp").priced = 3;
    expect(finishRun(failed.ctx, { pricing: ["chirp"], error: "disabled", startedAt: T0, tbrCount: 2, dealsFound: 1 }))
      .toMatchObject({ id: 7, status: "failed", error: "disabled", summary: { durationMs: 5000, tbrCount: 2, dealsFound: 1,
        retailers: { chirp: { priced: 3 } } } });
    expect(failed.db.maintenance.housekeeping).toHaveBeenCalledWith(T0 + 5000);
    expect(failed.db.runs.finish).toHaveBeenCalledWith(7, expect.objectContaining({ status: "failed" }), T0 + 5000);

    const ok = setup();
    ok.ctx.ledger.partial("chirp");
    ok.ctx.ledger.retailer("chirp").priced = 1;
    expect(finishRun(ok.ctx, { pricing: ["chirp"], startedAt: T0, tbrCount: 1, dealsFound: 0 })).toMatchObject({ status: "succeeded", error: null });
    const none = setup();
    none.ctx.ledger.fail("chirp", { code: "auth_expired", message: "m" });
    expect(finishRun(none.ctx, { pricing: ["chirp"], startedAt: T0, tbrCount: 1, dealsFound: 0 })).toMatchObject({ status: "failed", error: "nothing_priced" });
    const interrupted = setup();
    expect(finishRun(interrupted.ctx, { pricing: [], cancelled: true, error: "interrupted", startedAt: T0, tbrCount: 0, dealsFound: 0 }))
      .toMatchObject({ status: "cancelled", error: "interrupted" });
  });

  it("decideStatus counts neither a pricing retailer the ledger never touched nor a skipped one as priced", () => {
    expect(decideStatus(emptySummary(), ["chirp"])).toEqual({ status: "failed", error: "nothing_priced" });
    const ok = { ...emptySummary(), retailers: { kindle: emptyRetailerSummary() } };
    expect(decideStatus(ok, ["chirp", "kindle"])).toEqual({ status: "succeeded", error: null });
  });

  it("decideStatus doesn't count a partial retailer that priced nothing, so a run that priced nothing fails", () => {
    const partial = (priced: number) => ({ ...emptySummary(), retailers: { audible: { ...emptyRetailerSummary(), status: "partial" as const, priced, skipped: 3 } } });
    expect(decideStatus(partial(0), ["audible"])).toEqual({ status: "failed", error: "nothing_priced" });
    expect(decideStatus(partial(1), ["audible"])).toEqual({ status: "succeeded", error: null });
    const skipped = { ...emptySummary(), retailers: { chirp: { ...emptyRetailerSummary(), status: "skipped" as const } } };
    expect(decideStatus(skipped, ["chirp"])).toEqual({ status: "failed", error: "nothing_priced" });
  });
});
