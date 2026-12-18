// @vitest-environment node
import { describe, expect, it } from "vitest";
import { formatDisplayPrice, formatMoney, fromMinor, toMinor } from "./money";
import type { DisplayPrice, Money } from "./types";

/** Intl uses NBSP / narrow NBSP in some locales; compare with plain spaces. */
const sp = (s: string | null) => (s === null ? null : s.replace(/[\u00a0\u202f]/g, " "));

describe("toMinor", () => {
  it.each([
    [7.99, "USD", 799],
    ["7.99", "USD", 799],
    [1.005, "USD", 101],
    [0.125, "EUR", 13],
    [-2.5, "JPY", -3],
    [2.5, "JPY", 3],
  ] as const)("toMinor(%j, %s) is %i", (major, currency, expected) => {
    expect(toMinor(major, currency)).toBe(expected);
  });

  it("rounds on decimal digits, not floats", () => {
    expect(toMinor("0.005", "USD")).toBe(1);
    expect(toMinor("-0.005", "USD")).toBe(-1);
    expect(toMinor("0.0049999", "USD")).toBe(0);
    expect(toMinor("9.995", "USD")).toBe(1000);
    expect(toMinor(" +.5 ", "USD")).toBe(50);
    expect(toMinor("12.", "USD")).toBe(1200);
    expect(toMinor(1e-7, "USD")).toBe(0);
  });

  it("never returns negative zero", () => {
    expect(Object.is(toMinor("-0.001", "USD"), 0)).toBe(true);
  });

  it("throws RangeError on unparseable input instead of returning 0", () => {
    expect(() => toMinor("abc", "USD")).toThrow(RangeError);
    expect(() => toMinor(NaN, "USD")).toThrow(RangeError);
    expect(() => toMinor("1,234.50", "USD")).toThrow(RangeError);
    expect(() => toMinor("", "USD")).toThrow(RangeError);
    expect(() => toMinor("  ", "USD")).toThrow(RangeError);
    expect(() => toMinor(".", "USD")).toThrow(RangeError);
    expect(() => toMinor("$7.99", "USD")).toThrow(RangeError);
    expect(() => toMinor(Infinity, "USD")).toThrow(RangeError);
    expect(() => toMinor(1e300, "USD")).toThrow(RangeError);
  });
});

describe("fromMinor", () => {
  it("converts minor units to major", () => {
    expect(fromMinor({ amount: 799, currency: "USD" })).toBe(7.99);
  });
});

it("JPY has no minor digits", () => {
  expect(toMinor("1200", "JPY")).toBe(1200);
  expect(fromMinor({ amount: 1200, currency: "JPY" })).toBe(1200);
  expect(sp(formatMoney({ amount: 1200, currency: "JPY" }, "jp"))).toBe("￥1,200");
});

describe("formatMoney", () => {
  it.each([
    [{ amount: 799, currency: "USD" }, "us", "$7.99"],
    [{ amount: 630, currency: "GBP" }, "uk", "£6.30"],
    [{ amount: 799, currency: "USD" }, "uk", "US$7.99"],
    [{ amount: 800, currency: "JPY" }, "jp", "￥800"],
    [{ amount: 1200, currency: "JPY" }, "jp", "￥1,200"],
    [{ amount: 2990, currency: "BRL" }, "br", "R$ 29,90"],
  ] as const)("formatMoney(%j, %s) is %s", (m, region, expected) => {
    expect(sp(formatMoney(m as Money, region))).toBe(expected);
  });
});

describe("formatDisplayPrice", () => {
  const charged: Money = { amount: 799, currency: "USD" };

  it("shows the converted amount with the charged amount in parentheses", () => {
    const p: DisplayPrice = {
      charged, display: { amount: 630, currency: "GBP" }, converted: true, unconvertible: false, ratesDate: "2026-12-10",
    };
    const r = formatDisplayPrice(p, "uk");
    expect({ primary: sp(r.primary), secondary: sp(r.secondary) }).toEqual({ primary: "≈ £6.30", secondary: "(US$7.99)" });
  });

  it("shows only the charged amount when not converted", () => {
    const p: DisplayPrice = { charged, display: charged, converted: false, unconvertible: false, ratesDate: null };
    const r = formatDisplayPrice(p, "us");
    expect({ primary: sp(r.primary), secondary: r.secondary }).toEqual({ primary: "$7.99", secondary: null });
  });

  it("shows only the charged amount when unconvertible", () => {
    const inr: Money = { amount: 49900, currency: "INR" };
    const p: DisplayPrice = { charged: inr, display: inr, converted: false, unconvertible: true, ratesDate: null };
    expect(formatDisplayPrice(p, "us")).toEqual({ primary: formatMoney(inr, "us"), secondary: null });
  });
});
