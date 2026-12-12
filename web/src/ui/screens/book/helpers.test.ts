import { describe, expect, it } from "vitest";
import { buildChart, xTicks, yTicks } from "./history";
import { formatDisplayPrice, formatMoneyShort } from "./money";
import { joinNames, listPrice, lowestSeenAt, ownedGroups, pointDiscount, priceRows, reasonText, shownDiscount, typicalPrice } from "./prices";
import { DAY, NOW, connections, converted, detail, offer, point, price, settings } from "./testData";

describe("money", () => {
  it("shows a converted price as ≈ display with the charged price after it", () => {
    expect(formatDisplayPrice(converted(630, "GBP", 799, "USD"), "uk")).toEqual({ primary: "≈ £6.30", secondary: "(US$7.99)" });
    expect(formatDisplayPrice(price(499), "us")).toEqual({ primary: "$4.99", secondary: null });
  });

  it("drops the cents from whole rule amounts", () => {
    expect(formatMoneyShort({ amount: 800, currency: "USD" }, "us")).toBe("$8");
    expect(formatMoneyShort({ amount: 750, currency: "USD" }, "us")).toBe("$7.50");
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
      "No discount · at list price",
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

  it("takes the list price most offers agree on, the median of the range, and where the low was seen", () => {
    const d = detail();
    expect(listPrice(d, "USD")!.display.amount).toBe(1799);
    expect(typicalPrice(d, "USD", NOW)).toBe(1799);
    // A long sale outweighs the list price once it has held for most of the range.
    const sale = detail({ history: [{ retailer: "audible", points: [point(NOW - 90 * DAY, price(1799), price(1799)), point(NOW - 60 * DAY, price(999), price(1799))] }] });
    expect(typicalPrice(sale, "USD", NOW)).toBe(999);
    expect(lowestSeenAt(d, "USD")).toEqual({ retailer: "chirp", at: NOW - 31 * DAY });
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
