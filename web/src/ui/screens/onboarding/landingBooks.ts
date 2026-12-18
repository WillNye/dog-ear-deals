/**
 * The real books the landing page and the setup frame show, with cover art from Amazon's image CDN (allowed by the
 * CSP's img-src). Covers are never copied into the repo: if one fails to load, Cover falls back to a typographic cover.
 * Prices shown with these books are examples only, never live prices.
 */
import { CURRENCY_DIGITS } from "../../../core";
import type { CurrencyCode, Money, RegionCode } from "../../../engine/api";
import { listJoin } from "../../components";
import { storeAvailable, type StoreId } from "./flow";
import { REGION_OPTIONS } from "./format";

export interface LandingBook {
  title: string;
  author: string;
  /** Kindle edition cover, 450px tall (the `_SY450_` size on m.media-amazon.com). */
  cover: string;
}

const cover = (id: string) => `https://m.media-amazon.com/images/I/${id}._SY450_.jpg`;

/** Found with anonymous Kindle store searches; each URL checked to return an image. */
export const BOOKS = {
  monteCristo: { title: "The Count of Monte Cristo", author: "Alexandre Dumas", cover: cover("71GXK01ai4L") },
  pride: { title: "Pride and Prejudice", author: "Jane Austen", cover: cover("81Scutrtj4L") },
  dcc: { title: "Dungeon Crawler Carl", author: "Matt Dinniman", cover: cover("81XbhUrUsBL") },
  acotar: { title: "A Court of Thorns and Roses", author: "Sarah J. Maas", cover: cover("817DMUyHZUL") },
  fourthWing: { title: "Fourth Wing", author: "Rebecca Yarros", cover: cover("914HWd0RxsL") },
  hailMary: { title: "Project Hail Mary", author: "Andy Weir", cover: cover("81mpYNTj6SL") },
  loveHypothesis: { title: "The Love Hypothesis", author: "Ali Hazelwood", cover: cover("91qR-HpQtyL") },
} as const satisfies Record<string, LandingBook>;

/** The shelf on the landing page: classics and current favourites, in display order. */
export const SHELF: readonly LandingBook[] = [
  BOOKS.monteCristo, BOOKS.fourthWing, BOOKS.pride, BOOKS.hailMary, BOOKS.acotar, BOOKS.dcc, BOOKS.loveHypothesis,
];

/** Rough US-dollar equivalents, only to write example prices in the visitor's currency. Not exchange rates. */
const PER_USD: Readonly<Record<CurrencyCode, number>> = {
  USD: 1, CAD: 1.4, GBP: 0.8, EUR: 0.9, AUD: 1.5, NZD: 1.7, JPY: 150, INR: 85, BRL: 5.5,
};

/**
 * An illustrative shelf price in `currency`, from a US price in cents: "x.99" prices for two-digit currencies, whole
 * tens of yen. Only for labelled examples.
 */
export function examplePrice(usdCents: number, currency: CurrencyCode): Money {
  const major = (usdCents / 100) * PER_USD[currency];
  if (CURRENCY_DIGITS[currency] === 0) return { amount: Math.max(10, Math.round(major / 10) * 10), currency };
  return { amount: Math.max(99, Math.round(major) * 100 - 1), currency };
}

/** Whole percent off, rounded down so an example never overstates the saving. */
export function percentOff(price: Money, list: Money): number {
  return Math.floor(((list.amount - price.amount) / list.amount) * 100);
}

export const REPO_URL = "https://github.com/WillNye/dog-ear-deals";

const REGION_SHORT: Readonly<Record<RegionCode, string>> = {
  us: "the US", ca: "Canada", uk: "the UK", au: "Australia", fr: "France", de: "Germany", it: "Italy", es: "Spain",
  jp: "Japan", in: "India", br: "Brazil",
};

/** Where a store sells, for the landing page: "All 11 regions", "Every region but Brazil", "The US and Canada". */
export function storeReach(store: StoreId): string {
  const all = REGION_OPTIONS.map((o) => o.code);
  const inside = all.filter((r) => storeAvailable(store, r));
  const outside = all.filter((r) => !storeAvailable(store, r));
  if (!outside.length) return `All ${all.length} regions`;
  if (outside.length <= 2) return `Every region but ${listJoin(outside.map((r) => REGION_SHORT[r]))}`;
  const text = listJoin(inside.map((r) => REGION_SHORT[r]));
  return text.charAt(0).toUpperCase() + text.slice(1);
}
