// Builders for book-details tests (not shipped: only *.test.tsx import this).
import type {
  BookDetail, ConnectionView, CurrencyCode, DisplayPrice, HistoryPoint, Offer, RetailerCode, Settings,
} from "../../../engine/api";
import { RETAILER_FORMAT } from "../../../core/codes";
import { RETAILER_HOSTS } from "../../components/storeUrl";

export const DAY = 86_400_000;
export const NOW = Date.UTC(2026, 11, 11, 15, 0);

export function price(amount: number, currency: CurrencyCode = "USD", o: Partial<DisplayPrice> = {}): DisplayPrice {
  const charged = { amount, currency };
  return { charged, display: charged, converted: false, unconvertible: false, ratesDate: "2026-12-11", ...o };
}

/** A price charged in `charged` currency and shown converted to `display`. */
export function converted(displayAmount: number, displayCurrency: CurrencyCode, chargedAmount: number, chargedCurrency: CurrencyCode): DisplayPrice {
  return {
    charged: { amount: chargedAmount, currency: chargedCurrency },
    display: { amount: displayAmount, currency: displayCurrency },
    converted: true,
    unconvertible: false,
    ratesDate: "2026-12-11",
  };
}

export function offer(retailer: RetailerCode, current: DisplayPrice, list: DisplayPrice, o: Partial<Offer> = {}, url: string | null = `https://www.${RETAILER_HOSTS[retailer][0]}/book`): Offer {
  const l = list.charged.amount;
  const c = current.charged.amount;
  const discountPct = c === 0 ? 100 : l <= 0 ? 0 : Math.floor(((l - c) * 100) / l);
  return {
    observation: {
      id: 1, runId: 1, retailer, format: RETAILER_FORMAT[retailer], title: "The Lighthouse Cartographer", authors: "Mara Ellison",
      currency: current.charged.currency, listPrice: l, currentPrice: c, observedAt: NOW - 2 * 3_600_000, isInternal: false,
      isHeartbeat: false, productUrl: url, customDeal: null,
    },
    price: current,
    list,
    discountPct,
    qualifies: false,
    foundAt: NOW - DAY,
    ...o,
  };
}

export function point(at: number, current: DisplayPrice, list: DisplayPrice, isHeartbeat = false): HistoryPoint {
  return { at, current, list, isHeartbeat };
}

export function detail(o: Partial<BookDetail> = {}): BookDetail {
  const list = price(1799);
  const offers = [
    offer("librofm", price(499), list, { qualifies: true }),
    offer("audible", price(749), list, { qualifies: true }),
    offer("chirp", price(899), list, { observation: { ...offer("chirp", price(899), list).observation, customDeal: { type: "Limited-time deal", details: "Sale ends Dec 13", overridePriceEnforcement: false } } }),
    offer("kobo_audiobook", converted(1780, "USD", 2449, "CAD"), converted(1780, "USD", 2449, "CAD")),
  ];
  return {
    title: "The Lighthouse Cartographer",
    authors: "Mara Ellison",
    imageUrl: null,
    format: "audiobook",
    formats: ["audiobook"],
    tbrFormats: ["any"],
    owned: [{ retailer: "kindle", format: "ebook" }],
    origins: [
      { origin: "export:1", kind: "export", label: "StoryGraph" },
      { origin: "retailer:audible", kind: "retailer", label: "Audible wishlist" },
    ],
    muted: false,
    offers,
    summary: {
      lowestNow: price(499), lowestNowRetailer: "librofm", retailerCount: 4, lowestEver: price(399), highestNow: converted(1780, "USD", 2449, "CAD"),
      bestDiscountPct: 72,
    },
    history: [
      { retailer: "audible", points: [point(NOW - 80 * DAY, price(1799), list), point(NOW - 3 * DAY, price(749), list)] },
      { retailer: "chirp", points: [point(NOW - 80 * DAY, price(1799), list), point(NOW - 31 * DAY, price(399), list), point(NOW - 29 * DAY, price(1799), list), point(NOW - 2 * DAY, price(899), list)] },
      { retailer: "librofm", points: [point(NOW - 80 * DAY, price(1799), list), point(NOW - DAY, price(499), list)] },
    ],
    range: "90d",
    ratesDate: "2026-12-11",
    ...o,
  };
}

export function settings(o: Partial<Settings> = {}): Settings {
  return {
    region: "us",
    trackedRetailers: ["audible", "kindle", "chirp", "librofm", "kobo_ebook", "kobo_audiobook"],
    criteria: { maxPrice: { amount: 800, currency: "USD" }, minDiscountPct: 30 },
    memberships: { kindleUnlimited: false, audiblePlus: false, koboPlus: false },
    onboarding: { status: "finished", step: "first_check", sourcesPicked: [], updatedAt: 0 },
    ...o,
  };
}

export function connections(chirp: "connected" | "disconnected" = "disconnected"): ConnectionView[] {
  return [
    { provider: "amazon", retailers: ["audible", "kindle"], state: "connected", label: null, pending: null },
    { provider: "chirp", retailers: ["chirp"], state: chirp, label: null, pending: null },
    { provider: "librofm", retailers: ["librofm"], state: "connected", label: null, pending: null },
    { provider: "kobo", retailers: ["kobo_ebook", "kobo_audiobook"], state: "connected", label: null, pending: null },
  ];
}
