/** Price series: how the sample engine generates, stores and evolves prices for one book at one retailer. */
import { HEARTBEAT_MS, RETAILER_FORMAT } from "../../../core";
import type { BookKey, ConcreteFormat, CurrencyCode, CustomDeal, Minor, RetailerCode } from "../../../engine/api";
import { fromUsd, round99 } from "./money";
import { between, hash32, pick, rngFor } from "./random";
import { matchKey, slug } from "./text";
import { CURATED, DAY, HOUR, RUN1_AT, RUN2_AT, type Seg } from "./world";

/** One stored series. Points are a flat array of `[atSeconds, price, runId, isHeartbeat]`, times relative to the state's epoch. */
export interface StoredSeries {
  t: string; a: string; r: RetailerCode; f: ConcreteFormat; c: CurrencyCode; l: Minor; u: string | null; d: CustomDeal | null;
  p: number[];
}
export interface Point { at: number; price: Minor; runId: number; hb: boolean }
export const STRIDE = 4;

export function pointCount(s: StoredSeries): number {
  return s.p.length / STRIDE;
}
export function pointAt(s: StoredSeries, i: number, epoch: number): Point {
  const o = i * STRIDE;
  return { at: epoch + s.p[o] * 1000, price: s.p[o + 1], runId: s.p[o + 2], hb: s.p[o + 3] === 1 };
}
export function lastPoint(s: StoredSeries, epoch: number): Point | null {
  const n = pointCount(s);
  return n ? pointAt(s, n - 1, epoch) : null;
}
export function lastChange(s: StoredSeries, epoch: number): Point | null {
  for (let i = pointCount(s) - 1; i >= 0; i--) {
    const p = pointAt(s, i, epoch);
    if (!p.hb) return p;
  }
  return null;
}

/**
 * The write rule: a changed price is a new row; an unchanged one gets a heartbeat row once HEARTBEAT_MS has passed
 * since the last row; otherwise nothing is written.
 */
export function observe(s: StoredSeries, epoch: number, at: number, price: Minor, runId: number): "new" | "heartbeat" | null {
  const last = lastPoint(s, epoch);
  let kind: "new" | "heartbeat" | null;
  if (!last || last.price !== price) kind = "new";
  else if (at - last.at >= HEARTBEAT_MS) kind = "heartbeat";
  else kind = null;
  if (kind) s.p.push(Math.round((at - epoch) / 1000), price, runId, kind === "heartbeat" ? 1 : 0);
  return kind;
}

// ---- Profiles -------------------------------------------------------------------------------------------------------
const AVAILABILITY: Record<RetailerCode, number> = {
  audible: 0.92, kindle: 0.93, chirp: 0.62, librofm: 0.78, kobo_ebook: 0.85, kobo_audiobook: 0.7,
};
const LIST_TIERS: Record<ConcreteFormat, number[]> = {
  audiobook: [1495, 1799, 1995, 1999, 2299, 2499, 2799, 2995],
  ebook: [799, 999, 1199, 1299, 1399, 1499, 1699],
};
const DOMAIN: Record<RetailerCode, string> = {
  audible: "https://www.audible.com/pd/",
  kindle: "https://www.amazon.com/dp/",
  chirp: "https://www.chirpbooks.com/audiobooks/",
  librofm: "https://libro.fm/audiobooks/",
  kobo_ebook: "https://www.kobo.com/us/en/ebook/",
  kobo_audiobook: "https://www.kobo.com/us/en/audiobook/",
};

export interface Profile { available: boolean; currency: CurrencyCode; list: Minor; url: string; deal: CustomDeal | null; curated: Seg[] | null }

export function profileFor(seed: number, book: BookKey, retailer: RetailerCode, regionCurrency: CurrencyCode): Profile {
  const format = RETAILER_FORMAT[retailer];
  const url = `${DOMAIN[retailer]}${slug(book.title)}-${(hash32(`${seed}${book.title}${retailer}`) % 1e6).toString(36)}`;
  const curated = CURATED.get(matchKey(book));
  if (curated) {
    const c = curated.find((x) => x.retailer === retailer);
    if (!c) return { available: false, currency: regionCurrency, list: 0, url, deal: null, curated: null };
    const currency = c.currency ?? regionCurrency;
    const conv = (usd: number) => (c.currency || currency === "USD" ? usd : fromUsd(usd, currency));
    return {
      available: true, currency, list: conv(c.list), url, deal: c.deal ?? null,
      curated: [[-90 * 24, conv(c.list)], ...c.segs.map(([h, p]): Seg => [h, conv(p)])],
    };
  }
  const r = rngFor(seed, "profile", matchKey(book), retailer);
  const available = r() < AVAILABILITY[retailer];
  const base = pick(rngFor(seed, "list", matchKey(book), format), LIST_TIERS[format]);
  const bump = retailer.startsWith("kobo") && r() < 0.2 ? 100 : 0;
  const currency: CurrencyCode = regionCurrency === "USD" && retailer.startsWith("kobo") && r() < 0.1 ? "CAD" : regionCurrency;
  const list = currency === "USD" ? base + bump : fromUsd(base + bump, currency);
  const deal: CustomDeal | null = retailer === "audible" && r() < 0.04
    ? { type: "Daily Deal", details: "Today only", overridePriceEnforcement: false }
    : retailer === "chirp" && r() < 0.06 ? { type: "Limited-time deal", details: null, overridePriceEnforcement: false } : null;
  return { available, currency, list, url, deal, curated: null };
}

export function newSeries(book: BookKey, retailer: RetailerCode, p: Profile): StoredSeries {
  return { t: book.title, a: book.authors, r: retailer, f: RETAILER_FORMAT[retailer], c: p.currency, l: p.list, u: p.url, d: p.deal, p: [] };
}

const sale = (list: Minor, depth: number, c: CurrencyCode) => Math.min(list, round99(list * (1 - depth), c));

/** Ninety days of history up to the two past runs (run ids 1 and 2; older daily checks use run id 0). */
export function fillPrehistory(seed: number, s: StoredSeries, profile: Profile, epoch: number, qualifies: (price: Minor) => boolean): void {
  const segs: [number, Minor][] = profile.curated
    ? profile.curated.map(([h, p]) => [h * HOUR, p])
    : randomWalk(seed, s, qualifies);
  const priceAt = (t: number) => {
    let price = segs[0][1];
    for (const [at, p] of segs) if (at <= t) price = p;
    return price;
  };
  for (let d = 90; d >= 2; d--) {
    const t = -d * DAY - 5 * HOUR;
    observe(s, epoch, epoch + t, priceAt(t), 0);
  }
  observe(s, epoch, epoch + RUN1_AT, priceAt(RUN1_AT), 1);
  observe(s, epoch, epoch + RUN2_AT, priceAt(RUN2_AT), 2);
}

function randomWalk(seed: number, s: StoredSeries, qualifies: (price: Minor) => boolean): [number, Minor][] {
  const r = rngFor(seed, "walk", s.t, s.a, s.r);
  let price = r() < 0.25 ? sale(s.l, between(r, 0.1, 0.25), s.c) : s.l;
  const segs: [number, Minor][] = [[-90 * DAY, price]];
  let t = -90 * DAY;
  for (;;) {
    const deep = price < s.l * 0.6;
    t += (deep ? between(r, 2, 8) : between(r, 4, 30)) * DAY;
    if (t >= RUN1_AT - 6 * HOUR) break;
    if (price === s.l) price = r() < 0.45 ? sale(s.l, between(r, 0.5, 0.85), s.c) : sale(s.l, between(r, 0.1, 0.3), s.c);
    else price = r() < 0.75 ? s.l : sale(s.l, between(r, 0.1, 0.3), s.c);
    segs.push([t, price]);
  }
  // Only the curated books are deals today, so the Deals screen matches the mockups.
  if (qualifies(price)) segs.push([Math.max(segs[segs.length - 1][0] + HOUR, -3 * DAY), s.l]);
  return segs;
}

/** First price seen for a series with no history (a fresh device's first check). */
export function initialPrice(seed: number, s: StoredSeries, profile: Profile, deepChance: number): Minor {
  if (profile.curated) return profile.curated[profile.curated.length - 1][1];
  const r = rngFor(seed, "initial", s.t, s.a, s.r);
  const roll = r();
  if (roll < deepChance) return sale(s.l, between(r, 0.6, 0.85), s.c);
  if (roll < deepChance + 0.15) return sale(s.l, between(r, 0.1, 0.25), s.c);
  return s.l;
}

/** Price seen by run `runId`, given the previous one. Curated books hold their price. */
export function nextPrice(seed: number, s: StoredSeries, curated: boolean, runId: number, previous: Minor): Minor {
  if (curated) return previous;
  const r = rngFor(seed, "live", s.t, s.a, s.r, runId);
  const roll = r();
  if (previous < s.l * 0.6) return roll < 0.3 ? s.l : previous;
  if (previous === s.l) {
    if (roll < 0.009) return sale(s.l, between(r, 0.6, 0.85), s.c);
    if (roll < 0.035) return sale(s.l, between(r, 0.1, 0.3), s.c);
    return previous;
  }
  if (roll < 0.2) return s.l;
  if (roll < 0.23) return sale(s.l, between(r, 0.6, 0.85), s.c);
  return previous;
}
