import { describe, expect, it } from "vitest";
import {
  CURRENCIES, decodeIncremental, decodeKoboActivation, decodeKoboPollStatus, decodeLibraryItem, decodeLibraryState,
  decodeLookupOutcome, decodeOnlyOnSale, decodePriceOutcome, decodeRemoved, decodeWishlistItem, digitsOnly, fallbackCurrency,
} from "./decode";

// Wire shapes as Plan 2's proxy serializes them (contracts.py `PriceOutcome`, `MatchOutcome`): every key present,
// null where unset.
const priced = { key: "b0123456789abcdef", retailer: "audible", format: "audiobook", status: "priced", reason: null,
  currency: "USD", listPrice: 1999, currentPrice: 799, altPrice: null, plusCatalog: false,
  productUrl: "https://www.audible.com/pd/x", imageUrl: null };
const unknown = { ...priced, status: "unknown", reason: "not_found", currency: null, listPrice: null, currentPrice: null,
  plusCatalog: null, productUrl: null };

const libraryItem = { title: "Dune: Messiah", authors: "Frank Herbert", retailer: "kobo_ebook", format: "ebook",
  ebookAsin: null, audiobookIsbn: "9780.0", imageUrl: null };

describe("decodePriceOutcome", () => {
  it("decodes a priced outcome into the engine's field names", () => {
    expect(decodePriceOutcome(priced)).toEqual({ kind: "priced", ref: "b0123456789abcdef", retailer: "audible",
      format: "audiobook", currency: "USD", listMinor: 1999, currentMinor: 799, altMinor: null, audiblePlus: false,
      productUrl: "https://www.audible.com/pd/x", imageUrl: null, customDeal: null, reason: null });
  });
  it("reads plusCatalog as audiblePlus, and treats absent nullable fields as null", () => {
    expect(decodePriceOutcome({ ...priced, plusCatalog: true })?.audiblePlus).toBe(true);
    const sparse: Record<string, unknown> = { ...priced };
    for (const k of ["altPrice", "plusCatalog", "imageUrl", "reason"]) delete sparse[k];
    expect(decodePriceOutcome(sparse)).toMatchObject({ altMinor: null, audiblePlus: false, imageUrl: null, reason: null });
  });
  it.each([
    ["float price", { ...priced, currentPrice: 7.99 }], ["negative", { ...priced, listPrice: -1 }],
    ["priced without current", { ...priced, currentPrice: null }], ["bad status", { ...priced, status: "maybe" }],
    ["bad retailer", { ...priced, retailer: "nook" }], ["not an object", "x"],
    ["string price", { ...priced, listPrice: "1999" }], ["non-boolean plusCatalog", { ...priced, plusCatalog: "no" }],
    ["missing key", { ...priced, key: undefined }], ["null", null], ["an array", [priced]],
    ["format that doesn't fit the retailer", { ...priced, format: "ebook" }], ["missing format", { ...priced, format: undefined }],
    ["unknown reason", { ...unknown, reason: "gone" }], ["unknown outcome with a price", { ...unknown, currentPrice: 100 }],
    ["the old contract shape", { kind: "priced", ref: "r1", retailer: "audible", currency: "USD", currentMinor: 799 }],
  ])("rejects %s", (_n, data) => expect(decodePriceOutcome(data)).toBeNull());
  it("keeps an unknown currency as null and drops http URLs", () => {
    expect(decodePriceOutcome({ ...priced, currency: "XYZ", productUrl: "http://x" })).toMatchObject({ currency: null, productUrl: null });
  });
  it("decodes an unknown outcome with its reason", () => {
    expect(decodePriceOutcome(unknown)).toMatchObject({ kind: "unknown", currentMinor: null, customDeal: null, reason: "not_found" });
    expect(decodePriceOutcome({ ...unknown, status: "skip", reason: "throttled" })).toMatchObject({ kind: "skip", reason: "throttled" });
  });
  it("accepts zero prices and Kobo's format per retailer", () => {
    expect(decodePriceOutcome({ ...priced, currentPrice: 0, altPrice: 0 })).toMatchObject({ currentMinor: 0, altMinor: 0 });
    expect(decodePriceOutcome({ ...priced, retailer: "kobo_ebook", format: "ebook", plusCatalog: null })).toMatchObject({ retailer: "kobo_ebook", format: "ebook" });
  });
});

describe("decodeLookupOutcome", () => {
  it("decodes a found outcome and cleans its identifiers", () => {
    expect(decodeLookupOutcome({ key: "k", status: "found", reason: null, ebookAsin: "B0AAAAAAAA", audiobookIsbn: null, imageUrl: "https://img/x.jpg" }))
      .toEqual({ kind: "found", ref: "k", ebookAsin: "B0AAAAAAAA", audiobookIsbn: null, imageUrl: "https://img/x.jpg", reason: null });
    expect(decodeLookupOutcome({ key: "k", status: "found", audiobookIsbn: 9781250313188 })?.audiobookIsbn).toBe("9781250313188");
  });
  it("maps not_found to unknown and keeps the reason", () => {
    expect(decodeLookupOutcome({ key: "k", status: "not_found", reason: "no_match", ebookAsin: null, audiobookIsbn: null, imageUrl: null }))
      .toEqual({ kind: "unknown", ref: "k", ebookAsin: null, audiobookIsbn: null, imageUrl: null, reason: "no_match" });
    expect(decodeLookupOutcome({ key: "k", status: "skip", reason: "throttled" })).toMatchObject({ kind: "skip", reason: "throttled" });
  });
  it.each([
    ["bad status", { status: "unknown", key: "r" }], ["no key", { status: "found", ebookAsin: "B0AAAAAAAA" }],
    ["not an object", 7], ["found without a valid identifier", { status: "found", key: "k", ebookAsin: "b0aaaaaaaa" }],
    ["unknown reason", { status: "skip", key: "k", reason: "busy" }],
  ])("rejects %s", (_n, data) => expect(decodeLookupOutcome(data)).toBeNull());
});

describe("digitsOnly and fallbackCurrency", () => {
  it("digitsOnly strips the floatified .0 and non-digits", () => {
    expect(digitsOnly("9781250313188.0")).toBe("9781250313188"); expect(digitsOnly(9781250313188)).toBe("9781250313188");
    expect(digitsOnly("978-1-25")).toBe("978125"); expect(digitsOnly("")).toBeNull(); expect(digitsOnly(null)).toBeNull();
    expect(digitsOnly("n/a")).toBeNull(); expect(digitsOnly({})).toBeNull();
  });
  it("fallbackCurrency: chirp is USD, others use the region", () => {
    expect(fallbackCurrency("chirp", "uk")).toBe("USD"); expect(fallbackCurrency("librofm", "au")).toBe("AUD");
  });
  it("lists every supported currency", () => {
    expect(CURRENCIES).toEqual(["USD", "EUR", "GBP", "CAD", "AUD", "NZD", "JPY", "INR", "BRL"]);
  });
});

describe("library and wishlist items", () => {
  it("decodes a library item with a normalized title; removals come only in done.state", () => {
    const item = { title: "Dune", authors: "Frank Herbert", retailer: "kobo_ebook", format: "ebook", ebookAsin: null,
      audiobookIsbn: "9780", imageUrl: null };
    expect(decodeLibraryItem(libraryItem)).toEqual(item);
    expect(decodeLibraryItem({ ...libraryItem, removed: true })).toEqual(item);
  });
  it("decodes a wishlist item", () => {
    expect(decodeWishlistItem({ ...libraryItem, retailer: "audible", format: "audiobook", ebookAsin: "B0AAAAAAAA" })).toEqual({
      retailer: "audible", item: { title: "Dune", authors: "Frank Herbert", format: "audiobook", ebookAsin: "B0AAAAAAAA",
        audiobookIsbn: "9780", imageUrl: null } });
  });
  it.each([
    ["bad retailer", { ...libraryItem, retailer: "nook" }], ["bad format", { ...libraryItem, format: "any" }],
    ["missing authors", { ...libraryItem, authors: undefined }], ["numeric title", { ...libraryItem, title: 7 }],
    ["not an object", "x"],
  ])("rejects %s", (_n, data) => {
    expect(decodeLibraryItem(data)).toBeNull();
    expect(decodeWishlistItem(data)).toBeNull();
  });
  it("rejects a Kindle wishlist item, which Plan 2 never sends", () => {
    expect(decodeWishlistItem({ ...libraryItem, retailer: "kindle" })).toBeNull();
    expect(decodeLibraryItem({ ...libraryItem, retailer: "kindle" })).not.toBeNull();
  });
});

describe("library state and Kobo activation", () => {
  it("decodeLibraryState reads the next marker from done.state", () => {
    expect(decodeLibraryState("kobo.library", { syncToken: "s2" })).toEqual({ koboSyncToken: "s2" });
    // A null token means the next sync is full (contract §4.1): the stored one is cleared. Absent keeps it.
    expect(decodeLibraryState("kobo.library", { syncToken: null })).toEqual({ koboSyncToken: null });
    expect(decodeLibraryState("kobo.library", { incremental: true })).toEqual({});
    expect(decodeLibraryState("kindle.library", { incremental: false, newestAsin: "B0AAAAAAAA" })).toEqual({ kindleNewestAsin: "B0AAAAAAAA" });
    expect(decodeLibraryState("kindle.library", { incremental: false })).toEqual({});
    expect(decodeLibraryState("kindle.library", { newestAsin: "not-an-asin" })).toEqual({});
    expect(decodeLibraryState("audible.library", { newestPurchaseMs: 1_700_000_000_000 })).toEqual({ audibleSince: 1_700_000_000_000 });
    expect(decodeLibraryState("audible.library", { newestPurchaseMs: -1 })).toEqual({});
    expect(decodeLibraryState("audible.library", { newestPurchaseMs: "1" })).toEqual({});
    expect(decodeLibraryState("chirp.library", { more: false })).toEqual({});
    expect(decodeLibraryState("kobo.library", null)).toEqual({});
    expect(decodeLibraryState("kobo.library", { syncToken: 5 })).toEqual({});
  });
  it("decodeRemoved reads done.state.removed as retailer keys with normalized titles, dropping malformed entries", () => {
    expect(decodeRemoved({ removed: [
      { key: "kobo_ebook", title: "Dune: Messiah", authors: "Frank Herbert" },
      { key: "kobo_audiobook", title: "Salt Road", authors: "Ines Varga" },
      { key: "nook", title: "X", authors: "Y" }, { key: "kobo_ebook", title: 7, authors: "Y" }, "x",
      { key: "kobo_ebook", title: "", authors: "Y" },
    ] })).toEqual([
      { title: "Dune", authors: "Frank Herbert", retailer: "kobo_ebook", format: "ebook" },
      { title: "Salt Road", authors: "Ines Varga", retailer: "kobo_audiobook", format: "audiobook" },
    ]);
    expect(decodeRemoved({ removed: null })).toEqual([]); expect(decodeRemoved(null)).toEqual([]);
  });
  it("decodeOnlyOnSale reads done.state.onlyOnSale", () => {
    expect(decodeOnlyOnSale({ onlyOnSale: true })).toBe(true);
    expect(decodeOnlyOnSale({ onlyOnSale: null })).toBe(false); expect(decodeOnlyOnSale(null)).toBe(false);
  });
  it("decodeIncremental reads done.state.incremental", () => {
    expect(decodeIncremental({ more: null, incremental: true, syncToken: "s", onlyOnSale: null })).toBe(true);
    expect(decodeIncremental({ incremental: null })).toBeNull(); expect(decodeIncremental(null)).toBeNull();
  });
  it("decodes Kobo activation and poll items", () => {
    expect(decodeKoboPollStatus({ status: "complete" })).toBe("complete"); expect(decodeKoboPollStatus({})).toBeNull();
    expect(decodeKoboPollStatus({ status: "pending" })).toBe("pending"); expect(decodeKoboPollStatus("pending")).toBeNull();
    expect(decodeKoboActivation({ activationUrl: "https://www.kobo.com/activate", code: "AB12", pollUrl: "https://x", deviceId: "d", serialNumber: "s" }))
      .toMatchObject({ code: "AB12" });
  });
  it.each([
    ["http activation URL", { activationUrl: "http://www.kobo.com/activate", code: "AB12", pollUrl: "https://x", deviceId: "d", serialNumber: "s" }],
    ["missing code", { activationUrl: "https://www.kobo.com/activate", pollUrl: "https://x", deviceId: "d", serialNumber: "s" }],
    ["empty device id", { activationUrl: "https://www.kobo.com/activate", code: "AB12", pollUrl: "https://x", deviceId: "", serialNumber: "s" }],
  ])("rejects a Kobo activation with %s", (_n, data) => expect(decodeKoboActivation(data)).toBeNull());
});
