/**
 * Prices as every screen writes them: "≈ £6.30 ($7.99)" for a conversion, the store's own amount flagged when there is
 * no exchange rate, and the shared discount rule for the struck list price and the stamp. Deals, setup's first check,
 * Wishlist and book details all use these, so one deal reads the same everywhere.
 */
import type { DisplayPrice, Offer, RegionCode } from "../../engine/api";
import type { BookPrice } from "./BookCard/BookCard";
import { formatMoney, shownDiscount } from "./money";

export interface PriceText {
  /** What to show: the region-currency value, or the charged price when it can't be converted. */
  amount: string;
  /** The charged price when `amount` is a conversion ("≈ £6.30 ($7.99)"). */
  original?: string;
  /** True when there is no exchange rate: `amount` is in the store's currency and the UI flags it. */
  unconvertible: boolean;
  /** The store's currency code, for the unconvertible flag. */
  currency: string;
}

export function priceText(p: DisplayPrice, region: RegionCode | null): PriceText {
  if (p.converted && !p.unconvertible) {
    return {
      amount: formatMoney(p.display, region),
      original: formatMoney(p.charged, region),
      unconvertible: false,
      currency: p.charged.currency,
    };
  }
  return { amount: formatMoney(p.unconvertible ? p.charged : p.display, region), unconvertible: p.unconvertible, currency: p.charged.currency };
}

/** The flag beside a price with no exchange rate: "In CAD · no exchange rate yet". */
export function noRateText(currency: string): string {
  return `In ${currency} · no exchange rate yet`;
}

/** The shortest honest price, "≈ £6.30" or "$4.99", for tight running text ("also: Kobo ≈ £2.35"). */
export function shortPrice(p: DisplayPrice, region: RegionCode | null): string {
  const t = priceText(p, region);
  return t.original ? `≈ ${t.amount}` : t.amount;
}

/** The BookCard price for a bare price and discount (no list price to strike): "≈ £6.30 ($7.99) 72% off". */
export function cardPrice(p: DisplayPrice, discountPct: number, region: RegionCode | null): BookPrice {
  const t = priceText(p, region);
  return {
    amount: t.amount,
    original: t.original,
    discount: discountPct > 0 ? `${discountPct}% off` : undefined,
    noRate: t.unconvertible ? t.currency : undefined,
  };
}

/**
 * The BookCard price for an offer. The struck list price is in the store's currency when the price is a
 * conversion, so it reads against the charged price in brackets: "≈ £6.30 ($7.99) 47% off $14.99".
 */
export function offerPrice(o: Offer, region: RegionCode | null): BookPrice {
  const t = priceText(o.price, region);
  const pct = shownDiscount(o);
  return {
    amount: t.amount,
    original: t.original,
    list: pct !== null ? formatMoney(t.original || o.list.unconvertible ? o.list.charged : o.list.display, region) : undefined,
    discount: pct !== null ? `${pct}% off` : undefined,
    noRate: t.unconvertible ? t.currency : undefined,
  };
}
