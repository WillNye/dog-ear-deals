import { describe, expect, it } from "vitest";
import type { EngineApi, EngineListener } from "../../../engine/api";
import { decodeBookKey, encodeBookKey, formatMoney, listKnown, shownDiscount } from "../../components";
import { countdown, dealId, storeName, offerPrice, parseDealId, priceText, timeAgo } from "./format";
import { isJustNow, JUST_NOW_MS, liveDealsFor } from "./liveDeals";
import { filtersKey, maxPriceSteps, parseFilters, toDealsQuery } from "./params";
import { lowestSteps, plottedCurrency } from "./Sparkline";
import { money, offer } from "./testing";

describe("deals URL params", () => {
  it("reads defaults and ignores junk", () => {
    const f = parseFilters(new URLSearchParams("mode=nope&format=vinyl&retailer=kindle&retailer=bogus&max=-3&sort=x&type=weird"));
    expect(f).toEqual({ mode: "latest", q: "", format: null, retailers: ["kindle"], type: "", max: null, sort: "discount" });
  });

  it("keys the data on filters only: paging, layout and the open sheet don't count, order doesn't matter", () => {
    const a = filtersKey(new URLSearchParams("retailer=kobo_ebook&retailer=kindle&mode=all&page=3&size=24&view=list&deal=x.ebook"));
    const b = filtersKey(new URLSearchParams("mode=all&retailer=kindle&retailer=kobo_ebook"));
    expect(a).toBe(b);
    expect(a).not.toContain("page");
  });

  it("builds the engine query", () => {
    const f = parseFilters(new URLSearchParams("mode=all&q=%20map%20&format=ebook&retailer=kindle&type=custom:Daily%20Deal&max=1000&sort=price"));
    expect(toDealsQuery(f, { offset: 48, limit: 48 })).toEqual({
      mode: "all", search: "map", formats: ["ebook"], retailers: ["kindle"], dealType: { only: "Daily Deal" }, maxPrice: 1000,
      sort: "price", dir: "asc", window: { offset: 48, limit: 48 },
    });
    const g = parseFilters(new URLSearchParams("type=regular"));
    expect(toDealsQuery(g, { offset: 0, limit: 1 }, "all")).toMatchObject({ mode: "all", dealType: { exclude: true }, sort: "discount", dir: "desc" });
  });

  it("offers max-price steps under the criteria's own max", () => {
    expect(maxPriceSteps(1500, 2)).toEqual([300, 500, 700, 1000]);
    expect(maxPriceSteps(1000, 0).every((v) => v < 1000 && v % 100 === 0)).toBe(true);
  });
});

describe("deals formatting", () => {
  it("formats money in the region's locale with the currency's decimals", () => {
    expect(formatMoney({ amount: 499, currency: "USD" }, "us")).toBe("$4.99");
    expect(formatMoney({ amount: 630, currency: "GBP" }, "uk")).toBe("£6.30");
    expect(formatMoney({ amount: 1200, currency: "JPY" }, "jp")).toMatch(/1,200/);
  });

  it("shows a converted price as ≈ display (charged), and flags an unconvertible one instead of hiding it", () => {
    const converted = { charged: { amount: 799, currency: "USD" as const }, display: { amount: 630, currency: "GBP" as const }, converted: true, unconvertible: false, ratesDate: null };
    expect(priceText(converted, "uk")).toEqual({ amount: "£6.30", original: "US$7.99", unconvertible: false, currency: "USD" });
    const odd = { charged: { amount: 899, currency: "EUR" as const }, display: { amount: 899, currency: "EUR" as const }, converted: false, unconvertible: true, ratesDate: null };
    expect(priceText(odd, "us")).toEqual({ amount: "€8.99", unconvertible: true, currency: "EUR" });
  });

  it("gives BookCard the price, stamp and struck list price", () => {
    expect(offerPrice(offer("librofm", 499, 1799), "us")).toEqual({ amount: "$4.99", original: undefined, list: "$17.99", discount: "72% off" });
    expect(offerPrice(offer("kobo_audiobook", 1799, 1799), "us").list).toBeUndefined();
  });

  it("shows a discount only against a real list price", () => {
    expect(shownDiscount(offer("kindle", 499, 1499))).toBe(66);
    expect(shownDiscount({ ...offer("kindle", 499, 0), discountPct: 60 })).toBeNull();
    expect(shownDiscount(offer("kindle", 1499, 1499))).toBeNull();
    expect(listKnown(offer("kindle", 1499, 1499))).toBe(true);
    expect(listKnown(offer("kindle", 499, 0))).toBe(false);
    expect(offerPrice({ ...offer("kindle", 499, 0), discountPct: 60 }, "us")).toEqual({ amount: "$4.99", original: undefined, list: undefined, discount: undefined });
  });

  it("names both Kobo stores Kobo", () => {
    expect(storeName("kobo_ebook")).toBe("Kobo");
    expect(storeName("kobo_audiobook")).toBe("Kobo");
    expect(storeName("librofm")).toBe("Libro.fm");
  });

  it("round-trips deal ids (the shared book key plus the format), and rejects garbage", () => {
    const key = { title: "Salt & Static: Ünïcode", authors: "J. R. Whitlock" };
    expect(dealId({ ...key, format: "ebook" })).toBe(`${encodeBookKey(key)}.ebook`);
    expect(decodeBookKey(dealId({ ...key, format: "ebook" }).slice(0, -6))).toEqual(key);
    expect(parseDealId(dealId({ ...key, format: "audiobook" }))).toEqual({ ...key, format: "audiobook" });
    expect(parseDealId("not-a-key.ebook")).toBeNull();
    expect(parseDealId(`${encodeBookKey(key)}.vinyl`)).toBeNull();
    expect(parseDealId(null)).toBeNull();
  });

  it("says how long ago and how long until", () => {
    const now = 10 * 86_400_000;
    expect(timeAgo(now - 2 * 3_600_000 - 5, now)).toBe("2 h ago");
    expect(timeAgo(now - 30_000, now)).toBe("just now");
    expect(countdown(3 * 3_600_000 + 12 * 60_000)).toBe("3h 12m");
  });
});

describe("sparkline steps", () => {
  it("labels amounts in the currency of the series it plots", () => {
    const eur = { charged: { amount: 899, currency: "EUR" as const }, display: { amount: 899, currency: "EUR" as const }, converted: false, unconvertible: true, ratesDate: null };
    const odd = { retailer: "kobo_ebook" as const, points: [{ at: 0, current: eur, list: eur, isHeartbeat: false }] };
    const usd = { retailer: "kindle" as const, points: [{ at: 0, current: money(499), list: money(999), isHeartbeat: false }] };
    expect(plottedCurrency([odd, usd])).toBe("USD");
    expect(plottedCurrency([odd])).toBe("EUR");
    expect(plottedCurrency([])).toBeNull();
  });

  it("follows the lowest price across retailers", () => {
    const p = (at: number, amount: number) => ({ at, current: money(amount), list: money(1799), isHeartbeat: false });
    const steps = lowestSteps(
      [
        { retailer: "librofm", points: [p(0, 1799), p(50, 499)] },
        { retailer: "audible", points: [p(0, 1499), p(30, 749), p(40, 1499)] },
      ],
      0,
      100,
    );
    expect(steps).toEqual([
      { at: 0, amount: 1499 },
      { at: 30, amount: 749 },
      { at: 40, amount: 1499 },
      { at: 50, amount: 499 },
    ]);
  });
});

describe("live deals", () => {
  function engineWithListener() {
    let listener: EngineListener = () => {};
    const engine = {
      subscribe: async (l: EngineListener) => {
        listener = l;
        return 1;
      },
      getJob: async () => null,
    } as unknown as EngineApi;
    return { engine, emit: (e: Parameters<EngineListener>[0]) => listener(e) };
  }

  it("remembers deals that just arrived and follows the job", async () => {
    const { engine, emit } = engineWithListener();
    const live = liveDealsFor(engine);
    await Promise.resolve();
    await Promise.resolve();
    const deal = { title: "T", authors: "A", format: "ebook" as const, imageUrl: null, best: offer("kindle", 1, 2), others: [] };
    emit({ type: "deal", jobId: "j", deal });
    expect(live.justNow().has(dealId(deal))).toBe(true);
    const job = { id: "j", kind: "check" as const, runId: 1, startedAt: 0, status: "running" as const, warnings: [], dealsFound: 1, summary: null, retailers: [] };
    emit({ type: "job", job });
    expect(live.job()).toBe(job);

    // "Just now" lasts ten minutes, and a new check starts it afresh.
    const at = live.justNow().get(dealId(deal))!;
    expect(isJustNow(live.justNow(), dealId(deal), at + JUST_NOW_MS - 1)).toBe(true);
    expect(isJustNow(live.justNow(), dealId(deal), at + JUST_NOW_MS)).toBe(false);
    emit({ type: "job", job: { ...job, id: "k", startedAt: at + 1 } });
    expect(live.justNow().size).toBe(0);
  });
});
