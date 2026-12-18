import { describe, expect, it } from "vitest";
import type { Settings } from "../../../engine/api";
import { describeChanges, isDirty, openQuestions, turnedOff } from "./draft";
import { parsePriceInput } from "./format";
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
  it("takes whole prices inside setup's bounds", () => {
    expect(parsePriceInput("8", "USD")).toEqual({ amount: 800, currency: "USD" });
    expect(parsePriceInput("$12", "USD")).toEqual({ amount: 1200, currency: "USD" });
    expect(parsePriceInput("8.00", "USD")).toEqual({ amount: 800, currency: "USD" });
    expect(parsePriceInput("1200", "JPY")).toEqual({ amount: 1200, currency: "JPY" });
    expect(parsePriceInput("600", "INR")).toEqual({ amount: 60000, currency: "INR" });
  });

  it("refuses fractions, zero, out-of-bounds and text", () => {
    expect(parsePriceInput("7.50", "USD")).toBeNull();
    expect(parsePriceInput("0", "USD")).toBeNull();
    expect(parsePriceInput("501", "USD")).toBeNull();
    expect(parsePriceInput("50", "JPY")).toBeNull();
    expect(parsePriceInput("", "USD")).toBeNull();
    expect(parsePriceInput("abc", "USD")).toBeNull();
  });

  it("uses the shared price-cap bounds, the same range as setup's stepper", () => {
    expect(parsePriceInput("500", "USD")).toEqual({ amount: 50_000, currency: "USD" });
    expect(parsePriceInput("99", "JPY")).toBeNull();
    expect(parsePriceInput("20000", "JPY")).toEqual({ amount: 20_000, currency: "JPY" });
    expect(parsePriceInput("9", "INR")).toBeNull();
    expect(parsePriceInput("10", "INR")).toEqual({ amount: 1_000, currency: "INR" });
    expect(parsePriceInput("20001", "INR")).toBeNull();
  });

  it("reads grouped thousands as thousands, not as decimals", () => {
    expect(parsePriceInput("20,000", "INR")).toEqual({ amount: 2_000_000, currency: "INR" });
    expect(parsePriceInput("₹1,500", "INR")).toEqual({ amount: 150_000, currency: "INR" });
    expect(parsePriceInput("¥1,200", "JPY")).toEqual({ amount: 1_200, currency: "JPY" });
    expect(parsePriceInput("1.500,00", "JPY")).toEqual({ amount: 1_500, currency: "JPY" });
    expect(parsePriceInput("8.00", "USD")).toEqual({ amount: 800, currency: "USD" });
    expect(parsePriceInput("8,5", "USD")).toBeNull();
  });
});

describe("turning stores off", () => {
  it("names each store the draft turns off", () => {
    expect(turnedOff(saved, { tracked: ["audible"] })).toEqual(["kindle", "chirp"]);
    expect(turnedOff(saved, { tracked: ["audible", "kindle", "chirp", "kobo_ebook"] })).toEqual([]);
  });
});
