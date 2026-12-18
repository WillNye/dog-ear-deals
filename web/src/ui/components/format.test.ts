import { describe, expect, it } from "vitest";
import type { CurrencyCode, Offer } from "../../engine/api";
import { formatCount, listJoin, plural, storeName } from "./format";
import { PRICE_CAP_BOUNDS, PRICE_CAPS, formatMoney, fromMajor, listKnown, majorUnits, shownDiscount } from "./money";

describe("counts", () => {
  it("writes counts with grouping, and a noun that agrees", () => {
    expect(formatCount(1240)).toBe("1,240");
    expect(plural(1, "book")).toBe("1 book");
    expect(plural(1240, "book")).toBe("1,240 books");
    expect(plural(0, "deal")).toBe("0 deals");
    expect(plural(2, "library", "libraries")).toBe("2 libraries");
  });

  it("joins names with commas and a final and", () => {
    expect(listJoin([])).toBe("");
    expect(listJoin(["Kobo"])).toBe("Kobo");
    expect(listJoin(["Kindle", "Kobo"])).toBe("Kindle and Kobo");
    expect(listJoin(["Audible", "Kindle", "Kobo"])).toBe("Audible, Kindle and Kobo");
  });

  it("names both Kobo stores Kobo", () => {
    expect(storeName("kobo_ebook")).toBe("Kobo");
    expect(storeName("kobo_audiobook")).toBe("Kobo");
    expect(storeName("librofm")).toBe("Libro.fm");
  });
});

describe("money", () => {
  it("formats minor units in the region's locale with the currency's decimals", () => {
    expect(formatMoney({ amount: 499, currency: "USD" }, "us")).toBe("$4.99");
    expect(formatMoney({ amount: 630, currency: "GBP" }, "uk")).toBe("£6.30");
    expect(formatMoney({ amount: 1099, currency: "CAD" }, "us")).toBe("CA$10.99");
    expect(formatMoney({ amount: 1200, currency: "JPY" }, "jp")).toMatch(/1,200/);
    expect(formatMoney({ amount: 800, currency: "USD" }, "us")).toBe("$8.00");
  });

  it("falls back to en-US without a region", () => {
    expect(formatMoney({ amount: 499, currency: "USD" }, null)).toBe("$4.99");
  });

  it("drops the decimals of whole amounts when asked", () => {
    expect(formatMoney({ amount: 800, currency: "USD" }, "us", { whole: true })).toBe("$8");
    expect(formatMoney({ amount: 750, currency: "USD" }, "us", { whole: true })).toBe("$7.50");
    expect(formatMoney({ amount: 150_000, currency: "INR" }, "in", { whole: true })).toBe("₹1,500");
  });

  it("converts between major and minor units", () => {
    expect(majorUnits({ amount: 799, currency: "USD" })).toBe(7.99);
    expect(majorUnits({ amount: 1200, currency: "JPY" })).toBe(1200);
    expect(fromMajor(8, "USD")).toEqual({ amount: 800, currency: "USD" });
    expect(fromMajor(1200, "JPY")).toEqual({ amount: 1200, currency: "JPY" });
  });
});

describe("price cap bounds", () => {
  const currencies = Object.keys(PRICE_CAP_BOUNDS) as CurrencyCode[];

  it("keeps every quick pick inside the bounds and on a step", () => {
    for (const c of currencies) {
      const b = PRICE_CAP_BOUNDS[c];
      for (const p of PRICE_CAPS[c]) {
        expect(p, `${c} ${p}`).toBeGreaterThanOrEqual(b.min);
        expect(p, `${c} ${p}`).toBeLessThanOrEqual(b.max);
        expect((p - b.min) % b.step, `${c} ${p}`).toBe(0);
      }
    }
  });

  it("lets rupees run from ₹10 to ₹20,000, past the largest quick pick", () => {
    expect(PRICE_CAP_BOUNDS.INR).toMatchObject({ min: 10, max: 20_000 });
    expect(Math.max(...PRICE_CAPS.INR)).toBeLessThan(PRICE_CAP_BOUNDS.INR.max);
    expect(PRICE_CAP_BOUNDS.JPY).toMatchObject({ min: 100, max: 20_000 });
    expect(PRICE_CAP_BOUNDS.USD).toMatchObject({ min: 1, max: 500 });
  });
});

describe("discounts", () => {
  const offer = (price: number, list: number, discountPct = list > price ? Math.round((1 - price / list) * 100) : 0, listCurrency: CurrencyCode = "USD"): Offer =>
    ({
      price: { charged: { amount: price, currency: "USD" } },
      list: { charged: { amount: list, currency: listCurrency } },
      discountPct,
    }) as unknown as Offer;

  it("shows a discount only against a real list price above the price", () => {
    expect(shownDiscount(offer(499, 1499))).toBe(67);
    expect(shownDiscount(offer(499, 0, 60))).toBeNull();
    expect(shownDiscount(offer(1499, 1499))).toBeNull();
    expect(shownDiscount(offer(499, 1799, 72, "CAD"))).toBeNull();
    expect(listKnown(offer(1499, 1499))).toBe(true);
    expect(listKnown(offer(499, 0))).toBe(false);
  });
});
