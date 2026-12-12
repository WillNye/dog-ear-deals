import { describe, expect, it } from "vitest";
import { buildChart, xTicks, yTicks } from "./history";
import { formatMoney, shownDiscount } from "../../components";
import { formatDisplayPrice } from "./money";
import { joinNames, listPrice, lowestSeenAt, ownedGroups, pointDiscount, priceRows, reasonText, typicalPrice } from "./prices";
import { DAY, NOW, connections, converted, detail, offer, point, price, settings } from "./testData";

describe("money", () => {
  it("shows a converted price as ≈ display with the charged price after it", () => {
    expect(formatDisplayPrice(converted(630, "GBP", 799, "USD"), "uk")).toEqual({ primary: "≈ £6.30", secondary: "(US$7.99)" });
    expect(formatDisplayPrice(price(499), "us")).toEqual({ primary: "$4.99", secondary: null });
  });

  it("drops the cents from whole rule amounts", () => {
    expect(formatMoney({ amount: 800, currency: "USD" }, "us", { whole: true })).toBe("$8");
    expect(formatMoney({ amount: 750, currency: "USD" }, "us", { whole: true })).toBe("$7.50");
  });
});

describe("price rows", () => {
  const s = settings();

  it("lists priced stores first, each with its reason, then tracked stores with no price", () => {
    const rows = priceRows(detail(), s, connections());
    expect(rows.map((r) => [r.retailer, r.reason.kind])).toEqual([
      ["librofm", "best"],
      ["audible", "qualifies"],
      ["chirp", "aboveMax"],
      ["kobo_audiobook", "noDiscount"],
    ]);
    expect(rows.map((r) => reasonText(r, s.criteria, "us"))).toEqual([
      "Qualifies · best price",
      "Qualifies",
      "Above your $8 limit",
      "At list price",
    ]);
  });

  it("says how far short a discount falls", () => {
    const d = detail({ offers: [offer("audible", price(1439), price(1799))] });
    const [row] = priceRows(d, s, connections());
    expect(row.reason).toEqual({ kind: "belowDiscount", pct: 20 });
    expect(reasonText(row, s.criteria, "us")).toBe("Only 20% off · you want 30%+");
  });

  it("flags Chirp ownership as unknown only while Chirp has no sign-in", () => {
    expect(priceRows(detail(), s, connections("disconnected")).find((r) => r.retailer === "chirp")!.ownershipUnknown).toBe(true);
    expect(priceRows(detail(), s, connections("connected")).find((r) => r.retailer === "chirp")!.ownershipUnknown).toBe(false);
  });

  it("covers stores without a price: owned, owned elsewhere, not sold in the region, unavailable", () => {
    const ebook = detail({ format: "ebook", offers: [] });
    const rows = priceRows(ebook, s, connections());
    expect(rows.map((r) => [r.retailer, r.reason.kind])).toEqual([
      ["kindle", "owned"],
      ["kobo_ebook", "ownedFormat"],
    ]);
    expect(reasonText(rows[0], s.criteria, "us")).toBe("In your Kindle library");
    expect(reasonText(rows[1], s.criteria, "us")).toBe("You already own the ebook");

    const notOwned = detail({ owned: [], offers: [] });
    const br = priceRows(notOwned, settings({ region: "br", trackedRetailers: ["chirp", "kobo_audiobook"] }), connections());
    expect(br.map((r) => [r.retailer, r.reason.kind])).toEqual([
      ["chirp", "notInRegion"],
      ["kobo_audiobook", "unavailable"],
    ]);
  });

  it("never shows a discount without a known list price (the Deals rule)", () => {
    // The engine reports 100% for a free book even with no list price; there is still nothing to compare.
    expect(shownDiscount(offer("audible", price(0), price(0)))).toBeNull();
    expect(shownDiscount(offer("audible", price(499), price(1799, "CAD")))).toBeNull();
    expect(shownDiscount(offer("audible", price(499), price(1799)))).toBe(72);
    const [row] = priceRows(detail({ offers: [offer("audible", price(499), price(0))] }), s, connections());
    expect(row.reason.kind).toBe("noList");
    expect(reasonText(row, s.criteria, "us")).toBe("No list price to compare");
    expect(pointDiscount(0, 0)).toBeNull();
    expect(pointDiscount(1799, 1799)).toBeNull();
    expect(pointDiscount(1799, 399)).toBe(77);
  });

  it("skips the max-price test for an unconvertible price", () => {
    const unconv = price(2449, "CAD", { unconvertible: true });
    const d = detail({ offers: [offer("kobo_audiobook", unconv, price(4999, "CAD"), { qualifies: true })] });
    const [row] = priceRows(d, s, connections());
    expect(row.reason.kind).toBe("best");
    expect(row.offer!.price.unconvertible).toBe(true);
  });
});

describe("summary extras", () => {
  it("groups owned formats for the note", () => {
    const d = detail({ owned: [{ retailer: "kobo_ebook", format: "ebook" }, { retailer: "kindle", format: "ebook" }, { retailer: "audible", format: "audiobook" }] });
    expect(ownedGroups(d)).toEqual([
      { format: "audiobook", retailers: ["audible"] },
      { format: "ebook", retailers: ["kindle", "kobo_ebook"] },
    ]);
    expect(joinNames(["Audible", "Chirp", "Libro.fm"])).toBe("Audible, Chirp and Libro.fm");
  });

  it("takes the list price most offers agree on, the 90-day median, and where the low was seen", () => {
    const d = detail();
    expect(listPrice(d, "USD")!.display.amount).toBe(1799);
    expect(typicalPrice(d, "USD", NOW)).toEqual({ amount: 1799, converted: false });
    // A long sale outweighs the list price once it has held for most of the window.
    const sale = detail({ history: [{ retailer: "audible", points: [point(NOW - 90 * DAY, price(1799), price(1799)), point(NOW - 60 * DAY, price(999), price(1799))] }] });
    expect(typicalPrice(sale, "USD", NOW)).toEqual({ amount: 999, converted: false });
    expect(lowestSeenAt(d, "USD")).toEqual({ retailer: "chirp", at: NOW - 31 * DAY });
  });
});

describe("typical price", () => {
  const list = price(1799);
  const history = [{ retailer: "audible" as const, points: [point(NOW - 300 * DAY, price(999), list), point(NOW - 60 * DAY, price(1799), list)] }];

  it("is always the last 90 days, counting the price that held when the window opened, whatever range is loaded", () => {
    // Over 300 days $9.99 held longest; over the last 90 it held 30 days against $17.99's 60.
    for (const range of ["90d", "1y", "all"] as const) {
      expect(typicalPrice(detail({ range, history }), "USD", NOW)).toEqual({ amount: 1799, converted: false });
    }
  });

  it("says when it was worked out from converted prices", () => {
    const d = detail({ history: [{ retailer: "kobo_audiobook", points: [point(NOW - 80 * DAY, converted(1780, "USD", 2449, "CAD"), list)] }] });
    expect(typicalPrice(d, "USD", NOW)).toEqual({ amount: 1780, converted: true });
  });

  it("stops a store with no current offer at its last point", () => {
    // Kindle sells no audiobooks, so it has no offer here: its one old point counts for nothing after it.
    const d = detail({
      history: [
        { retailer: "audible", points: [point(NOW - 80 * DAY, price(1799), list)] },
        { retailer: "kindle", points: [point(NOW - 80 * DAY, price(299), list)] },
      ],
    });
    expect(typicalPrice(d, "USD", NOW)!.amount).toBe(1799);
  });
});

describe("owned format", () => {
  it("never presents an owned format as a deal: a qualifying offer elsewhere is plain information", () => {
    const list = price(1499);
    const d = detail({
      format: "ebook",
      owned: [{ retailer: "kindle", format: "ebook" }],
      offers: [offer("kobo_ebook", price(399), list, { qualifies: true }), offer("kindle", price(499), list, { qualifies: true })],
    });
    const rows = priceRows(d, settings(), connections());
    expect(rows.map((r) => [r.retailer, r.reason.kind])).toEqual([
      ["kobo_ebook", "ownedFormat"],
      ["kindle", "owned"],
    ]);
    expect(rows.some((r) => r.reason.kind === "best" || r.reason.kind === "qualifies")).toBe(false);
    expect(rows[0].offer!.price.display.amount).toBe(399);
  });
});

describe("chart model", () => {
  it("forward-fills each retailer and runs every line on to now", () => {
    const list = price(1799);
    const d = detail({
      history: [
        { retailer: "audible", points: [point(NOW - 10 * DAY, price(1799), list), point(NOW - 5 * DAY, price(999), list)] },
        { retailer: "chirp", points: [point(NOW - 7 * DAY, price(899), list)] },
      ],
    });
    const m = buildChart(d, "USD", NOW);
    expect(m.series).toEqual(["audible", "chirp"]);
    expect(m.rows.map((r) => [r.at, r.values.audible, r.values.chirp])).toEqual([
      [NOW - 10 * DAY, 17.99, null],
      [NOW - 7 * DAY, 17.99, 8.99],
      [NOW - 5 * DAY, 9.99, 8.99],
      [NOW, 9.99, 8.99],
    ]);
    expect(m.start).toBe(NOW - 10 * DAY);
    expect(m.end).toBe(NOW);
  });

  it("stops a store with no current offer at its last point, and runs the others on to today", () => {
    const list = price(1799);
    const d = detail({
      offers: [offer("audible", price(999), list)],
      history: [
        { retailer: "audible", points: [point(NOW - 10 * DAY, price(999), list)] },
        { retailer: "chirp", points: [point(NOW - 8 * DAY, price(899), list)] },
      ],
    });
    const m = buildChart(d, "USD", NOW);
    expect(m.live).toEqual(["audible"]);
    expect(m.rows.map((r) => [r.at, r.values.audible, r.values.chirp])).toEqual([
      [NOW - 10 * DAY, 9.99, null],
      [NOW - 8 * DAY, 9.99, 8.99],
      [NOW, 9.99, null],
    ]);
  });

  it("breaks a line where a price had no exchange rate, and names the store", () => {
    const list = price(1799);
    const cad = price(2449, "CAD", { unconvertible: true });
    const d = detail({
      history: [{ retailer: "kobo_audiobook", points: [point(NOW - 9 * DAY, converted(1780, "USD", 2449, "CAD"), list), point(NOW - 6 * DAY, cad, cad), point(NOW - 3 * DAY, converted(1700, "USD", 2349, "CAD"), list)] }],
    });
    const m = buildChart(d, "USD", NOW);
    expect(m.partial).toEqual(["kobo_audiobook"]);
    expect(m.rows.map((r) => r.values.kobo_audiobook)).toEqual([17.8, null, 17, 17]);
  });

  it("draws charged prices in their own currency when nothing could be converted (as the deal sheet does)", () => {
    const cad = (n: number) => price(n, "CAD", { unconvertible: true });
    const d = detail({
      history: [{ retailer: "kobo_audiobook", points: [point(NOW - 9 * DAY, cad(2449), cad(2449)), point(NOW - 3 * DAY, cad(1999), cad(2449))] }],
    });
    const m = buildChart(d, "USD", NOW);
    expect(m.charged).toBe(true);
    expect(m.currency).toBe("CAD");
    expect(m.series).toEqual(["kobo_audiobook"]);
    expect(m.rows.map((r) => r.values.kobo_audiobook)).toEqual([24.49, 19.99, 19.99]);
  });

  it("leaves unconvertible retailers off the chart and names them", () => {
    const d = detail({
      history: [
        { retailer: "audible", points: [point(NOW - 3 * DAY, price(999), price(1799))] },
        { retailer: "kobo_audiobook", points: [point(NOW - 3 * DAY, price(2449, "CAD", { unconvertible: true }), price(2449, "CAD", { unconvertible: true }))] },
      ],
    });
    const m = buildChart(d, "USD", NOW);
    expect(m.series).toEqual(["audible"]);
    expect(m.unconvertible).toEqual(["kobo_audiobook"]);
  });

  it("picks round y ticks and date ticks that end on today", () => {
    expect(yTicks(18.7)).toEqual([0, 5, 10, 15, 20]);
    expect(yTicks(0)).toEqual([0, 1]);
    const ticks = xTicks(NOW - 90 * DAY, NOW, 7);
    expect(ticks[ticks.length - 1]).toBe(NOW);
    expect(ticks.length).toBeLessThanOrEqual(7);
    expect(new Set(ticks).size).toBe(ticks.length);
  });
});
