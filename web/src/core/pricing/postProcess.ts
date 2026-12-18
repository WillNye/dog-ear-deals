import { REGION_CURRENCY } from "../codes";
import type { CurrencyCode, RegionCode, RetailerCode } from "../codes";
import { convert, toDisplayPrice } from "../fx";
import { BookMatchIndex, formatKey } from "../match";
import { formatMoney } from "../money";
import type { CustomDeal, DealCriteria, FxRateSet, Memberships, Minor, Money, OwnedBook, PriceCandidate } from "../types";

export interface PostProcessContext {
  region: RegionCode; trackedRetailers: readonly RetailerCode[]; memberships: Memberships; criteria: DealCriteria;
  rates: FxRateSet | null; ownedKindle: readonly OwnedBook[];
}

export const WHISPERSYNC_DEAL_TYPE = "Whispersync";

const OWNED_DETAILS = "You already have the Kindle ebook, so add the Audible narration at the Whispersync price.";
const KU_DETAILS =
  "The Kindle ebook is free with Kindle Unlimited. Borrow it (add it to your library), then add the Audible narration " +
  "at the Whispersync price.";

/** A copy that shares nothing mutable with the input. */
function copy(c: PriceCandidate): PriceCandidate {
  return { ...c, customDeal: c.customDeal === null ? null : { ...c.customDeal } };
}

/**
 * A usable price in minor units. Alt prices, Kindle prices and list prices that fail it (NaN, fractional, negative)
 * are never applied, and an unusable current price never becomes a list price. An unusable current price itself is
 * passed through: upstream decoding (`toMinor`) rejects it before it gets here.
 */
function isMinor(x: Minor | null): x is Minor {
  return x !== null && Number.isSafeInteger(x) && x >= 0;
}

/** convert(), but a same-currency amount never needs rates and missing rates convert nothing else. */
function convertOrNull(m: Money, to: CurrencyCode, rates: FxRateSet | null): Money | null {
  if (m.currency === to) return { amount: m.amount, currency: to };
  return rates === null ? null : convert(m, to, rates);
}

/** Order: Audible Plus → list prices (converted values) → Whispersync → KU → Kobo Plus. Returns new objects. */
export function postProcess(cands: readonly PriceCandidate[], ctx: PostProcessContext): PriceCandidate[] {
  let out = applyAudiblePlus(cands, ctx);
  out = normalizeListPrices(out, ctx);
  out = applyWhispersync(out, ctx);
  out = applyKindleUnlimited(out, ctx);
  return applyKoboPlus(out, ctx);
}

/** A member's Audible Plus titles are free. */
export function applyAudiblePlus(c: readonly PriceCandidate[], ctx: PostProcessContext): PriceCandidate[] {
  const member = ctx.memberships.audiblePlus === true;
  return c.map((x) => {
    const r = copy(x);
    if (member && r.retailer === "audible" && r.audiblePlus) r.currentPrice = 0;
    return r;
  });
}

/**
 * Per formatKey group, every member's list becomes the cheapest positive list in the group (compared in the region's
 * currency and converted back), floored at its own current price. Lists that cannot be compared fall back to the
 * cheapest positive list in their own currency.
 */
export function normalizeListPrices(c: readonly PriceCandidate[], ctx: PostProcessContext): PriceCandidate[] {
  const out = c.map(copy);
  const groups = new Map<string, PriceCandidate[]>();
  for (const x of out) {
    const key = formatKey(x);
    const g = groups.get(key);
    if (g) g.push(x);
    else groups.set(key, [x]);
  }
  const target = REGION_CURRENCY[ctx.region];
  for (const group of groups.values()) {
    let min: { listPrice: Minor; currency: CurrencyCode; converted: Minor } | null = null;
    for (const x of group) {
      if (!(isMinor(x.listPrice) && x.listPrice > 0)) continue;
      const converted = convertOrNull({ amount: x.listPrice, currency: x.currency }, target, ctx.rates);
      if (converted !== null && (min === null || converted.amount < min.converted)) {
        min = { listPrice: x.listPrice, currency: x.currency, converted: converted.amount };
      }
    }
    for (const x of group) {
      let list: Minor | null = null;
      if (min !== null) {
        list = convertOrNull({ amount: min.listPrice, currency: min.currency }, x.currency, ctx.rates)?.amount ?? null;
      }
      if (list === null) {
        list = 0;
        for (const y of group) {
          if (y.currency === x.currency && isMinor(y.listPrice) && y.listPrice > 0 && (list === 0 || y.listPrice < list)) {
            list = y.listPrice;
          }
        }
      }
      x.listPrice = isMinor(x.currentPrice) ? Math.max(x.currentPrice, list) : list;
    }
  }
  return out;
}

/**
 * Prices an Audible title at the Whispersync narration price plus the Kindle ebook, when that is cheaper. The ebook
 * is free when owned on Kindle or in KU for a member; otherwise it is the cheapest Kindle price this run, and the
 * bundle must be within the max price. Replaces any retailer custom deal.
 */
export function applyWhispersync(c: readonly PriceCandidate[], ctx: PostProcessContext): PriceCandidate[] {
  const out = c.map(copy);
  const tracked = ctx.trackedRetailers;
  if (!tracked.includes("audible") || !tracked.includes("kindle") || ctx.region === "ca") return out;

  // Only a Kindle copy makes the ebook free: an ebook owned elsewhere has no Whispersync narration.
  const ownedKindle = new BookMatchIndex(ctx.ownedKindle.filter((o) => o.retailer === "kindle"));
  const kindleNow = new BookMatchIndex(out.filter((x) => x.retailer === "kindle"));
  const ku = ctx.memberships.kindleUnlimited === true;

  for (const b of out) {
    if (b.retailer !== "audible" || !isMinor(b.altPrice) || !isMinor(b.currentPrice)) continue;
    const alt = b.altPrice;

    let cost: Minor;
    let details: string;
    if (ownedKindle.has(b)) {
      cost = 0;
      details = OWNED_DETAILS;
    } else {
      const matches = kindleNow.matches(b);
      if (!matches.length) continue;
      if (ku && matches.some((k) => k.altPrice === 0)) {
        cost = 0;
        details = KU_DETAILS;
      } else {
        let cheapest: Minor | null = null;
        for (const k of matches) {
          if (!isMinor(k.currentPrice)) continue;
          const v = convertOrNull({ amount: k.currentPrice, currency: k.currency }, b.currency, ctx.rates);
          if (v !== null && (cheapest === null || v.amount < cheapest)) cheapest = v.amount;
        }
        if (cheapest === null) continue;
        cost = cheapest;
        details =
          `Buy the Kindle ebook (${formatMoney({ amount: cost, currency: b.currency }, ctx.region)}), ` +
          `then add the Audible narration (${formatMoney({ amount: alt, currency: b.currency }, ctx.region)}) ` +
          "at the Whispersync price. The price shown includes both.";
      }
    }

    const total = cost + alt;
    if (total >= b.currentPrice) continue;
    if (cost > 0) {
      const shown = toDisplayPrice({ amount: total, currency: b.currency }, ctx.region, ctx.rates);
      const max = ctx.criteria.maxPrice;
      if (!shown.unconvertible && shown.display.currency === max.currency && shown.display.amount > max.amount) continue;
    }

    b.currentPrice = total;
    const deal: CustomDeal = { type: WHISPERSYNC_DEAL_TYPE, details, overridePriceEnforcement: false };
    b.customDeal = deal;
  }
  return out;
}

/** A KU member's Kindle titles take their KU price (0) with no comparison. */
export function applyKindleUnlimited(c: readonly PriceCandidate[], ctx: PostProcessContext): PriceCandidate[] {
  const member = ctx.memberships.kindleUnlimited === true;
  return c.map((x) => {
    const r = copy(x);
    if (member && r.retailer === "kindle" && isMinor(r.altPrice)) r.currentPrice = r.altPrice;
    return r;
  });
}

/** A Kobo Plus member's Kobo titles take the member price when it is lower. */
export function applyKoboPlus(c: readonly PriceCandidate[], ctx: PostProcessContext): PriceCandidate[] {
  const member = ctx.memberships.koboPlus === true;
  return c.map((x) => {
    const r = copy(x);
    if (member && (r.retailer === "kobo_ebook" || r.retailer === "kobo_audiobook") && isMinor(r.altPrice) &&
      r.currentPrice > r.altPrice) {
      r.currentPrice = r.altPrice;
    }
    return r;
  });
}
