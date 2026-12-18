// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  WHISPERSYNC_DEAL_TYPE, applyAudiblePlus, applyKindleUnlimited, applyKoboPlus, applyWhispersync, normalizeListPrices,
  postProcess,
} from "./postProcess";
import type { PostProcessContext } from "./postProcess";
import { RETAILERS, RETAILER_FORMAT } from "../codes";
import type { RetailerCode } from "../codes";
import { discountPct } from "./discount";
import type { CustomDeal, FxRateSet, OwnedBook, PriceCandidate } from "../types";

const R: FxRateSet = { date: "2026-12-10", perEur: { USD: 1.08, GBP: 0.86, CAD: 1.47, JPY: 162 } };

function cand(p: Partial<PriceCandidate>): PriceCandidate {
  return {
    title: "Dune", authors: "Frank Herbert", retailer: "audible", format: "audiobook", currency: "USD",
    listPrice: 0, currentPrice: 0, altPrice: null, audiblePlus: false,
    productUrl: null, imageUrl: null, isInternal: false, customDeal: null,
    ...p,
  };
}
const at = (retailer: RetailerCode, p: Partial<PriceCandidate> = {}): PriceCandidate =>
  cand({ retailer, format: RETAILER_FORMAT[retailer], ...p });

const ctx: PostProcessContext = {
  region: "us",
  trackedRetailers: RETAILERS,
  memberships: { kindleUnlimited: false, audiblePlus: false, koboPlus: false },
  criteria: { maxPrice: { amount: 1500, currency: "USD" }, minDiscountPct: 30 },
  rates: R,
  ownedKindle: [],
};
const withCtx = (p: Partial<PostProcessContext>): PostProcessContext => ({ ...ctx, ...p });

const ws = (details: string): CustomDeal => ({ type: "Whispersync", details, overridePriceEnforcement: false });
const OWNED_DETAILS = "You already have the Kindle ebook, so add the Audible narration at the Whispersync price.";
const KU_DETAILS =
  "The Kindle ebook is free with Kindle Unlimited. Borrow it (add it to your library), then add the Audible narration " +
  "at the Whispersync price.";

describe("applyAudiblePlus", () => {
  const plus = at("audible", { currentPrice: 1999, audiblePlus: true });

  it("frees a Plus title for a member", () => {
    const [r] = applyAudiblePlus([plus], withCtx({ memberships: { ...ctx.memberships, audiblePlus: true } }));
    expect(r.currentPrice).toBe(0);
  });

  it.each([null, false])("leaves the price with membership %s", (m) => {
    const [r] = applyAudiblePlus([plus], withCtx({ memberships: { ...ctx.memberships, audiblePlus: m } }));
    expect(r.currentPrice).toBe(1999);
  });

  it("never affects Kindle", () => {
    const kindle = at("kindle", { currentPrice: 299, audiblePlus: true });
    const [r] = applyAudiblePlus([kindle], withCtx({ memberships: { ...ctx.memberships, audiblePlus: true } }));
    expect(r.currentPrice).toBe(299);
  });
});

describe("normalizeListPrices", () => {
  it("uses the cheapest positive list across retailers", () => {
    const out = normalizeListPrices([
      at("audible", { listPrice: 2499, currentPrice: 1499 }),
      at("chirp", { listPrice: 1999, currentPrice: 399 }),
      at("librofm", { listPrice: 0, currentPrice: 1799 }),
    ], ctx);
    expect(out.map((c) => c.listPrice)).toEqual([1999, 1999, 1999]);
  });

  it("falls back to the current price when no list is positive", () => {
    const out = normalizeListPrices([at("audible", { currentPrice: 1499 }), at("librofm", { currentPrice: 1799 })], ctx);
    expect(out.map((c) => c.listPrice)).toEqual([1499, 1799]);
  });

  it("groups by format and matchKey", () => {
    const out = normalizeListPrices([
      at("audible", { listPrice: 2499, currentPrice: 1499 }),
      at("chirp", { authors: "Frank  Herbert", listPrice: 1999, currentPrice: 399 }),
      at("kindle", { listPrice: 999, currentPrice: 299 }),
      at("librofm", { title: "Children of Dune", listPrice: 999, currentPrice: 899 }),
    ], ctx);
    expect(out.map((c) => c.listPrice)).toEqual([1999, 1999, 999, 999]);
  });

  it("includes internal candidates", () => {
    const out = normalizeListPrices([
      at("audible", { listPrice: 2499, currentPrice: 1499 }),
      at("chirp", { listPrice: 1999, currentPrice: 399, isInternal: true }),
    ], ctx);
    expect(out.map((c) => c.listPrice)).toEqual([1999, 1999]);
  });

  it("compares converted lists and converts the minimum back", () => {
    const out = normalizeListPrices([
      at("chirp", { listPrice: 2000 }),
      at("kobo_audiobook", { currency: "CAD", listPrice: 2500 }),
    ], withCtx({ region: "ca", criteria: { maxPrice: { amount: 1100, currency: "CAD" }, minDiscountPct: 30 } }));
    expect(out.map((c) => [c.currency, c.listPrice])).toEqual([["USD", 1837], ["CAD", 2500]]);
  });

  it("list prices without rates normalize per currency", () => {
    const out = normalizeListPrices([
      at("chirp", { listPrice: 2000 }),
      at("kobo_audiobook", { currency: "CAD", listPrice: 2500 }),
      at("librofm", { listPrice: 2400 }),
    ], withCtx({ region: "ca", rates: null }));
    expect(out.map((c) => c.listPrice)).toEqual([2000, 2500, 2000]);
  });

  it("never lowers the list below the current price", () => {
    const out = normalizeListPrices([
      at("audible", { listPrice: 999, currentPrice: 1499 }),
      at("chirp", { listPrice: 1999, currentPrice: 399 }),
    ], ctx);
    expect(out.map((c) => c.listPrice)).toEqual([1499, 999]);
  });
});

describe("applyWhispersync", () => {
  const audible = at("audible", { currentPrice: 1999, altPrice: 749 });
  const kindle = at("kindle", { currentPrice: 299 });
  const audibleOf = (out: PriceCandidate[]) => out.find((c) => c.retailer === "audible");

  it("is free with an owned Kindle copy, matched loosely", () => {
    const owned: OwnedBook = {
      title: "Dune", authors: "Frank Herbert, Simon Vance - narrator", retailer: "kindle", format: "ebook",
      ebookAsin: null, audiobookIsbn: null, imageUrl: null, firstSeen: 0, lastSeen: 0,
    };
    const [r] = applyWhispersync([audible], withCtx({ ownedKindle: [owned] }));
    expect(r.currentPrice).toBe(749);
    expect(r.customDeal).toEqual(ws(OWNED_DETAILS));
  });

  it("is unchanged without a Kindle candidate or an owned copy", () => {
    expect(applyWhispersync([audible], ctx)).toEqual([audible]);
  });

  it("is free for a KU member when the Kindle match is in KU", () => {
    const out = applyWhispersync([audible, at("kindle", { currentPrice: 299, altPrice: 0 })],
      withCtx({ memberships: { ...ctx.memberships, kindleUnlimited: true } }));
    expect(audibleOf(out)?.currentPrice).toBe(749);
    expect(audibleOf(out)?.customDeal).toEqual(ws(KU_DETAILS));
  });

  it("buys the ebook and adds the narration", () => {
    const out = applyWhispersync([audible, kindle], ctx);
    expect(audibleOf(out)?.currentPrice).toBe(1048);
    expect(audibleOf(out)?.customDeal).toEqual(ws(
      "Buy the Kindle ebook ($2.99), then add the Audible narration ($7.49) at the Whispersync price. " +
      "The price shown includes both."));
    expect(out[1]).toEqual(kindle);
  });

  it("does not buy above the max price", () => {
    const out = applyWhispersync([audible, kindle],
      withCtx({ criteria: { maxPrice: { amount: 1000, currency: "USD" }, minDiscountPct: 30 } }));
    expect(out).toEqual([audible, kindle]);
  });

  it("does not apply when the total is not cheaper", () => {
    const pricey = at("audible", { currentPrice: 1000, altPrice: 749 });
    expect(applyWhispersync([pricey, kindle], ctx)).toEqual([pricey, kindle]);
    const equal = at("audible", { currentPrice: 1048, altPrice: 749 });
    expect(applyWhispersync([equal, kindle], ctx)).toEqual([equal, kindle]);
  });

  it("does not apply in Canada", () => {
    expect(applyWhispersync([audible, kindle], withCtx({ region: "ca" }))).toEqual([audible, kindle]);
  });

  it("needs Kindle tracked", () => {
    const tracked = RETAILERS.filter((r) => r !== "kindle");
    expect(applyWhispersync([audible, kindle], withCtx({ trackedRetailers: tracked }))).toEqual([audible, kindle]);
  });

  it("needs Audible tracked", () => {
    const tracked = RETAILERS.filter((r) => r !== "audible");
    expect(applyWhispersync([audible, kindle], withCtx({ trackedRetailers: tracked }))).toEqual([audible, kindle]);
  });

  it("replaces a retailer custom deal", () => {
    const promo = at("audible", {
      currentPrice: 1999, altPrice: 749,
      customDeal: { type: "Daily Deal", details: "Today only", overridePriceEnforcement: true },
    });
    const [r] = applyWhispersync([promo, kindle], ctx);
    expect(r.currentPrice).toBe(1048);
    expect(r.customDeal?.type).toBe(WHISPERSYNC_DEAL_TYPE);
    expect(r.customDeal?.overridePriceEnforcement).toBe(false);
  });

  it("never applies to a free Audible Plus title", () => {
    const plus = at("audible", { currentPrice: 1999, altPrice: 749, audiblePlus: true });
    const out = postProcess([plus, kindle], withCtx({ memberships: { ...ctx.memberships, audiblePlus: true } }));
    expect(out[0].currentPrice).toBe(0);
    expect(out[0].customDeal).toBeNull();
  });

  it("uses the cheapest matching Kindle candidate", () => {
    const out = applyWhispersync([
      audible,
      at("kindle", { currentPrice: 499 }),
      at("kindle", { authors: "Frank  Herbert", currentPrice: 199, isInternal: true }),
    ], ctx);
    expect(out[0].currentPrice).toBe(948);
    expect(out[0].customDeal?.details).toContain("($1.99)");
  });

  it("ignores a Kindle price it cannot convert", () => {
    const out = applyWhispersync([audible, at("kindle", { currency: "INR", currentPrice: 100 })], ctx);
    expect(out[0]).toEqual(audible);
  });

  it("ignores an Audible candidate without an alt price", () => {
    const noAlt = at("audible", { currentPrice: 1999 });
    expect(applyWhispersync([noAlt, kindle], ctx)).toEqual([noAlt, kindle]);
  });

  it("skips the max-price test when the total cannot be converted to the region currency", () => {
    // UK region, no rates yet: a USD total of $10.48 above a (USD) max of $10.00 still applies.
    const out = applyWhispersync([audible, kindle],
      withCtx({ region: "uk", rates: null, criteria: { maxPrice: { amount: 1000, currency: "USD" }, minDiscountPct: 30 } }));
    expect(out[0].currentPrice).toBe(1048);
    expect(out[0].customDeal?.type).toBe(WHISPERSYNC_DEAL_TYPE);
  });

  it("skips the max-price test when the criteria currency is not the display currency", () => {
    const out = applyWhispersync([audible, kindle],
      withCtx({ criteria: { maxPrice: { amount: 500, currency: "GBP" }, minDiscountPct: 30 } }));
    expect(out[0].currentPrice).toBe(1048);
    expect(out[0].customDeal?.type).toBe(WHISPERSYNC_DEAL_TYPE);
  });

  it("only an owned Kindle ebook is free; an ebook owned elsewhere is not", () => {
    const owned: OwnedBook = {
      title: "Dune", authors: "Frank Herbert", retailer: "kobo_ebook", format: "ebook",
      ebookAsin: null, audiobookIsbn: null, imageUrl: null, firstSeen: 0, lastSeen: 0,
    };
    expect(applyWhispersync([audible], withCtx({ ownedKindle: [owned] }))).toEqual([audible]);
    const [r] = applyWhispersync([audible, kindle], withCtx({ ownedKindle: [owned] }));
    expect(r.currentPrice).toBe(1048);
  });

  it("Whispersync detail strings format yen", () => {
    const out = applyWhispersync([
      at("audible", { currency: "JPY", currentPrice: 2000, altPrice: 750 }),
      at("kindle", { currency: "JPY", currentPrice: 300 }),
    ], withCtx({ region: "jp", criteria: { maxPrice: { amount: 1200, currency: "JPY" }, minDiscountPct: 30 } }));
    expect(out[0].currentPrice).toBe(1050);
    expect(out[0].customDeal?.details).toBe(
      "Buy the Kindle ebook (￥300), then add the Audible narration (￥750) at the Whispersync price. " +
      "The price shown includes both.");
  });
});

describe("applyKindleUnlimited", () => {
  const ku = at("kindle", { currentPrice: 299, altPrice: 0 });
  const member = withCtx({ memberships: { ...ctx.memberships, kindleUnlimited: true } });

  it("frees KU titles for a member", () => {
    expect(applyKindleUnlimited([ku], member)[0].currentPrice).toBe(0);
  });

  it.each([null, false])("leaves prices for membership %s", (m) => {
    const c = withCtx({ memberships: { ...ctx.memberships, kindleUnlimited: m } });
    expect(applyKindleUnlimited([ku], c)[0].currentPrice).toBe(299);
  });

  it("leaves a null alt price", () => {
    expect(applyKindleUnlimited([at("kindle", { currentPrice: 299 })], member)[0].currentPrice).toBe(299);
  });

  it("only touches Kindle", () => {
    expect(applyKindleUnlimited([at("kobo_ebook", { currentPrice: 299, altPrice: 0 })], member)[0].currentPrice).toBe(299);
  });
});

describe("applyKoboPlus", () => {
  const member = withCtx({ memberships: { ...ctx.memberships, koboPlus: true } });

  it("uses a lower member price for both Kobo retailers", () => {
    const out = applyKoboPlus([
      at("kobo_ebook", { currentPrice: 999, altPrice: 0 }),
      at("kobo_audiobook", { currentPrice: 1999, altPrice: 1499 }),
    ], member);
    expect(out.map((c) => c.currentPrice)).toEqual([0, 1499]);
  });

  it("keeps the price when the member price is not lower", () => {
    const out = applyKoboPlus([
      at("kobo_ebook", { currentPrice: 999, altPrice: 999 }),
      at("kobo_audiobook", { currentPrice: 1999, altPrice: 2499 }),
      at("kobo_ebook", { currentPrice: 999 }),
    ], member);
    expect(out.map((c) => c.currentPrice)).toEqual([999, 1999, 999]);
  });

  it("does nothing for non-members", () => {
    expect(applyKoboPlus([at("kobo_ebook", { currentPrice: 999, altPrice: 0 })], ctx)[0].currentPrice).toBe(999);
  });

  it("only touches Kobo", () => {
    expect(applyKoboPlus([at("kindle", { currentPrice: 999, altPrice: 0 })], member)[0].currentPrice).toBe(999);
  });
});

describe("bad prices are never applied", () => {
  const member = withCtx({ memberships: { kindleUnlimited: true, audiblePlus: true, koboPlus: true } });
  it.each([-1, NaN, 0.5, Infinity])("alt price %s", (bad) => {
    const input = [
      at("audible", { currentPrice: 1999, altPrice: bad }),
      at("kindle", { currentPrice: 299, altPrice: bad }),
      at("kobo_ebook", { currentPrice: 999, altPrice: bad }),
      at("kobo_audiobook", { currentPrice: 1999, altPrice: bad }),
    ];
    for (const f of [applyWhispersync, applyKindleUnlimited, applyKoboPlus]) expect(f(input, member)).toEqual(input);
  });

  it.each([-1, NaN, 0.5])("Kindle price %s is not used for Whispersync", (bad) => {
    const input = [at("audible", { currentPrice: 1999, altPrice: 749 }), at("kindle", { currentPrice: bad })];
    expect(applyWhispersync(input, ctx)).toEqual(input);
  });

  it.each([-1, NaN, 0.5])("list price %s is ignored, and an unusable current price never becomes the list", (bad) => {
    const out = normalizeListPrices([
      at("audible", { listPrice: bad, currentPrice: 1499 }),
      at("chirp", { listPrice: 1999, currentPrice: bad }),
    ], ctx);
    expect(out.map((c) => c.listPrice)).toEqual([1999, 1999]);
  });
});

describe("postProcess", () => {
  it("applies Audible Plus, list prices, Whispersync, KU, then Kobo Plus", () => {
    const out = postProcess([
      at("kindle", { currentPrice: 299, listPrice: 0, altPrice: 0 }),
      at("audible", { currentPrice: 1999, altPrice: 749 }),
    ], withCtx({ memberships: { ...ctx.memberships, kindleUnlimited: true } }));
    expect(out[0].listPrice).toBe(299);
    expect(out[0].currentPrice).toBe(0);
    expect(discountPct(out[0].listPrice, out[0].currentPrice)).toBe(100);
    expect(out[1].currentPrice).toBe(749);
    expect(out[1].customDeal).toEqual(ws(KU_DETAILS));
  });

  it("never mutates its input", () => {
    const input = [
      at("audible", {
        currentPrice: 1999, listPrice: 2499, altPrice: 749, audiblePlus: true,
        customDeal: { type: "Daily Deal", details: null, overridePriceEnforcement: true },
      }),
      at("kindle", { currentPrice: 299, altPrice: 0 }),
      at("kobo_ebook", { currentPrice: 999, altPrice: 0 }),
      at("librofm", { currentPrice: 1799 }),
    ];
    const before = structuredClone(input);
    const all = withCtx({ memberships: { kindleUnlimited: true, audiblePlus: true, koboPlus: true } });
    const out = postProcess(input, all);
    expect(input).toEqual(before);
    for (let i = 0; i < input.length; i++) expect(out[i]).not.toBe(input[i]);
    for (const f of [applyAudiblePlus, normalizeListPrices, applyWhispersync, applyKindleUnlimited, applyKoboPlus]) {
      const r = f(input, all);
      expect(input).toEqual(before);
      expect(r.map((c) => [c.retailer, c.format])).toEqual(input.map((c) => [c.retailer, c.format]));
      for (let i = 0; i < input.length; i++) expect(r[i]).not.toBe(input[i]);
    }
  });
});
