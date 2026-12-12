/** Local stand-ins for the Plan 3 money helpers, with one fixed set of sample exchange rates. */
import { CURRENCY_DIGITS, MIN_DISCOUNT_BOUNDS, REGION_CURRENCY, REGION_INTL_LOCALE } from "../../../core";
import type { CurrencyCode, DealCriteria, DisplayPrice, Minor, Money, RegionCode } from "../../../engine/api";

/** Units of each currency per euro. */
export const SAMPLE_PER_EUR: Readonly<Record<CurrencyCode, number>> = {
  EUR: 1, USD: 1.08, GBP: 0.85, CAD: 1.4855, AUD: 1.65, NZD: 1.79, JPY: 162, INR: 90.2, BRL: 6.2,
};

const scale = (c: CurrencyCode) => 10 ** CURRENCY_DIGITS[c];

export function convert(m: Money, to: CurrencyCode): Money {
  if (m.currency === to) return m;
  const major = m.amount / scale(m.currency) / SAMPLE_PER_EUR[m.currency] * SAMPLE_PER_EUR[to];
  return { amount: Math.round(major * scale(to)), currency: to };
}

export function toDisplayPrice(charged: Money, region: RegionCode, ratesDate: string | null): DisplayPrice {
  const to = REGION_CURRENCY[region];
  if (charged.currency === to) return { charged, display: charged, converted: false, unconvertible: false, ratesDate };
  return { charged, display: convert(charged, to), converted: true, unconvertible: false, ratesDate };
}

/** Contract rule: 100 if current is 0; 0 if there is no list price; else floor((l − c) × 100 / l). */
export function discountPct(listPrice: Minor, currentPrice: Minor): number {
  if (currentPrice === 0) return 100;
  if (listPrice <= 0) return 0;
  return Math.max(0, Math.floor(((listPrice - currentPrice) * 100) / listPrice));
}

export function isQualifying(o: { price: DisplayPrice; discountPct: number; overridePriceEnforcement: boolean }, c: DealCriteria): boolean {
  if (o.discountPct < c.minDiscountPct) return false;
  if (o.overridePriceEnforcement || o.price.unconvertible) return true;
  return o.price.display.amount <= c.maxPrice.amount;
}

const DEFAULT_MAX_MAJOR: Readonly<Record<CurrencyCode, number>> = {
  USD: 8, EUR: 8, GBP: 8, CAD: 10, AUD: 12, NZD: 12, JPY: 1200, INR: 600, BRL: 40,
};

export function defaultCriteria(region: RegionCode): DealCriteria {
  const currency = REGION_CURRENCY[region];
  return { maxPrice: { amount: DEFAULT_MAX_MAJOR[currency] * scale(currency), currency }, minDiscountPct: 30 };
}

/** Converts the max price to the new region's currency, rounded to whole units. */
export function rebaseCriteria(c: DealCriteria, region: RegionCode): DealCriteria {
  const to = REGION_CURRENCY[region];
  if (c.maxPrice.currency === to) return c;
  const converted = convert(c.maxPrice, to);
  const whole = Math.max(1, Math.round(converted.amount / scale(to))) * scale(to);
  return { maxPrice: { amount: whole, currency: to }, minDiscountPct: c.minDiscountPct };
}

export function formatMoney(m: Money, region: RegionCode): string {
  return new Intl.NumberFormat(REGION_INTL_LOCALE[region], { style: "currency", currency: m.currency }).format(
    m.amount / scale(m.currency),
  );
}

export function validateCriteria(c: DealCriteria, region: RegionCode): { field: "maxPrice" | "minDiscountPct"; message: string }[] {
  const errors: { field: "maxPrice" | "minDiscountPct"; message: string }[] = [];
  if (!Number.isInteger(c.maxPrice.amount) || c.maxPrice.amount <= 0) {
    errors.push({ field: "maxPrice", message: `Enter a price above ${formatMoney({ amount: 0, currency: c.maxPrice.currency }, region)}.` });
  }
  const { min, max } = MIN_DISCOUNT_BOUNDS;
  if (!Number.isInteger(c.minDiscountPct) || c.minDiscountPct < min || c.minDiscountPct > max) {
    errors.push({ field: "minDiscountPct", message: `Pick a discount between ${min}% and ${max}%.` });
  }
  return errors;
}

/** Rounds a price to the familiar ".99" ending (whole tens of yen for JPY). */
export function round99(amount: Minor, currency: CurrencyCode): Minor {
  if (CURRENCY_DIGITS[currency] === 0) return Math.max(10, Math.round(amount / 10) * 10);
  return Math.max(99, Math.round(amount / 100) * 100 - 1);
}

/** A USD amount as the same-feeling price in another currency. */
export function fromUsd(usd: Minor, currency: CurrencyCode): Minor {
  return round99(convert({ amount: usd, currency: "USD" }, currency).amount, currency);
}
