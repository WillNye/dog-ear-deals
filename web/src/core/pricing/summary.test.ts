// @vitest-environment node
import { describe, expect, it } from "vitest";
import { priceSummary } from "./summary";
import { toOffer } from "./discount";
import type { CurrencyCode, RetailerCode } from "../codes";
import type { DealCriteria, FxRateSet, PriceObservation } from "../types";

const R: FxRateSet = { date: "2026-12-10", perEur: { USD: 1.08, GBP: 0.86, CAD: 1.47, JPY: 162 } };
const C: DealCriteria = { maxPrice: { amount: 1100, currency: "CAD" }, minDiscountPct: 30 };
const NOW = Date.UTC(2026, 11, 11);

let nextId = 1;
const obs = (retailer: RetailerCode, currency: CurrencyCode, currentPrice: number, listPrice: number,
  observedAt = NOW): PriceObservation => ({
  id: nextId++, runId: 1, title: "dune", authors: "Frank Herbert", retailer, format: "audiobook", currency,
  listPrice, currentPrice, observedAt, isInternal: false, isHeartbeat: false, productUrl: null, customDeal: null,
});

describe("priceSummary", () => {
  const current = [
    obs("chirp", "USD", 1500, 3000),
    obs("kobo_audiobook", "CAD", 2000, 2500),
    obs("audible", "CAD", 2500, 4000),
  ].map((o) => toOffer(o, NOW, "ca", R, C));

  it("summarizes the current offers in the region currency", () => {
    const s = priceSummary(current, [], "ca", [R]);
    expect(current[0].price.display).toEqual({ amount: 2042, currency: "CAD" });
    expect(s.lowestNow).toEqual(current[1].price);
    expect(s.lowestNowRetailer).toBe("kobo_audiobook");
    expect(s.retailerCount).toBe(3);
    expect(s.highestNow).toEqual(current[2].price);
    expect(s.bestDiscountPct).toBe(Math.max(...current.map((o) => o.discountPct)));
    expect(s.bestDiscountPct).toBe(50);
    expect(s.lowestEver).toEqual(current[1].price);
  });

  it("includes history in lowestEver, converted at each observation's date", () => {
    const old: FxRateSet = { date: "2026-01-05", perEur: { USD: 1.2, CAD: 1.2 } };
    const history = [
      obs("kobo_audiobook", "CAD", 900, 2500, Date.UTC(2026, 5, 1)),
      obs("chirp", "USD", 800, 3000, Date.UTC(2026, 0, 10)),
    ];
    const s = priceSummary(current, history, "ca", [R, old]);
    expect(s.lowestEver).toMatchObject({ charged: { amount: 800, currency: "USD" }, display: { amount: 800, currency: "CAD" },
      ratesDate: "2026-01-05" });
    expect(priceSummary(current, history.slice(0, 1), "ca", [R, old]).lowestEver?.display)
      .toEqual({ amount: 900, currency: "CAD" });
  });

  it("sorts unconvertible prices after convertible ones", () => {
    const offline = [obs("chirp", "USD", 100, 3000), obs("kobo_audiobook", "CAD", 2000, 2500)]
      .map((o) => toOffer(o, NOW, "ca", null, C));
    const s = priceSummary(offline, [], "ca", []);
    expect(s.lowestNow?.display).toEqual({ amount: 2000, currency: "CAD" });
    expect(s.lowestNowRetailer).toBe("kobo_audiobook");
    expect(s.highestNow?.unconvertible).toBe(true);
  });

  it("is empty for empty inputs", () => {
    expect(priceSummary([], [], "ca", [])).toEqual({
      lowestNow: null, lowestNowRetailer: null, retailerCount: 0, lowestEver: null, highestNow: null,
      bestDiscountPct: null,
    });
  });
});
