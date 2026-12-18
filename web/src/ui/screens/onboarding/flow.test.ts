import { describe, expect, it } from "vitest";
import type { Settings } from "../../../engine/api";
import {
  STEP_NUMBER, STEP_RAIL, TOTAL_STEPS, availableStores, needsConnectStep, pickReadingApp, readingAppsPicked, setupRegion, whispersyncTip,
  type StoreId,
} from "./flow";

const onboarding = (p: Partial<Settings["onboarding"]> = {}): Settings["onboarding"] => ({
  status: "in_progress", step: "stores", sourcesPicked: [], updatedAt: 0, ...p,
});

describe("setup flow model", () => {
  it("has five steps; importing is part of “Your list”", () => {
    expect(TOTAL_STEPS).toBe(5);
    expect(STEP_RAIL).toHaveLength(TOTAL_STEPS);
    expect(STEP_NUMBER.import).toBe(STEP_NUMBER.sources);
    expect(STEP_RAIL[STEP_NUMBER.stores - 1]).toBe("Stores");
    expect(STEP_RAIL[STEP_NUMBER.connect - 1]).toBe("Connect");
    expect(STEP_RAIL[STEP_NUMBER.ready - 1]).toBe("Ready");
  });

  it("keeps only reading apps in the picks, the latest last", () => {
    expect(readingAppsPicked(["audible", "storygraph", "chirp", "goodreads"])).toEqual(["storygraph", "goodreads"]);
    expect(pickReadingApp(["storygraph", "audible", "goodreads"], "storygraph")).toEqual(["goodreads", "storygraph"]);
  });

  it("needs the connect step for any tracked store, Chirp alone included", () => {
    expect(needsConnectStep({ trackedRetailers: [] })).toBe(false);
    expect(needsConnectStep({ trackedRetailers: ["chirp"] })).toBe(true);
    expect(needsConnectStep({ trackedRetailers: ["kindle"] })).toBe(true);
  });

  it("starts the stores step on the guess until a region is confirmed", () => {
    expect(setupRegion({ region: "us", onboarding: onboarding() }, "uk")).toBe("uk");
    expect(setupRegion({ region: "us", onboarding: onboarding({ status: "not_started", step: "welcome" }) }, "uk")).toBe("uk");
    expect(setupRegion({ region: "de", onboarding: onboarding() }, "uk")).toBe("de");
    expect(setupRegion({ region: "us", onboarding: onboarding({ step: "connect" }) }, "uk")).toBe("us");
    expect(setupRegion({ region: "us", onboarding: onboarding({ status: "finished", step: "first_check" }) }, "uk")).toBe("us");
  });

  it("drops stores that don't sell in the region", () => {
    expect([...availableStores(["chirp", "kobo", "librofm"], "jp")]).toEqual(["kobo"]);
  });

  it("offers the Whispersync tip only where it's priced", () => {
    const on = (...s: StoreId[]) => new Set(s);
    expect(whispersyncTip(on("audible"), "us")).toBe("add_kindle");
    expect(whispersyncTip(on("audible", "kindle"), "uk")).toBe("both");
    expect(whispersyncTip(on("kindle"), "us")).toBeNull();
    expect(whispersyncTip(on("audible"), "ca")).toBeNull();
  });
});
