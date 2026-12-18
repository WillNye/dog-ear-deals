import type { CurrencyCode } from "../codes";
import { HEARTBEAT_MS } from "../constants";
import { observationKey } from "../match";
import type { CustomDeal, Minor, NewObservation, ObservationKey, PriceCandidate } from "../types";

export interface ActivePrice {
  observedAt: number; currency: CurrencyCode; listPrice: Minor; currentPrice: Minor; productUrl: string | null;
  customDeal: CustomDeal | null;
}

/** Compared as (type, details, overridePriceEnforcement); null is (null, null, false). */
function sameCustomDeal(a: CustomDeal | null, b: CustomDeal | null): boolean {
  return (a?.type ?? null) === (b?.type ?? null) &&
    (a?.details ?? null) === (b?.details ?? null) &&
    (a?.overridePriceEnforcement ?? false) === (b?.overridePriceEnforcement ?? false);
}

/**
 * Heartbeat/write rule (core inventory §11.18). Candidates are deduped by observationKey, last wins, kept at the
 * first occurrence's position. A row is written for a new key, a price, list price or currency change, a custom-deal
 * change, a URL change, or an active price at least HEARTBEAT_MS old. It is a heartbeat unless the price, currency or
 * custom deal changed.
 *
 * Deliberate divergence from the desktop app, which ignored a list-price change: the list is re-normalized every run
 * from whichever retailers priced the book, and offers take their discount from the stored list, so a stale list
 * faked or hid deals for up to 7 days. A list-only change is a heartbeat: the offer updates, but it is not new.
 */
export function planObservationWrites(
  active: ReadonlyMap<ObservationKey, ActivePrice>,
  cands: readonly PriceCandidate[],
  at: { runId: number; now: number }): NewObservation[] {
  const latest = new Map<ObservationKey, PriceCandidate>();
  for (const c of cands) latest.set(observationKey(c), c);

  const rows: NewObservation[] = [];
  for (const [key, c] of latest) {
    const prev = active.get(key);
    let isHeartbeat = false;
    if (prev !== undefined) {
      const priceChanged = c.currentPrice !== prev.currentPrice || c.currency !== prev.currency;
      const listChanged = c.listPrice !== prev.listPrice;
      const customChanged = !sameCustomDeal(c.customDeal, prev.customDeal);
      const urlChanged = c.productUrl !== prev.productUrl;
      const stale = at.now - prev.observedAt >= HEARTBEAT_MS;
      if (!(priceChanged || listChanged || customChanged || urlChanged || stale)) continue;
      isHeartbeat = !(priceChanged || customChanged);
    }
    rows.push({
      title: c.title, authors: c.authors, retailer: c.retailer, format: c.format,
      runId: at.runId, currency: c.currency, listPrice: c.listPrice, currentPrice: c.currentPrice,
      observedAt: at.now, isInternal: c.isInternal, isHeartbeat, productUrl: c.productUrl,
      customDeal: c.customDeal === null ? null : { ...c.customDeal },
    });
  }
  return rows;
}
