import type { RegionCode } from "../codes";
import { compareDisplayPrice, ratesAt, toDisplayPrice } from "../fx";
import type { DisplayPrice, FxRateSet, Offer, PriceObservation, PriceSummary } from "../types";

/** The first minimum by compareDisplayPrice, or null. */
function minBy<T>(items: readonly T[], price: (t: T) => DisplayPrice): T | null {
  let best: T | null = null;
  for (const t of items) if (best === null || compareDisplayPrice(price(t), price(best)) < 0) best = t;
  return best;
}

/** The first maximum by compareDisplayPrice, or null. */
function maxBy<T>(items: readonly T[], price: (t: T) => DisplayPrice): T | null {
  let best: T | null = null;
  for (const t of items) if (best === null || compareDisplayPrice(price(t), price(best)) > 0) best = t;
  return best;
}

/**
 * Book-detail summary. `current` prices are as given. `history` prices are converted at each observation's date
 * with `ratesAt(fx, observedAt)`, and `lowestEver` considers them together with the current prices.
 */
export function priceSummary(current: readonly Offer[], history: readonly PriceObservation[], region: RegionCode, fx: readonly FxRateSet[]): PriceSummary {
  const offerPrice = (o: Offer) => o.price;
  const lowest = minBy(current, offerPrice);
  const highest = maxBy(current, offerPrice);
  const past = history.map((h) => toDisplayPrice({ amount: h.currentPrice, currency: h.currency }, region, ratesAt(fx, h.observedAt)));
  const lowestEver = minBy([...current.map(offerPrice), ...past], (p) => p);
  return {
    lowestNow: lowest?.price ?? null,
    lowestNowRetailer: lowest?.observation.retailer ?? null,
    retailerCount: new Set(current.map((o) => o.observation.retailer)).size,
    lowestEver,
    highestNow: highest?.price ?? null,
    bestDiscountPct: current.length === 0 ? null : Math.max(...current.map((o) => o.discountPct)),
  };
}
