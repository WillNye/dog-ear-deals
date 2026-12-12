import { ANONYMOUS_PRICING, FORMAT_LABEL, RETAILERS, RETAILER_FORMAT, RETAILER_LABEL, RETAILER_PROVIDER, RETAILER_REGIONS } from "../../../core/codes";
import type {
  BookDetail, ConcreteFormat, ConnectionView, DealCriteria, DisplayPrice, HistoryRange, Minor, Offer, RegionCode,
  RetailerCode, Settings,
} from "../../../engine/api";
import { formatMoneyShort } from "./money";

/** Why a retailer row does or doesn't count as a deal. */
export type RowReason =
  | { kind: "best" }
  | { kind: "qualifies" }
  | { kind: "aboveMax" }
  | { kind: "belowDiscount"; pct: number }
  | { kind: "noDiscount" }
  /** The store gave no list price, so there is no discount to judge. */
  | { kind: "noList" }
  | { kind: "owned" }
  /** The format is owned at another store, so nothing is watched here. */
  | { kind: "ownedFormat" }
  | { kind: "notInRegion" }
  | { kind: "unavailable" };

export interface PriceRow {
  retailer: RetailerCode;
  offer: Offer | null;
  reason: RowReason;
  /** Chirp tracked without a sign-in: we can't see what the user owns there. */
  ownershipUnknown: boolean;
}

/** "ebook" / "audiobook", for running text ("You own the ebook on Kindle"). */
export function formatNoun(f: ConcreteFormat): string {
  return f === "ebook" ? "ebook" : "audiobook";
}

/** "Audiobook" / "Ebook", for the format switch (the mockup spells it "Ebook"). */
export function formatTitle(f: ConcreteFormat): string {
  return f === "ebook" ? "Ebook" : FORMAT_LABEL[f];
}

/** True when the store gave a real list price for this offer: positive, in the price's own currency. */
export function listKnown(o: Offer): boolean {
  return o.list.charged.amount > 0 && o.list.charged.currency === o.price.charged.currency;
}

/**
 * The discount to show, or null: only with a known list price above the price (the Deals rule, so a missing or zero
 * list price never shows a stamp, a struck price or a "−%").
 */
export function shownDiscount(o: Offer): number | null {
  if (!listKnown(o)) return null;
  return o.discountPct > 0 && o.list.charged.amount > o.price.charged.amount ? o.discountPct : null;
}

/** The same rule for one history point (list and price are always in the same charged currency there). */
export function pointDiscount(list: Minor, current: Minor): number | null {
  if (list <= 0 || current >= list) return null;
  const pct = Math.floor(((list - current) * 100) / list);
  return pct > 0 ? pct : null;
}

function reasonFor(o: Offer, criteria: DealCriteria): RowReason {
  if (o.qualifies) return { kind: "qualifies" };
  if (!listKnown(o)) return { kind: "noList" };
  if (shownDiscount(o) === null) return { kind: "noDiscount" };
  if (o.discountPct < criteria.minDiscountPct) return { kind: "belowDiscount", pct: o.discountPct };
  // Unconvertible prices skip the max-price test (contract §2.4), so above-max only applies to converted values.
  if (!o.price.unconvertible && o.price.display.amount > criteria.maxPrice.amount) return { kind: "aboveMax" };
  // A price that fails neither test by our reading: the engine's word is final, so call it the closest reason.
  return { kind: "aboveMax" };
}

/**
 * One row per tracked retailer that sells this format, priced ones first (the engine's display order), then the
 * ones without a price. Retailers in `offers` are always shown, even if the settings no longer list them.
 */
export function priceRows(detail: BookDetail, settings: Settings, connections: ConnectionView[]): PriceRow[] {
  const format = detail.format;
  const connected = new Set(connections.filter((c) => c.state === "connected").map((c) => c.provider));
  const ownedHere = new Set(detail.owned.filter((o) => o.format === format).map((o) => o.retailer));
  const formatOwned = ownedHere.size > 0;
  const unknown = (r: RetailerCode) => ANONYMOUS_PRICING.includes(r) && !connected.has(RETAILER_PROVIDER[r]);

  const rows: PriceRow[] = [];
  let bestTaken = false;
  for (const offer of detail.offers) {
    const r = offer.observation.retailer;
    let reason: RowReason;
    if (ownedHere.has(r)) reason = { kind: "owned" };
    // The format is already owned elsewhere: the price is plain information, never a deal (the engine's
    // `qualifies` doesn't look at ownership).
    else if (formatOwned) reason = { kind: "ownedFormat" };
    else {
      reason = reasonFor(offer, settings.criteria);
      if (reason.kind === "qualifies" && !bestTaken) {
        reason = { kind: "best" };
        bestTaken = true;
      }
    }
    rows.push({ retailer: r, offer, reason, ownershipUnknown: unknown(r) && reason.kind !== "owned" });
  }
  const priced = new Set(rows.map((x) => x.retailer));
  for (const r of RETAILERS) {
    if (priced.has(r) || RETAILER_FORMAT[r] !== format || !settings.trackedRetailers.includes(r)) continue;
    let reason: RowReason;
    if (ownedHere.has(r)) reason = { kind: "owned" };
    else if (formatOwned) reason = { kind: "ownedFormat" };
    else if (!RETAILER_REGIONS[r].includes(settings.region)) reason = { kind: "notInRegion" };
    else reason = { kind: "unavailable" };
    rows.push({ retailer: r, offer: null, reason, ownershipUnknown: false });
  }
  return rows;
}

/** The row's one-line explanation, as in the mockup's price card states. */
export function reasonText(row: PriceRow, criteria: DealCriteria, region: RegionCode): string {
  const r = row.reason;
  switch (r.kind) {
    case "best":
      return "Qualifies · best price";
    case "qualifies":
      return "Qualifies";
    case "aboveMax":
      return `Above your ${formatMoneyShort(criteria.maxPrice, region)} limit`;
    case "belowDiscount":
      return `Only ${r.pct}% off · you want ${criteria.minDiscountPct}%+`;
    case "noDiscount":
      return "At list price";
    case "noList":
      return "No list price to compare";
    case "owned":
      return `In your ${RETAILER_LABEL[row.retailer]} library`;
    case "ownedFormat":
      return `You already own the ${formatNoun(RETAILER_FORMAT[row.retailer])}`;
    case "notInRegion":
      return "Not sold in your region";
    case "unavailable":
      return "No price here right now";
  }
}

export function isGoodReason(r: RowReason): boolean {
  return r.kind === "best" || r.kind === "qualifies" || r.kind === "owned" || r.kind === "ownedFormat";
}

/** A deal row: the only rows that get the fold, the BEST stamp and the tangerine discount stamp. */
export function isDealReason(r: RowReason): boolean {
  return r.kind === "best" || r.kind === "qualifies";
}

/** The store's short name where the format is already clear (links, chart): "Kobo" for both Kobo stores. */
export function storeName(r: RetailerCode): string {
  return r === "kobo_ebook" || r === "kobo_audiobook" ? "Kobo" : RETAILER_LABEL[r];
}

/** True when the shown format is owned at any store: nothing on screen may present it as a deal. */
export function formatIsOwned(detail: BookDetail): boolean {
  return detail.owned.some((o) => o.format === detail.format);
}

/** "Under $8 · 30%+ off" (phone) and "under $8 and 30%+ off" (desktop) both read from these parts. */
export function ruleParts(criteria: DealCriteria, region: RegionCode): { max: string; pct: string } {
  return { max: formatMoneyShort(criteria.maxPrice, region), pct: `${criteria.minDiscountPct}%+ off` };
}

/** Owned formats grouped for the note: [{ format: "ebook", retailers: ["kindle"] }]. */
export function ownedGroups(detail: BookDetail): { format: ConcreteFormat; retailers: RetailerCode[] }[] {
  const out: { format: ConcreteFormat; retailers: RetailerCode[] }[] = [];
  for (const f of ["audiobook", "ebook"] as const) {
    const retailers = RETAILERS.filter((r) => detail.owned.some((o) => o.format === f && o.retailer === r));
    if (retailers.length) out.push({ format: f, retailers });
  }
  return out;
}

/** "Kindle", "Kindle and Kobo eBooks", "Audible, Chirp and Libro.fm". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// ---- Price summary extras ------------------------------------------------------------------------------------------

export const RANGE_LABEL: Record<HistoryRange, string> = { "90d": "90 days", "1y": "1 year", all: "All time" };

/** Convertible display values only: an unconvertible price is in another currency and can't be compared. */
function comparable(p: DisplayPrice, currency: string): boolean {
  return !p.unconvertible && p.display.currency === currency;
}

const DAY = 86_400_000;
export const TYPICAL_DAYS = 90;

/**
 * The typical price: a time-weighted median over the last 90 days, whatever range is loaded (1 year and All
 * contain those days). Each price counts for as long as it held: from its point (or the window's start, for the
 * price already holding then) until the store's next point, or until now while the store still has an offer. A
 * store with no current offer stops at its last point. A one-day dip doesn't drag it down. Null with no comparable
 * prices in the window; `converted` when the median price itself was a converted one.
 */
export function typicalPrice(detail: BookDetail, currency: string, now: number): { amount: number; converted: boolean } | null {
  const from = now - TYPICAL_DAYS * DAY;
  const live = new Set(detail.offers.map((o) => o.observation.retailer));
  const spans: { v: number; w: number; converted: boolean }[] = [];
  for (const s of detail.history) {
    const pts = [...s.points].sort((a, b) => a.at - b.at);
    pts.forEach((p, i) => {
      if (!comparable(p.current, currency)) return;
      const next = i + 1 < pts.length ? pts[i + 1].at : live.has(s.retailer) ? Math.max(now, p.at) : p.at;
      const start = Math.max(p.at, from);
      const until = Math.min(next, now);
      if (until <= start) return;
      spans.push({ v: p.current.display.amount, w: until - start, converted: p.current.converted });
    });
  }
  if (!spans.length) return null;
  spans.sort((a, b) => a.v - b.v);
  const half = spans.reduce((t, x) => t + x.w, 0) / 2;
  let acc = 0;
  for (const x of spans) {
    acc += x.w;
    if (acc >= half) return { amount: x.v, converted: x.converted };
  }
  const last = spans[spans.length - 1];
  return { amount: last.v, converted: last.converted };
}

/**
 * The list price most offers agree on (list prices are normalised across retailers), else the newest history list.
 * With `charged`, a list in that charged currency (for a chart drawn in a store's own currency).
 */
export function listPrice(detail: BookDetail, currency: string, charged = false): DisplayPrice | null {
  const fits = (p: DisplayPrice) => p.charged.amount > 0 && (charged ? p.charged.currency === currency : comparable(p, currency));
  const amount = (p: DisplayPrice) => (charged ? p.charged.amount : p.display.amount);
  const counts = new Map<number, { n: number; p: DisplayPrice }>();
  for (const o of detail.offers) {
    if (!fits(o.list)) continue;
    const k = amount(o.list);
    const c = counts.get(k);
    counts.set(k, { n: (c?.n ?? 0) + 1, p: c?.p ?? o.list });
  }
  let best: { n: number; p: DisplayPrice } | null = null;
  for (const c of counts.values()) if (!best || c.n > best.n || (c.n === best.n && amount(c.p) > amount(best.p))) best = c;
  if (best) return best.p;
  let newest: { at: number; p: DisplayPrice } | null = null;
  for (const s of detail.history) {
    for (const pt of s.points) {
      if (fits(pt.list) && (!newest || pt.at > newest.at)) newest = { at: pt.at, p: pt.list };
    }
  }
  return newest?.p ?? null;
}

/** Where and when the lowest-ever price was seen, when it falls inside the loaded history. */
export function lowestSeenAt(detail: BookDetail, currency: string): { retailer: RetailerCode; at: number } | null {
  const low = detail.summary.lowestEver;
  if (!low) return null;
  let hit: { retailer: RetailerCode; at: number } | null = null;
  for (const s of detail.history) {
    for (const p of s.points) {
      if (!p.isHeartbeat && comparable(p.current, currency) && p.current.display.amount === low.display.amount) {
        if (!hit || p.at < hit.at) hit = { retailer: s.retailer, at: p.at };
      }
    }
  }
  return hit;
}

/** When prices were last checked: the newest observation behind the current offers. */
export function lastChecked(detail: BookDetail): number | null {
  let at: number | null = null;
  for (const o of detail.offers) if (at === null || o.observation.observedAt > at) at = o.observation.observedAt;
  return at;
}
