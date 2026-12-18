// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { openTestDatabase } from "../db/testing/testDb";
import { FAKE_TOKENS } from "../transport/fakeTransport";
import { T0, makeServiceEnv } from "./testing/fakes";
import { createSettingsService } from "./settings";

describe("settings service", () => {
  it("updateSettings merges memberships and onboarding, validates criteria", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const env = makeServiceEnv(db);
    const s = createSettingsService(env, { deregisterAmazon: vi.fn() });
    const next = await s.updateSettings({ memberships: { audiblePlus: true }, onboarding: { step: "stores", status: "in_progress" } });
    expect(next.memberships).toMatchObject({ audiblePlus: true, kindleUnlimited: null });
    expect(next.onboarding).toMatchObject({ step: "stores", status: "in_progress", updatedAt: T0 });
    expect(env.events.topics()).toEqual(["settings"]);
    await expect(s.updateSettings({ criteria: { maxPrice: { amount: 800, currency: "USD" }, minDiscountPct: 2 } })).rejects.toThrow(/^invalid_criteria/);
  });

  it("updateSettings refuses criteria in a currency other than the region's, and saves nothing", async () => {
    const db = await openTestDatabase({ now: () => T0, settings: { region: "uk" } });
    const env = makeServiceEnv(db);
    const s = createSettingsService(env, { deregisterAmazon: vi.fn() });
    const before = db.settings.get().criteria;
    await expect(s.updateSettings({ criteria: { maxPrice: { amount: 800, currency: "USD" }, minDiscountPct: 30 } }))
      .rejects.toThrow(/^invalid_criteria: .*GBP/);
    expect(db.settings.get().criteria).toEqual(before);
    expect(env.events.topics()).toEqual([]);
    expect((await s.updateSettings({ criteria: { maxPrice: { amount: 800, currency: "GBP" }, minDiscountPct: 30 } })).criteria.maxPrice)
      .toEqual({ amount: 800, currency: "GBP" });
  });

  it("a region change untracks unavailable retailers, rebases criteria and disconnects Amazon", async () => {
    const db = await openTestDatabase({ now: () => T0, settings: { region: "us", trackedRetailers: ["audible", "chirp", "kobo_ebook"] } });
    await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon, { locale: "us" });
    const deregisterAmazon = vi.fn();
    const after = vi.spyOn(db.maintenance, "afterSettingsSaved");
    const s = createSettingsService(makeServiceEnv(db), { deregisterAmazon });
    expect(await s.previewStructuralChange({ region: "uk" })).toMatchObject({ untracked: ["chirp"], amazonReconnect: true });
    const saved = await s.saveStructuralSettings({ region: "uk" });
    expect(saved).toMatchObject({ region: "uk", trackedRetailers: ["audible", "kobo_ebook"] });
    expect(saved.criteria.maxPrice.currency).toBe("GBP");
    expect(db.connections.get("amazon")).toBeNull();
    expect(deregisterAmazon).toHaveBeenCalledWith(FAKE_TOKENS.amazon);
    expect(after).toHaveBeenCalledOnce();
  });

  it("an explicit undefined in a patch does not overwrite stored values", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const s = createSettingsService(makeServiceEnv(db), { deregisterAmazon: vi.fn() });
    await s.updateSettings({ memberships: { audiblePlus: true } });
    const next = await s.updateSettings({ memberships: { audiblePlus: undefined, kindleUnlimited: false }, onboarding: { step: undefined } });
    expect(next.memberships).toMatchObject({ audiblePlus: true, kindleUnlimited: false });
    expect(next.onboarding.step).toBe(db.settings.get().onboarding.step);
  });

  it("refuses a structural save during a job", async () => {
    const db = await openTestDatabase();
    const s = createSettingsService(makeServiceEnv(db, { jobs: { busy: () => true, cancel: async () => {} } }), { deregisterAmazon: vi.fn() });
    await expect(s.saveStructuralSettings({ trackedRetailers: [] })).rejects.toThrow(/^busy/);
  });

  it("a tracked-only change keeps the region and criteria, de-duplicates and does not touch Amazon", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    await db.connections.saveTokens("amazon", FAKE_TOKENS.amazon, { locale: "us" });
    const deregisterAmazon = vi.fn();
    const before = db.settings.get();
    const s = createSettingsService(makeServiceEnv(db), { deregisterAmazon });
    expect(await s.previewStructuralChange({ trackedRetailers: ["audible", "audible"] })).toEqual({
      untracked: [], amazonReconnect: false, criteria: before.criteria,
    });
    const saved = await s.saveStructuralSettings({ trackedRetailers: ["audible", "audible"] });
    expect(saved.trackedRetailers).toEqual(["audible"]);
    expect(saved.region).toBe(before.region);
    expect(db.connections.get("amazon")).not.toBeNull();
    expect(deregisterAmazon).not.toHaveBeenCalled();
  });
});
