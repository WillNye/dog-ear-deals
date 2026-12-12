/**
 * Deals screen formatting: converted prices and deal ids. Money itself, the discount rule, and dates and times are the
 * shared ones (ui/components).
 */
import type { BookKey, ConcreteFormat, DisplayPrice, Offer, RegionCode } from "../../../engine/api";
import { decodeBookKey, encodeBookKey, formatMoney, shownDiscount, type BookPrice } from "../../components";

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

export function priceText(p: DisplayPrice, region: RegionCode): PriceText {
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

/** The shortest honest price, "≈ £6.30" or "$4.99", for tight running text ("also: Kobo ≈ £2.35"). */
export function shortPrice(p: DisplayPrice, region: RegionCode): string {
  const t = priceText(p, region);
  return t.original ? `≈ ${t.amount}` : t.amount;
}

/** True when one of these offers was found by that run (the contract's Latest: non-heartbeat rows with its id). */
export function foundInRun(offers: readonly Offer[], runId: number | null): boolean {
  return runId !== null && offers.some((o) => !o.observation.isHeartbeat && o.observation.runId === runId);
}

/**
 * The BookCard price for an offer. The struck list price is in the store's currency when the price is a
 * conversion, so it reads against the charged price in brackets: "≈ £6.30 ($7.99) 47% off $14.99".
 */
export function offerPrice(o: Offer, region: RegionCode): BookPrice {
  const t = priceText(o.price, region);
  const pct = shownDiscount(o);
  return {
    amount: t.amount,
    original: t.original,
    list: pct !== null ? formatMoney(t.original || o.list.unconvertible ? o.list.charged : o.list.display, region) : undefined,
    discount: pct !== null ? `${pct}% off` : undefined,
  };
}

// ---- deal ids ------------------------------------------------------------------------------------------------------

export interface DealRef extends BookKey {
  format: ConcreteFormat;
}

/** One deal card's identity (book and format): "<book key>.<format>". Also the `deal` URL param. */
export function dealId(d: DealRef): string {
  return `${encodeBookKey(d)}.${d.format}`;
}

export function parseDealId(s: string | null): DealRef | null {
  if (!s) return null;
  const dot = s.lastIndexOf(".");
  const format = s.slice(dot + 1);
  if (dot < 1 || (format !== "audiobook" && format !== "ebook")) return null;
  const key = decodeBookKey(s.slice(0, dot));
  return key ? { ...key, format } : null;
}
