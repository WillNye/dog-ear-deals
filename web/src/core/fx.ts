import { CURRENCY_DIGITS, REGION_CURRENCY } from "./codes";
import type { CurrencyCode, RegionCode } from "./codes";
import { DEFAULT_MIN_DISCOUNT_PCT, MIN_DISCOUNT_BOUNDS } from "./constants";
import type { DealCriteria, DisplayPrice, FxRateSet, Minor, Money } from "./types";
import type { FxResponse } from "../schema/generated";

/** Default max price per currency (plan 3 Decision 5): the rounded equivalent of USD 8.00. */
export const DEFAULT_MAX_PRICE: Readonly<Record<CurrencyCode, Minor>> = {
  USD: 800, CAD: 1100, GBP: 700, EUR: 800, AUD: 1200, NZD: 1300, JPY: 1200, INR: 70000, BRL: 4000,
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function roundHalfAway(x: number): number {
  const r = Math.sign(x) * Math.round(Math.abs(x));
  return r === 0 ? 0 : r; // never -0
}

function rateOf(c: CurrencyCode, rates: FxRateSet): number | null {
  if (c === "EUR") return 1;
  const r = rates.perEur[c];
  return typeof r === "number" && Number.isFinite(r) && r > 0 ? r : null;
}

/** The converted amount in `to`'s minor units, before rounding to an integer. */
function convertRaw(m: Money, to: CurrencyCode, rates: FxRateSet): number | null {
  const rateFrom = rateOf(m.currency, rates);
  const rateTo = rateOf(to, rates);
  if (rateFrom === null || rateTo === null) return null;
  const shift = 10 ** (CURRENCY_DIGITS[to] - CURRENCY_DIGITS[m.currency]);
  return Number(((m.amount * rateTo) / rateFrom * shift).toPrecision(12));
}

/** Converts through EUR. Returns null when either rate is missing, non-finite or non-positive. */
export function convert(m: Money, to: CurrencyCode, rates: FxRateSet): Money | null {
  if (m.currency === to) return { amount: m.amount, currency: m.currency };
  const raw = convertRaw(m, to, rates);
  return raw === null ? null : { amount: roundHalfAway(raw), currency: to };
}

/** The latest set dated on or before the UTC date of `at`, else the earliest set. */
export function ratesAt(history: readonly FxRateSet[], at: number): FxRateSet | null {
  const day = new Date(at).toISOString().slice(0, 10);
  let atOrBefore: FxRateSet | null = null;
  let earliest: FxRateSet | null = null;
  for (const s of history) {
    if (s.date <= day && (atOrBefore === null || s.date > atOrBefore.date)) atOrBefore = s;
    if (earliest === null || s.date < earliest.date) earliest = s;
  }
  return atOrBefore ?? earliest;
}

export function toDisplayPrice(charged: Money, region: RegionCode, rates: FxRateSet | null): DisplayPrice {
  const target = REGION_CURRENCY[region];
  const same = { amount: charged.amount, currency: charged.currency };
  if (charged.currency === target) {
    return { charged, display: same, converted: false, unconvertible: false, ratesDate: null };
  }
  const display = rates === null ? null : convert(charged, target, rates);
  if (display === null || rates === null) {
    return { charged, display: same, converted: false, unconvertible: true, ratesDate: null };
  }
  return { charged, display, converted: true, unconvertible: false, ratesDate: rates.date };
}

/**
 * Sort order for display prices. Convertible prices first, ascending by display amount, ties on the charged
 * amount. Unconvertible prices after, grouped by currency code, then by amount.
 */
export function compareDisplayPrice(a: DisplayPrice, b: DisplayPrice): number {
  if (a.unconvertible !== b.unconvertible) return a.unconvertible ? 1 : -1;
  if (a.unconvertible) {
    if (a.display.currency !== b.display.currency) return a.display.currency < b.display.currency ? -1 : 1;
    return a.display.amount - b.display.amount;
  }
  return a.display.amount - b.display.amount || a.charged.amount - b.charged.amount;
}

export function fxFromResponse(r: FxResponse): FxRateSet {
  if (typeof r?.date !== "string" || !ISO_DATE.test(r.date) || typeof r.perEur !== "object" || r.perEur === null) {
    throw new Error("invalid FX response");
  }
  const perEur: Partial<Record<CurrencyCode, number>> = {};
  for (const c of Object.keys(CURRENCY_DIGITS) as CurrencyCode[]) {
    if (c === "EUR" || !Object.hasOwn(r.perEur, c)) continue;
    const v = r.perEur[c];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) perEur[c] = v;
  }
  return { date: r.date, perEur };
}

export function defaultCriteria(region: RegionCode): DealCriteria {
  const currency = REGION_CURRENCY[region];
  return { maxPrice: { amount: DEFAULT_MAX_PRICE[currency], currency }, minDiscountPct: DEFAULT_MIN_DISCOUNT_PCT };
}

/**
 * Moves criteria to a new region (Decision 5). The max price is converted, then rounded half away from zero to a
 * whole major unit (10 for 0-digit currencies), with a minimum of one step. Without rates it becomes the region
 * default.
 */
export function rebaseCriteria(c: DealCriteria, region: RegionCode, rates: FxRateSet | null): DealCriteria {
  const target = REGION_CURRENCY[region];
  if (c.maxPrice.currency === target) {
    return { maxPrice: { amount: c.maxPrice.amount, currency: target }, minDiscountPct: c.minDiscountPct };
  }
  const raw = rates === null ? null : convertRaw(c.maxPrice, target, rates);
  if (raw === null) return { maxPrice: { amount: DEFAULT_MAX_PRICE[target], currency: target }, minDiscountPct: c.minDiscountPct };
  const step = CURRENCY_DIGITS[target] === 0 ? 10 : 100;
  const amount = Math.max(step, roundHalfAway(raw / step) * step);
  return { maxPrice: { amount, currency: target }, minDiscountPct: c.minDiscountPct };
}

export function validateCriteria(c: DealCriteria): { field: "maxPrice" | "minDiscountPct"; message: string }[] {
  const errors: { field: "maxPrice" | "minDiscountPct"; message: string }[] = [];
  if (!Number.isSafeInteger(c.maxPrice.amount) || c.maxPrice.amount <= 0) {
    errors.push({ field: "maxPrice", message: "Enter a maximum price above zero." });
  }
  const pct = c.minDiscountPct;
  if (!Number.isInteger(pct) || pct < MIN_DISCOUNT_BOUNDS.min || pct > MIN_DISCOUNT_BOUNDS.max) {
    errors.push({ field: "minDiscountPct", message: "Enter a whole number from 5 to 95." });
  }
  return errors;
}
