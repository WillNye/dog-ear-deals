// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_PRICE, compareDisplayPrice, convert, defaultCriteria, fxFromResponse, ratesAt, rebaseCriteria,
  toDisplayPrice, validateCriteria,
} from "./fx";
import type { CurrencyCode } from "./codes";
import type { DisplayPrice, FxRateSet, Money } from "./types";
import type { FxResponse } from "../schema/generated";

const R: FxRateSet = { date: "2026-12-10", perEur: { USD: 1.08, GBP: 0.86, CAD: 1.47, JPY: 162 } };
const money = (amount: number, currency: CurrencyCode): Money => ({ amount, currency });

describe("convert", () => {
  it.each([
    [money(799, "USD"), "GBP", money(636, "GBP")],
    [money(1000, "EUR"), "USD", money(1080, "USD")],
    [money(1080, "USD"), "EUR", money(1000, "EUR")],
    [money(799, "USD"), "USD", money(799, "USD")],
    [money(100, "INR"), "USD", null],
    [money(100, "USD"), "INR", null],
  ] as const)("convert(%j, %s) is %j", (m, to, expected) => {
    expect(convert(m, to, R)).toEqual(expected);
  });

  it("returns a copy for the same currency", () => {
    const m = money(799, "USD");
    const r = convert(m, "USD", R);
    expect(r).toEqual(m);
    expect(r).not.toBe(m);
  });

  it("treats non-finite and non-positive rates as missing", () => {
    const bad: FxRateSet = { date: "2026-12-10", perEur: { USD: 1.08, GBP: 0, CAD: Number.NaN, AUD: -1 } };
    expect(convert(money(100, "USD"), "GBP", bad)).toBeNull();
    expect(convert(money(100, "USD"), "CAD", bad)).toBeNull();
    expect(convert(money(100, "USD"), "AUD", bad)).toBeNull();
  });

  it("converts USD to JPY", () => {
    expect(convert(money(1000, "USD"), "JPY", R)).toEqual(money(1500, "JPY"));
    expect(convert(money(1500, "JPY"), "USD", R)).toEqual(money(1000, "USD"));
  });
});

describe("ratesAt", () => {
  const d09: FxRateSet = { date: "2026-12-09", perEur: { USD: 1.07 } };
  const d11: FxRateSet = { date: "2026-12-11", perEur: { USD: 1.09 } };
  const history = [d11, d09];

  it.each([
    [Date.UTC(2026, 11, 10, 23, 59, 59), d09],
    [Date.UTC(2026, 11, 11), d11],
    [Date.UTC(2026, 11, 12), d11],
    [Date.UTC(2026, 11, 1), d09],
  ])("ratesAt(%i) picks %j", (at, expected) => {
    expect(ratesAt(history, at)).toBe(expected);
  });

  it("is null without history", () => {
    expect(ratesAt([], Date.UTC(2026, 11, 10))).toBeNull();
  });
});

describe("toDisplayPrice", () => {
  it("does not convert the same currency", () => {
    expect(toDisplayPrice(money(799, "USD"), "us", R)).toEqual({
      charged: money(799, "USD"), display: money(799, "USD"), converted: false, unconvertible: false, ratesDate: null,
    });
    expect(toDisplayPrice(money(799, "USD"), "us", null).unconvertible).toBe(false);
  });

  it("converts into the region's currency", () => {
    expect(toDisplayPrice(money(799, "USD"), "uk", R)).toEqual({
      charged: money(799, "USD"), display: money(636, "GBP"), converted: true, unconvertible: false,
      ratesDate: "2026-12-10",
    });
  });

  it("toDisplayPrice without rates is unconvertible", () => {
    const flagged = (charged: Money): DisplayPrice =>
      ({ charged, display: charged, converted: false, unconvertible: true, ratesDate: null });
    expect(toDisplayPrice(money(1500, "USD"), "ca", null)).toEqual(flagged(money(1500, "USD")));
    expect(toDisplayPrice(money(49900, "INR"), "us", R)).toEqual(flagged(money(49900, "INR")));
  });
});

describe("compareDisplayPrice", () => {
  const conv = (display: number, charged = display): DisplayPrice => ({
    charged: money(charged, "USD"), display: money(display, "CAD"), converted: true, unconvertible: false,
    ratesDate: "2026-12-10",
  });
  const unconv = (amount: number, currency: CurrencyCode): DisplayPrice => ({
    charged: money(amount, currency), display: money(amount, currency), converted: false, unconvertible: true,
    ratesDate: null,
  });

  it("puts convertible prices first, ascending, then unconvertible ones", () => {
    const sorted = [unconv(100, "USD"), conv(700), conv(600)].sort(compareDisplayPrice);
    expect(sorted.map((p) => [p.display.amount, p.unconvertible])).toEqual([[600, false], [700, false], [100, true]]);
  });

  it("breaks display ties on the charged amount", () => {
    const sorted = [conv(600, 450), conv(600, 440)].sort(compareDisplayPrice);
    expect(sorted.map((p) => p.charged.amount)).toEqual([440, 450]);
  });

  it("groups unconvertible prices by currency, then amount", () => {
    const sorted = [unconv(300, "USD"), unconv(900, "INR"), unconv(100, "USD"), unconv(50, "INR")]
      .sort(compareDisplayPrice);
    expect(sorted.map((p) => `${p.display.currency} ${p.display.amount}`))
      .toEqual(["INR 50", "INR 900", "USD 100", "USD 300"]);
  });
});

describe("fxFromResponse", () => {
  it("keeps known currencies with positive finite rates", () => {
    const r: FxResponse = { date: "2026-12-10", perEur: { USD: 1.08, XYZ: 2, GBP: 0, JPY: 162 } };
    expect(fxFromResponse(r)).toEqual({ date: "2026-12-10", perEur: { USD: 1.08, JPY: 162 } });
  });

  it("drops EUR and non-numeric rates", () => {
    const r = { date: "2026-12-10", perEur: { EUR: 1, CAD: "1.47", AUD: Infinity, NZD: 1.8 } } as unknown as FxResponse;
    expect(fxFromResponse(r).perEur).toEqual({ NZD: 1.8 });
  });

  it("throws on a malformed date", () => {
    expect(() => fxFromResponse({ date: "12/10/2026", perEur: { USD: 1.08 } })).toThrow("invalid FX response");
  });
});

describe("defaultCriteria", () => {
  it("uses 30% and the region currency's default max price", () => {
    expect(defaultCriteria("us")).toEqual({ maxPrice: money(800, "USD"), minDiscountPct: 30 });
    expect(defaultCriteria("jp").maxPrice).toEqual(money(1200, "JPY"));
    expect(defaultCriteria("uk").maxPrice).toEqual(money(700, "GBP"));
  });

  it("has a default for every currency", () => {
    expect(DEFAULT_MAX_PRICE).toEqual({
      USD: 800, CAD: 1100, GBP: 700, EUR: 800, AUD: 1200, NZD: 1300, JPY: 1200, INR: 70000, BRL: 4000,
    });
  });
});

describe("rebaseCriteria", () => {
  const c = { maxPrice: money(800, "USD"), minDiscountPct: 40 };

  it("converts and rounds to a whole major unit", () => {
    expect(rebaseCriteria(c, "uk", R)).toEqual({ maxPrice: money(600, "GBP"), minDiscountPct: 40 });
  });

  it("rounds yen to 10", () => {
    expect(rebaseCriteria(c, "jp", R)).toEqual({ maxPrice: money(1200, "JPY"), minDiscountPct: 40 });
    expect(rebaseCriteria({ maxPrice: money(803, "USD"), minDiscountPct: 40 }, "jp", R).maxPrice)
      .toEqual(money(1200, "JPY"));
  });

  it("keeps at least one step", () => {
    expect(rebaseCriteria({ maxPrice: money(10, "USD"), minDiscountPct: 40 }, "uk", R).maxPrice)
      .toEqual(money(100, "GBP"));
    expect(rebaseCriteria({ maxPrice: money(1, "USD"), minDiscountPct: 40 }, "jp", R).maxPrice)
      .toEqual(money(10, "JPY"));
  });

  it("falls back to the region default without rates", () => {
    expect(rebaseCriteria(c, "uk", null)).toEqual({ maxPrice: money(700, "GBP"), minDiscountPct: 40 });
    expect(rebaseCriteria(c, "in", R)).toEqual({ maxPrice: money(70000, "INR"), minDiscountPct: 40 });
  });

  it("leaves the same currency unchanged", () => {
    const eur = { maxPrice: money(800, "EUR"), minDiscountPct: 40 };
    expect(rebaseCriteria(eur, "de", R)).toEqual(eur);
  });
});

describe("validateCriteria", () => {
  it("rejects a non-positive max price", () => {
    expect(validateCriteria({ maxPrice: money(0, "USD"), minDiscountPct: 30 }))
      .toEqual([{ field: "maxPrice", message: "Enter a maximum price above zero." }]);
  });

  it("rejects a discount that is not a whole number from 5 to 95", () => {
    const err = [{ field: "minDiscountPct", message: "Enter a whole number from 5 to 95." }];
    expect(validateCriteria({ maxPrice: money(800, "USD"), minDiscountPct: 4 })).toEqual(err);
    expect(validateCriteria({ maxPrice: money(800, "USD"), minDiscountPct: 30.5 })).toEqual(err);
    expect(validateCriteria({ maxPrice: money(800, "USD"), minDiscountPct: 96 })).toEqual(err);
  });

  it("accepts the bounds", () => {
    expect(validateCriteria({ maxPrice: money(800, "USD"), minDiscountPct: 95 })).toEqual([]);
    expect(validateCriteria({ maxPrice: money(800, "USD"), minDiscountPct: 5 })).toEqual([]);
  });

  it("reports both fields", () => {
    expect(validateCriteria({ maxPrice: money(-1, "USD"), minDiscountPct: Number.NaN }).map((e) => e.field))
      .toEqual(["maxPrice", "minDiscountPct"]);
  });
});
