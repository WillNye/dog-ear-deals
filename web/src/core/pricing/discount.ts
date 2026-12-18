import type { RegionCode } from "../codes";
import { toDisplayPrice } from "../fx";
import type { DealCriteria, DisplayPrice, FxRateSet, Minor, Offer, PriceObservation } from "../types";

/** Exact integer math: 100 when current is 0; 0 when list ≤ 0; else floor((list - current) * 100 / list). */
export function discountPct(listPrice: Minor, currentPrice: Minor): number {
  if (currentPrice === 0) return 100;
  if (listPrice <= 0) return 0;
  return Math.floor(((listPrice - currentPrice) * 100) / listPrice);
}

/**
 * An override always qualifies. Otherwise the discount must reach the minimum, and the display price must be within
 * the max price. The max-price test is skipped for unconvertible prices and for a display currency other than the
 * criteria's.
 */
export function isQualifying(
  o: { price: DisplayPrice; discountPct: number; overridePriceEnforcement: boolean },
  c: DealCriteria,
): boolean {
  if (o.overridePriceEnforcement) return true;
  if (o.discountPct < c.minDiscountPct) return false;
  const d = o.price.display;
  return o.price.unconvertible || d.currency !== c.maxPrice.currency || d.amount <= c.maxPrice.amount;
}

export function toOffer(o: PriceObservation, foundAt: number, region: RegionCode, rates: FxRateSet | null, c: DealCriteria): Offer {
  const price = toDisplayPrice({ amount: o.currentPrice, currency: o.currency }, region, rates);
  const list = toDisplayPrice({ amount: o.listPrice, currency: o.currency }, region, rates);
  const pct = discountPct(o.listPrice, o.currentPrice);
  const overridePriceEnforcement = o.customDeal?.overridePriceEnforcement ?? false;
  return {
    observation: o,
    price,
    list,
    discountPct: pct,
    qualifies: isQualifying({ price, discountPct: pct, overridePriceEnforcement }, c),
    foundAt,
  };
}
