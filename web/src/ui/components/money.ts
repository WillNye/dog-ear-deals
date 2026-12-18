/*
 * Money as the UI writes it, the price-cap bounds both criteria editors use, and the deal discount rule.
 *
 * formatMoney is the UI's stand-in for core's formatMoney, which is still a Plan 3 stub: Intl currency in the region's
 * locale with the currency's own decimals. When Plan 3 lands, swap the body for core's and keep the tests passing.
 */
import { CURRENCY_DIGITS, MIN_DISCOUNT_BOUNDS, REGION_INTL_LOCALE } from "../../core";
import type { CurrencyCode, DealCriteria, Money, Offer, RegionCode } from "../../engine/api";

const formatters = new Map<string, Intl.NumberFormat>();

function formatter(locale: string, currency: CurrencyCode, digits: number): Intl.NumberFormat {
  const key = `${locale}|${currency}|${digits}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits });
    formatters.set(key, f);
  }
  return f;
}

/** Minor units to major units: cents to dollars (yen stay yen). */
export function majorUnits(m: Money): number {
  return m.amount / 10 ** CURRENCY_DIGITS[m.currency];
}

/** Major units to Money: `fromMajor(8, "USD")` is 800 cents. */
export function fromMajor(major: number, currency: CurrencyCode): Money {
  return { amount: Math.round(major * 10 ** CURRENCY_DIGITS[currency]), currency };
}

/**
 * "$4.99", "£6.30", "CA$10.99", "¥1,200", in the region's locale (en-US without a region). With `whole`, a whole
 * amount drops its decimals ("$8"), for criteria and axis labels; other amounts keep them ("$7.50").
 */
export function formatMoney(m: Money, region: RegionCode | null, opts: { whole?: boolean } = {}): string {
  const locale = (region && REGION_INTL_LOCALE[region]) || "en-US";
  const major = majorUnits(m);
  const digits = opts.whole && Number.isInteger(major) ? 0 : CURRENCY_DIGITS[m.currency];
  return formatter(locale, m.currency, digits).format(major);
}

// ---- price cap ------------------------------------------------------------------------------------------------------

export interface PriceCapBounds {
  /** Lowest cap, in whole units of the currency. */
  min: number;
  /** Highest cap, in whole units. */
  max: number;
  /** The setup stepper's step. Typed prices (Settings) may be any whole number in range. */
  step: number;
}

const SMALL: PriceCapBounds = { min: 1, max: 500, step: 1 };

/**
 * The price cap's bounds per currency, in whole units, for both criteria editors (setup's stepper and Settings' typed
 * price). Yen and rupees run to 20,000: their amounts are larger, and the rupee quick picks reach ₹1,500.
 */
export const PRICE_CAP_BOUNDS: Readonly<Record<CurrencyCode, PriceCapBounds>> = {
  USD: SMALL, EUR: SMALL, GBP: SMALL, CAD: SMALL, AUD: SMALL, NZD: SMALL, BRL: SMALL,
  JPY: { min: 100, max: 20_000, step: 100 },
  INR: { min: 10, max: 20_000, step: 10 },
};

/** Quick price-cap choices per currency, in whole units (setup's chips). Every one is inside PRICE_CAP_BOUNDS. */
export const PRICE_CAPS: Readonly<Record<CurrencyCode, readonly number[]>> = {
  USD: [5, 8, 10, 15, 20], EUR: [5, 8, 10, 15, 20], GBP: [5, 8, 10, 15, 20], CAD: [5, 10, 12, 15, 20],
  AUD: [8, 10, 12, 15, 20], NZD: [8, 10, 12, 15, 20], JPY: [500, 800, 1200, 1500, 2000],
  INR: [300, 600, 900, 1200, 1500], BRL: [20, 30, 40, 60, 80],
};

/** What's wrong with each criteria field, in the UI's words: both editors' bounds. Empty when both are fine. */
export function criteriaFieldErrors(c: DealCriteria, region: RegionCode | null): Partial<Record<"maxPrice" | "minDiscountPct", string>> {
  const out: Partial<Record<"maxPrice" | "minDiscountPct", string>> = {};
  const { min, max } = MIN_DISCOUNT_BOUNDS;
  if (!Number.isInteger(c.minDiscountPct) || c.minDiscountPct < min || c.minDiscountPct > max) {
    out.minDiscountPct = `Pick a discount between ${min}% and ${max}%.`;
  }
  const b = PRICE_CAP_BOUNDS[c.maxPrice.currency];
  const major = majorUnits(c.maxPrice);
  if (!Number.isFinite(major) || major < b.min || major > b.max) {
    const at = (v: number) => formatMoney(fromMajor(v, c.maxPrice.currency), region, { whole: true });
    out.maxPrice = `Pick a price from ${at(b.min)} to ${at(b.max)}.`;
  }
  return out;
}

// ---- discounts ------------------------------------------------------------------------------------------------------

/** True when the store gave a real list price for this offer (a positive amount in the charged currency). */
export function listKnown(o: Offer): boolean {
  return o.list.charged.amount > 0 && o.list.charged.currency === o.price.charged.currency;
}

/**
 * The discount to show, or null. Shown only when the list price is known and above the price, and the engine reports
 * a discount: a missing or zero list price never shows a stamp, a struck price, a "−%" or "List".
 */
export function shownDiscount(o: Offer): number | null {
  if (!listKnown(o)) return null;
  return o.discountPct > 0 && o.list.charged.amount > o.price.charged.amount ? o.discountPct : null;
}
