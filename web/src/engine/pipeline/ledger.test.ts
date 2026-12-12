import { describe, expect, it, vi } from "vitest";
import { T0, scriptedRunOp } from "../testing/fakes";
import { RunLedger, emptyRetailerSummary, emptySummary } from "./ledger";

describe("RunLedger", () => {
  it("dedupes warnings on code and retailer and reports each once", () => {
    const onWarn = vi.fn(); const l = new RunLedger({ now: () => T0, onWarn });
    l.warn("kindle_throttled", "Kindle was busy; 3 books not checked", "kindle");
    l.warn("kindle_throttled", "Kindle was busy; 5 books not checked", "kindle");
    expect(onWarn).toHaveBeenCalledTimes(1);
    expect(l.summary({ durationMs: 1, tbrCount: 0, dealsFound: 0 }).warnings).toEqual([
      { code: "kindle_throttled", message: "Kindle was busy; 3 books not checked", retailer: "kindle", at: T0 }]);
  });
  it("keeps the same code once per retailer, and once at run level", () => {
    const l = new RunLedger({ now: () => T0 });
    l.warn("malformed_items", "m", "chirp"); l.warn("malformed_items", "m", "kobo_ebook");
    l.warn("malformed_items", "m", null); l.warn("malformed_items", "m", null);
    expect(l.summary({ durationMs: 0, tbrCount: 0, dealsFound: 0 }).warnings.map((w) => w.retailer)).toEqual(["chirp", "kobo_ebook", null]);
  });
  it("partial never upgrades failed or skipped; fail overrides partial", () => {
    const l = new RunLedger({ now: () => T0 });
    l.partial("audible"); expect(l.retailer("audible").status).toBe("partial");
    l.fail("audible", { code: "auth_expired", message: "x" }); l.partial("audible");
    expect(l.retailer("audible").status).toBe("failed");
    l.skip("kobo_ebook", "user_skipped"); l.partial("kobo_ebook");
    expect(l.retailer("kobo_ebook")).toMatchObject({ status: "skipped", skipReason: "user_skipped" });
  });
  it("counting() counts calls per retailer and in total", async () => {
    const l = new RunLedger({ now: () => T0 });
    const run = l.counting(scriptedRunOp({ "kindle.price": {}, "system.ping": {} }));
    await run({ op: "kindle.price", retailer: "kindle", args: {} }); await run({ op: "system.ping", retailer: null, args: {} });
    const s = l.summary({ durationMs: 0, tbrCount: 0, dealsFound: 0 });
    expect(s.retailers.kindle?.proxyCalls).toBe(1); expect(s.proxyCalls).toBe(2);
  });
  it("restores from an initial summary", () => {
    const first = new RunLedger({ now: () => T0 }); first.retailer("chirp").priced = 4;
    const again = new RunLedger({ now: () => T0, initial: first.summary({ durationMs: 0, tbrCount: 0, dealsFound: 0 }) });
    expect(again.retailer("chirp").priced).toBe(4);
  });
  it("restores warnings, their dedupe and the run-level call count", async () => {
    const first = new RunLedger({ now: () => T0 });
    first.warn("kindle_throttled", "a", "kindle");
    const run = first.counting(scriptedRunOp({}));
    await run({ op: "kindle.price", retailer: "kindle", args: {} }); await run({ op: "system.ping", retailer: null, args: {} });
    const onWarn = vi.fn();
    const again = new RunLedger({ now: () => T0, onWarn, initial: first.summary({ durationMs: 0, tbrCount: 0, dealsFound: 0 }) });
    again.warn("kindle_throttled", "b", "kindle");
    expect(onWarn).not.toHaveBeenCalled();
    const s = again.summary({ durationMs: 0, tbrCount: 0, dealsFound: 0 });
    expect(s.warnings).toHaveLength(1); expect(s.proxyCalls).toBe(2); expect(s.retailers.kindle?.proxyCalls).toBe(1);
  });
  it("summary is a snapshot that later changes don't touch", () => {
    const l = new RunLedger({ now: () => T0 });
    l.retailer("chirp").priced = 1;
    const s = l.summary({ durationMs: 5, tbrCount: 2, dealsFound: 1 });
    l.retailer("chirp").priced = 2;
    expect(s).toEqual({ ...emptySummary(), retailers: { chirp: { ...emptyRetailerSummary(), priced: 1 } }, durationMs: 5, tbrCount: 2, dealsFound: 1 });
  });
});
