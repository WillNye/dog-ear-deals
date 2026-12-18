import { describe, expect, it } from "vitest";
import type { EngineApi, EngineListener } from "../../../engine/api";
import { decodeBookKey, encodeBookKey, formatMoney, listKnown, shownDiscount, storeName } from "../../components";
import { offerPrice, priceText } from "../../components";
import { dealId, parseDealId } from "./format";
import { isJustNow, JUST_NOW_MS, liveDealsFor } from "./liveDeals";
import type { BookDetail, HistoryPoint } from "../../../engine/api";
import { buildChart } from "../book/history";
import { filtersKey, maxPriceLimit, maxPriceText, parseFilters, parseMaxPrice, toDealsQuery } from "./params";
import { readoutAt, stepPath } from "./PriceLines";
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

  it("reads a typed max price in the currency's minor units", () => {
    expect(parseMaxPrice("", "USD")).toBeNull();
    expect(parseMaxPrice("   ", "USD")).toBeNull();
    expect(parseMaxPrice("8", "USD")).toBe(800);
    expect(parseMaxPrice("7.99", "USD")).toBe(799);
    expect(parseMaxPrice("$7.5", "USD")).toBe(750);
    expect(parseMaxPrice("7,99", "EUR")).toBe(799);
    expect(parseMaxPrice("8.", "GBP")).toBe(800);
    expect(parseMaxPrice("1500", "JPY")).toBe(1500);
    expect(parseMaxPrice("¥1,500", "JPY")).toBe(1500);
    expect(parseMaxPrice("20.000", "JPY")).toBe(20000);
  });

  it("refuses a max price that can't be one: negative, zero, too many decimals, too big, not a number", () => {
    for (const bad of ["-3", "0", "0.00", "7.999", "abc", "7.9.9", "1e3", "500.01"]) expect(parseMaxPrice(bad, "USD")).toBe("invalid");
    expect(parseMaxPrice("15.5", "JPY")).toBe("invalid");
    expect(parseMaxPrice("20001", "JPY")).toBe("invalid");
    expect(maxPriceLimit("USD")).toBe(50000);
    expect(parseMaxPrice("500", "USD")).toBe(50000);
  });

  it("writes a max price back as the field's text", () => {
    expect(maxPriceText(null, "USD")).toBe("");
    expect(maxPriceText(1000, "USD")).toBe("10");
    expect(maxPriceText(499, "USD")).toBe("4.99");
    expect(maxPriceText(450, "USD")).toBe("4.50");
    expect(maxPriceText(1500, "JPY")).toBe("1500");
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
    expect(offerPrice(offer("librofm", 499, 1799), "us")).toEqual({ amount: "$4.99", original: undefined, list: "$17.99", discount: "72% off", noRate: undefined });
    expect(offerPrice(offer("kobo_audiobook", 1799, 1799), "us").list).toBeUndefined();
  });

  it("shows a discount only against a real list price", () => {
    expect(shownDiscount(offer("kindle", 499, 1499))).toBe(66);
    expect(shownDiscount({ ...offer("kindle", 499, 0), discountPct: 60 })).toBeNull();
    expect(shownDiscount(offer("kindle", 1499, 1499))).toBeNull();
    expect(listKnown(offer("kindle", 1499, 1499))).toBe(true);
    expect(listKnown(offer("kindle", 499, 0))).toBe(false);
    expect(offerPrice({ ...offer("kindle", 499, 0), discountPct: 60 }, "us")).toEqual({ amount: "$4.99", original: undefined, list: undefined, discount: undefined, noRate: undefined });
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
});

describe("the deal sheet's price lines", () => {
  const p = (at: number, amount: number): HistoryPoint => ({ at, current: money(amount), list: money(1799), isHeartbeat: false });
  function detail(history: BookDetail["history"], offered: BookDetail["offers"]): BookDetail {
    return {
      title: "T", authors: "A", imageUrl: null, format: "audiobook", formats: ["audiobook"], tbrFormats: ["any"], owned: [], origins: [],
      muted: false, offers: offered, history, range: "90d", ratesDate: null,
      summary: { lowestNow: null, lowestNowRetailer: null, retailerCount: 0, lowestEver: null, highestNow: null, bestDiscountPct: null },
    };
  }

  it("draws a line for every store with prices, and reads each store's price at a date, cheapest first", () => {
    const model = buildChart(
      detail(
        [
          { retailer: "audible", points: [p(0, 1499), p(30, 749), p(40, 1499)] },
          { retailer: "librofm", points: [p(0, 1799), p(50, 499)] },
        ],
        [offer("audible", 1499, 1799), offer("librofm", 499, 1799)],
      ),
      "USD",
      100,
    );
    expect(model.series).toEqual(["audible", "librofm"]);
    const at30 = model.rows.find((r) => r.at === 30)!;
    expect(readoutAt(model, at30).lines.map((l) => [l.retailer, l.price.display.amount])).toEqual([["audible", 749], ["librofm", 1799]]);
    const today = readoutAt(model, model.rows[model.rows.length - 1]);
    expect(today.isToday).toBe(true);
    expect(today.lines.map((l) => l.retailer)).toEqual(["librofm", "audible"]);

    const x = (t: number) => t;
    const y = (v: number) => v;
    // Audible: 14.99 until 30, 7.49 until 40, then 14.99 again through today.
    expect(stepPath(model, "audible", x, y)).toBe("M0.0,15.0 H30.0 V7.5 H40.0 V15.0 H50.0 V15.0 H100.0 V15.0 H100.0");
  });

  it("breaks a store's line where it had no price, and stops it after its last price when it no longer sells the book", () => {
    const model = buildChart(
      detail(
        [
          { retailer: "audible", points: [p(0, 1499), p(60, 999)] },
          { retailer: "chirp", points: [p(20, 1299)] },
        ],
        [offer("audible", 999, 1799)],
      ),
      "USD",
      100,
    );
    const path = stepPath(model, "chirp", (t) => t, (v) => v);
    // Chirp starts at its first price (20) and, with no offer today, ends at the next row instead of running on.
    expect(path.startsWith("M20.0,")).toBe(true);
    expect(path).not.toContain("H100.0");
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
    } as unknown as EngineApi;
    return { engine, emit: (e: Parameters<EngineListener>[0]) => listener(e) };
  }

  it("remembers deals that just arrived, until a new check starts", async () => {
    const { engine, emit } = engineWithListener();
    const live = liveDealsFor(engine);
    await Promise.resolve();
    await Promise.resolve();
    const deal = { title: "T", authors: "A", format: "ebook" as const, imageUrl: null, best: offer("kindle", 1, 2), others: [] };
    emit({ type: "deal", jobId: "j", deal });
    expect(live.justNow().has(dealId(deal))).toBe(true);
    const job = { id: "j", kind: "check" as const, runId: 1, startedAt: 0, status: "running" as const, warnings: [], dealsFound: 1, summary: null, retailers: [] };
    emit({ type: "job", job });
    expect(live.justNow().has(dealId(deal))).toBe(true); // the deal came before its check's first snapshot

    // "Just now" lasts ten minutes, and a new check starts it afresh.
    const at = live.justNow().get(dealId(deal))!;
    expect(isJustNow(live.justNow(), dealId(deal), at + JUST_NOW_MS - 1)).toBe(true);
    expect(isJustNow(live.justNow(), dealId(deal), at + JUST_NOW_MS)).toBe(false);
    emit({ type: "job", job: { ...job, id: "k", startedAt: at + 1 } });
    expect(live.justNow().size).toBe(0);
  });
});
