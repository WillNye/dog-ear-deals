import { describe, expect, it } from "vitest";
import type { Settings } from "../../../engine/api";
import { describeChanges, isDirty, openQuestions } from "./draft";
import { formatMoney, formatMoneyShort, parsePriceInput } from "./format";
import { missingMemberships, unavailableReason } from "./storeInfo";

const saved: Settings = {
  region: "us",
  trackedRetailers: ["audible", "kindle", "chirp"],
  criteria: { maxPrice: { amount: 800, currency: "USD" }, minDiscountPct: 30 },
  memberships: { audiblePlus: false, kindleUnlimited: true, koboPlus: null },
  onboarding: { status: "finished", step: "first_check", sourcesPicked: [], updatedAt: 0 },
};

describe("store availability", () => {
  it("explains stores a region doesn't have", () => {
    expect(unavailableReason("chirp", "uk")).toBe("Chirp only sells in the US and Canada.");
    expect(unavailableReason("librofm", "fr")).toBe("Libro.fm only sells in the US, Canada, the UK and Australia.");
    expect(unavailableReason("amazon", "br")).toBe("Amazon sign-in isn't available in Brazil yet.");
    expect(unavailableReason("kobo", "br")).toBeNull();
    expect(unavailableReason("chirp", "ca")).toBeNull();
  });

  it("asks each membership once, only for tracked stores", () => {
    expect(missingMemberships(["kobo_ebook", "kobo_audiobook"], saved.memberships)).toEqual(["koboPlus"]);
    expect(missingMemberships(["audible", "chirp"], saved.memberships)).toEqual([]);
  });
});

describe("the unsaved draft", () => {
  it("ignores changes that match what's saved", () => {
    expect(isDirty(saved, { region: "us", tracked: ["chirp", "kindle", "audible"], memberships: { kindleUnlimited: true } })).toBe(false);
  });

  it("lists each change in plain words", () => {
    expect(
      describeChanges(saved, { region: "ca", tracked: ["audible", "chirp", "kobo_ebook"], memberships: { audiblePlus: true } }),
    ).toEqual(["Region changed to Canada", "Kindle turned off", "Kobo eBooks turned on", "Audible Plus: Yes"]);
  });

  it("counts open membership questions for stores sold in the region", () => {
    expect(openQuestions(saved, { tracked: ["audible", "kobo_ebook"] })).toEqual(["koboPlus"]);
    expect(openQuestions(saved, { tracked: ["audible", "kobo_ebook"], memberships: { koboPlus: false } })).toEqual([]);
  });
});

describe("price input", () => {
  it("parses what people type", () => {
    expect(parsePriceInput("8", "USD")).toBe(800);
    expect(parsePriceInput("7,5", "EUR")).toBe(750);
    expect(parsePriceInput("$12.99", "USD")).toBe(1299);
    expect(parsePriceInput("1200", "JPY")).toBe(1200);
    expect(parsePriceInput("12.5", "JPY")).toBeNull();
    expect(parsePriceInput("8.999", "USD")).toBeNull();
    expect(parsePriceInput("", "USD")).toBeNull();
    expect(parsePriceInput("abc", "USD")).toBeNull();
  });

  it("formats in the region's style", () => {
    expect(formatMoney({ amount: 800, currency: "USD" }, "us")).toBe("$8.00");
    expect(formatMoneyShort({ amount: 800, currency: "USD" }, "us")).toBe("$8");
    expect(formatMoneyShort({ amount: 750, currency: "GBP" }, "uk")).toBe("£7.50");
  });
});
