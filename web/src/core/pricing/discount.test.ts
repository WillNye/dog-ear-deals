// @vitest-environment node
import { describe, expect, it } from "vitest";
import { discountPct, isQualifying, toOffer } from "./discount";
import type { CurrencyCode } from "../codes";
import type { DealCriteria, DisplayPrice, PriceObservation } from "../types";

const C: DealCriteria = { maxPrice: { amount: 800, currency: "USD" }, minDiscountPct: 30 };

const usd = (amount: number): DisplayPrice => ({
  charged: { amount, currency: "USD" }, display: { amount, currency: "USD" }, converted: false, unconvertible: false,
  ratesDate: null,
});
const unconvertible = (amount: number, currency: CurrencyCode = "INR"): DisplayPrice => ({
  charged: { amount, currency }, display: { amount, currency }, converted: false, unconvertible: true, ratesDate: null,
});

describe("discountPct", () => {
  it.each([
    [999, 699, 30],
    [100, 71, 29], // parity: Python's int((1 - 0.71 / 1.00) * 100) also gives 29
    [1000, 440, 56], // deliberate divergence: Python's int((1 - 4.40 / 10.00) * 100) gives 55
    [1000, 0, 100],
    [0, 0, 100],
    [0, 500, 0],
    [-1, 500, 0],
    [1000, 1000, 0],
  ])("discountPct(%i, %i) is %i", (list, current, expected) => {
    expect(discountPct(list, current)).toBe(expected);
  });
});

describe("isQualifying", () => {
  const q = (price: DisplayPrice, pct: number, override = false) =>
    isQualifying({ price, discountPct: pct, overridePriceEnforcement: override }, C);

  it("qualifies an override regardless of price and discount", () => {
    expect(q(usd(5000), 0, true)).toBe(true);
  });

  it("requires the minimum discount and the max price", () => {
    expect(q(usd(800), 30)).toBe(true);
    expect(q(usd(800), 29)).toBe(false);
    expect(q(usd(801), 30)).toBe(false);
  });

  it("unconvertible price skips the max-price test", () => {
    expect(q(unconvertible(5000), 30)).toBe(true);
    expect(q(unconvertible(5000), 29)).toBe(false);
  });

  it("skips the max-price test when the display currency differs from the criteria", () => {
    const gbp: DisplayPrice = {
      charged: { amount: 5000, currency: "GBP" }, display: { amount: 5000, currency: "GBP" }, converted: false,
      unconvertible: false, ratesDate: null,
    };
    expect(q(gbp, 30)).toBe(true);
  });
});

describe("toOffer", () => {
  const obs = (over: Partial<PriceObservation> = {}): PriceObservation => ({
    id: 1, runId: 1, title: "dune", authors: "Frank Herbert", retailer: "audible", format: "audiobook",
    currency: "USD", listPrice: 999, currentPrice: 699, observedAt: 1000, isInternal: false, isHeartbeat: false,
    productUrl: null, customDeal: null, ...over,
  });

  it("prices, discounts and qualifies an observation", () => {
    const o = obs();
    const offer = toOffer(o, 500, "us", null, C);
    expect(offer.observation).toBe(o);
    expect(offer.discountPct).toBe(30);
    expect(offer.qualifies).toBe(true);
    expect(offer.foundAt).toBe(500);
    expect(offer.price.display).toEqual({ amount: 699, currency: "USD" });
    expect(offer.list.display).toEqual({ amount: 999, currency: "USD" });
  });

  it("converts into the region currency for the max-price test", () => {
    const R = { date: "2026-12-10", perEur: { USD: 1.08, GBP: 0.86 } };
    const uk: DealCriteria = { maxPrice: { amount: 500, currency: "GBP" }, minDiscountPct: 30 };
    const offer = toOffer(obs(), 500, "uk", R, uk);
    expect(offer.price).toMatchObject({ display: { amount: 557, currency: "GBP" }, converted: true });
    expect(offer.qualifies).toBe(false);
  });

  it("qualifies a price-enforcement override at 0%", () => {
    const o = obs({ currentPrice: 999, customDeal: { type: "x", details: null, overridePriceEnforcement: true } });
    const offer = toOffer(o, 500, "us", null, C);
    expect(offer.discountPct).toBe(0);
    expect(offer.qualifies).toBe(true);
  });
});
