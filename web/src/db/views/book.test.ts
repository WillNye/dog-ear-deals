// @vitest-environment node
import { describe, expect, it } from "vitest";
import type * as C from "../../core";
import { aTbrBook, aWishlistItem, anObservation, anOwnedBook } from "../testing/builders";
import { seed } from "../testing/seed";
import { T0, openTestDatabase } from "../testing/testDb";

const D = 24 * 3_600_000;
const DUNE = { title: "Dune", authors: "Frank Herbert" };
const EMMA = { title: "Emma", authors: "Jane Austen" };

async function setup(settings: Partial<C.Settings> = {}) {
  const db = await openTestDatabase({ settings: { trackedRetailers: ["audible", "kindle", "chirp"], ...settings } });
  return { db, s: seed(db) };
}

describe("book", () => {
  it("returns null for an unknown book", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook({ ...EMMA }));
    s.observations(anObservation({ ...EMMA }));
    expect(db.views.book(DUNE, { range: "90d" })).toBeNull();
  });

  it("resolves the format: requested, TBR, best offer, audiobook", async () => {
    const requested = await setup();
    requested.s.tbr(aTbrBook({ format: "audiobook" }));
    expect(requested.db.views.book(DUNE, { format: "ebook", range: "90d" })?.format).toBe("ebook");

    const tbr = await setup();
    tbr.s.tbr(aTbrBook({ format: "ebook" }));
    tbr.s.observations(anObservation({ currentPrice: 100 }));
    expect(tbr.db.views.book(DUNE, { range: "90d" })).toMatchObject({ format: "ebook", tbrFormats: ["ebook"] });

    const best = await setup();
    best.s.tbr(aTbrBook({ format: "any" }));
    best.s.observations(
      anObservation({ currentPrice: 500 }),
      anObservation({ retailer: "kindle", format: "ebook", currentPrice: 300 }),
    );
    expect(best.db.views.book(DUNE, { range: "90d" })).toMatchObject({ format: "ebook", formats: ["audiobook", "ebook"] });

    const fallback = await setup();
    fallback.s.tbr(aTbrBook({ format: "any" }));
    expect(fallback.db.views.book(DUNE, { range: "90d" })).toMatchObject({ format: "audiobook", offers: [] });
  });

  it("lists every retailer's active price for the format, qualifying or not, cheapest first", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook());
    s.observations(
      anObservation({ retailer: "audible", currentPrice: 300, observedAt: T0 - 2 * D }),   // superseded
      anObservation({ retailer: "audible", currentPrice: 1900, observedAt: T0 }),          // 5%: not qualifying
      anObservation({ retailer: "chirp", currentPrice: 400, observedAt: T0 - D }),
      anObservation({ retailer: "kindle", format: "ebook", currentPrice: 100 }),           // another format
    );
    const detail = db.views.book(DUNE, { format: "audiobook", range: "all" })!;
    expect(detail.offers.map((o) => [o.observation.retailer, o.observation.currentPrice, o.qualifies])).toEqual([
      ["chirp", 400, true],
      ["audible", 1900, false],
    ]);
    expect(detail.summary).toMatchObject({ lowestNowRetailer: "chirp", retailerCount: 2, bestDiscountPct: 80 });
  });

  it("excludes internal rows and untracked retailers", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook({ format: "audiobook" }), aTbrBook({ format: "ebook", isInternal: true }));
    s.observations(
      anObservation({ currentPrice: 500 }),
      anObservation({ currentPrice: 100, observedAt: T0 + 1, isInternal: true }),
      anObservation({ retailer: "kobo_audiobook", currentPrice: 200 }),
      anObservation({ retailer: "kindle", format: "ebook", currentPrice: 300, isInternal: true }),
    );
    const detail = db.views.book(DUNE, { range: "all" })!;
    expect(detail).toMatchObject({ format: "audiobook", formats: ["audiobook"], tbrFormats: ["audiobook"] });
    expect(detail.offers.map((o) => [o.observation.retailer, o.observation.currentPrice])).toEqual([["audible", 500]]);
    expect(detail.history.map((h) => [h.retailer, h.points.map((p) => p.current.charged.amount)])).toEqual([["audible", [500]]]);
    expect(detail.summary.lowestEver?.display.amount).toBe(500);
    const ebook = db.views.book(DUNE, { format: "ebook", range: "all" })!;
    expect(ebook.offers).toEqual([]);
    expect(ebook.history).toEqual([]);
  });

  it("a muted book still shows offers and history", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook());
    s.observations(anObservation({ currentPrice: 500, observedAt: T0 - D }), anObservation({ currentPrice: 400 }));
    s.mute(DUNE);
    const detail = db.views.book(DUNE, { range: "90d" })!;
    expect(detail.muted).toBe(true);
    expect(detail.offers.map((o) => o.observation.currentPrice)).toEqual([400]);
    expect(detail.history[0].points.map((p) => p.current.charged.amount)).toEqual([500, 400]);
    expect(db.views.deals({ mode: "all", sort: "discount", dir: "desc", window: { offset: 0, limit: 50 } }).items).toEqual([]);
  });

  it("history respects the range and converts each point at its own date's rates", async () => {
    const { db, s } = await setup({ region: "uk", criteria: { maxPrice: { amount: 700, currency: "GBP" }, minDiscountPct: 30 } });
    s.tbr(aTbrBook());
    s.fx({ date: "2026-06-01", perEur: { GBP: 0.8, USD: 1.0 } }, { date: "2026-11-30", perEur: { GBP: 0.9, USD: 1.0 } });
    const june = Date.UTC(2026, 5, 2, 12);
    const december = Date.UTC(2026, 11, 1, 10);
    s.observations(
      anObservation({ retailer: "chirp", currentPrice: 800, observedAt: december }),
      anObservation({ currentPrice: 500, observedAt: june }),
      anObservation({ currentPrice: 500, observedAt: december, isHeartbeat: true }),
    );
    const year = db.views.book(DUNE, { range: "1y" })!;
    expect(year.range).toBe("1y");
    expect(year.ratesDate).toBe("2026-11-30");
    expect(year.history.map((h) => h.retailer)).toEqual(["audible", "chirp"]);
    const points = year.history[0].points;
    expect(points.map((p) => ({ at: p.at, isHeartbeat: p.isHeartbeat, ratesDate: p.current.ratesDate,
      current: p.current.display.amount, list: p.list.display.amount }))).toEqual([
      { at: june, isHeartbeat: false, ratesDate: "2026-06-01", current: 400, list: 1600 },
      { at: december, isHeartbeat: true, ratesDate: "2026-11-30", current: 450, list: 1800 },
    ]);
    expect(points[0].current).toMatchObject({ charged: { amount: 500, currency: "USD" }, converted: true });
    expect(points[1].list.ratesDate).toBe("2026-11-30");

    const recent = db.views.book(DUNE, { range: "90d" })!;
    expect(recent.history.map((h) => [h.retailer, h.points.map((p) => p.at)])).toEqual([
      ["audible", [december]],
      ["chirp", [december]],
    ]);
  });

  it("keeps an unconvertible price, flagged and ordered after convertible ones", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook());
    s.fx({ date: "2026-11-30", perEur: { USD: 1.05 } });                     // no JPY rate
    s.observations(
      anObservation({ retailer: "chirp", currency: "JPY", listPrice: 2000, currentPrice: 100 }),
      anObservation({ retailer: "audible", currency: "USD", currentPrice: 500 }),
    );
    const detail = db.views.book(DUNE, { range: "90d" })!;
    expect(detail.offers.map((o) => [o.observation.retailer, o.price.unconvertible])).toEqual([
      ["audible", false],
      ["chirp", true],
    ]);
    expect(detail.offers[1].price).toMatchObject({
      charged: { amount: 100, currency: "JPY" }, display: { amount: 100, currency: "JPY" }, converted: false,
    });
    const chirp = detail.history.find((h) => h.retailer === "chirp")!;
    expect(chirp.points.map((p) => [p.current.unconvertible, p.list.unconvertible])).toEqual([[true, true]]);
    expect(detail.summary).toMatchObject({ lowestNowRetailer: "audible", retailerCount: 2 });
  });

  it("summary covers all history, beyond the chosen range", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook());
    s.observations(
      anObservation({ currentPrice: 300, observedAt: T0 - 200 * D }),
      anObservation({ currentPrice: 500, observedAt: T0 }),
    );
    const detail = db.views.book(DUNE, { range: "90d" })!;
    expect(detail.history[0].points.map((p) => p.current.charged.amount)).toEqual([500]);
    expect(detail.summary.lowestEver?.display.amount).toBe(300);
    expect(detail.summary.lowestNow?.display.amount).toBe(500);
    expect(db.views.book(DUNE, { range: "1y" })!.history[0].points).toHaveLength(2);
  });

  it("owned lists tracked retailers' matching formats", async () => {
    const { db, s } = await setup();
    s.owned(
      anOwnedBook({ retailer: "kindle", format: "ebook", imageUrl: "https://covers/kindle.jpg" }),
      anOwnedBook({ retailer: "audible", format: "audiobook", authors: "FRANK HERBERT", imageUrl: "https://covers/loose.jpg" }),
      anOwnedBook({ retailer: "audible", format: "audiobook" }),
      anOwnedBook({ retailer: "kobo_ebook", format: "ebook" }),          // untracked
      anOwnedBook({ ...EMMA, retailer: "chirp" }),
    );
    const detail = db.views.book(DUNE, { range: "90d" })!;
    expect(detail.owned).toEqual([
      { retailer: "audible", format: "audiobook" },
      { retailer: "kindle", format: "ebook" },
    ]);
    expect(detail).toMatchObject({ ...DUNE, tbrFormats: [], formats: [], format: "audiobook", origins: [], muted: false });
    expect(detail.imageUrl).toBe("https://covers/kindle.jpg");
  });

  it("prefers the TBR cover", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook({ imageUrl: "https://covers/tbr.jpg" }));
    s.owned(anOwnedBook({ imageUrl: "https://covers/owned.jpg" }));
    expect(db.views.book(DUNE, { range: "90d" })!.imageUrl).toBe("https://covers/tbr.jpg");
  });

  it("origins and tbrFormats come from the wishlist and TBR", async () => {
    const { db, s } = await setup();
    s.exportList({ displayName: "Goodreads" }, [DUNE]);
    s.wishlist(
      aWishlistItem({ origin: "retailer:audible", format: "audiobook" }),
      aWishlistItem({ origin: "retailer:kobo_ebook", format: "ebook" }),     // untracked: not an origin
    );
    s.tbr(aTbrBook({ format: "ebook" }), aTbrBook({ format: "audiobook" }));
    const detail = db.views.book(DUNE, { range: "90d" })!;
    expect(detail.tbrFormats).toEqual(["audiobook", "ebook"]);
    expect(detail.formats).toEqual(["audiobook", "ebook"]);
    expect(detail.format).toBe("audiobook");
    expect(detail.origins).toEqual([
      { origin: "export:1", kind: "export", label: "Goodreads" },
      { origin: "retailer:audible", kind: "retailer", label: "Audible wishlist" },
    ]);
  });

  it("a book known only from a list or an old price still opens", async () => {
    const listed = await setup();
    listed.s.exportList({}, [DUNE]);
    expect(listed.db.views.book(DUNE, { range: "90d" })).toMatchObject({ tbrFormats: [], offers: [], history: [] });

    const priced = await setup();
    priced.s.observations(anObservation());
    expect(priced.db.views.book(DUNE, { range: "90d" })).toMatchObject({ tbrFormats: [], offers: [], history: [] });

    const internal = await setup();
    internal.s.observations(anObservation({ isInternal: true }));
    expect(internal.db.views.book(DUNE, { range: "90d" })).toBeNull();
  });
});
