// @vitest-environment node
import { describe, expect, it } from "vitest";
import { defaultCriteria, type Settings } from "../../core";
import { T0, openTestDatabase } from "../testing/testDb";

describe("SettingsRepo", () => {
  it("returns and persists defaults on first open", async () => {
    const db = await openTestDatabase();
    expect(db.sql.value("SELECT count(*) FROM settings")).toBe(0);
    const s = db.settings.get();
    expect(s).toEqual({
      region: "us",
      trackedRetailers: [],
      criteria: defaultCriteria("us"),
      memberships: { kindleUnlimited: null, audiblePlus: null, koboPlus: null },
      onboarding: { status: "not_started", step: "welcome", sourcesPicked: [], updatedAt: T0 },
    });
    expect(db.sql.value("SELECT count(*) FROM settings")).toBe(1);
    expect(db.sql.value("SELECT updated_at FROM settings")).toBe(T0);
    expect(db.settings.get()).toEqual(s);
  });

  it("round-trips a full Settings value, keeping null memberships distinct from false", async () => {
    let now = T0;
    const db = await openTestDatabase({ now: () => now });
    const next: Settings = {
      region: "uk",
      trackedRetailers: ["audible", "kobo_ebook"],
      criteria: { maxPrice: { amount: 700, currency: "GBP" }, minDiscountPct: 45 },
      memberships: { kindleUnlimited: false, audiblePlus: true, koboPlus: null },
      onboarding: { status: "in_progress", step: "stores", sourcesPicked: ["goodreads", "audible"], updatedAt: T0 - 5 },
    };
    now = T0 + 1000;
    db.settings.save(next);
    expect(db.settings.get()).toEqual(next);
    expect(db.sql.get("SELECT kindle_unlimited, audible_plus, kobo_plus, updated_at FROM settings")).toEqual({
      kindle_unlimited: 0, audible_plus: 1, kobo_plus: null, updated_at: T0 + 1000,
    });
  });

  it("keeps tracked retailer order and drops duplicates", async () => {
    const db = await openTestDatabase();
    db.settings.save({ ...db.settings.get(), trackedRetailers: ["kindle", "audible", "kindle"] });
    expect(db.settings.get().trackedRetailers).toEqual(["kindle", "audible"]);
  });

  it("openTestDatabase applies partial settings", async () => {
    const db = await openTestDatabase({ settings: { trackedRetailers: ["audible"] } });
    expect(db.settings.get()).toMatchObject({ region: "us", trackedRetailers: ["audible"], criteria: defaultCriteria("us") });
  });
});
