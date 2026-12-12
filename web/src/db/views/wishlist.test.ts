// @vitest-environment node
import { describe, expect, it } from "vitest";
import type * as C from "../../core";
import type { OriginView, WishlistPage, WishlistQuery } from "../api";
import { aTbrBook, aWishlistItem, anObservation } from "../testing/builders";
import { VIEW_BUDGET_MS, bestOf } from "../testing/perf";
import { seed } from "../testing/seed";
import { T0, openTestDatabase } from "../testing/testDb";

const D = 24 * 3_600_000;
const DUNE = { title: "Dune", authors: "Frank Herbert" };
const EMMA = { title: "Emma", authors: "Jane Austen" };
const HOBBIT = { title: "The Hobbit", authors: "J R R Tolkien" };
const ANATHEM = { title: "Anathem", authors: "Neal Stephenson" };
const FOUNDATION = { title: "Foundation", authors: "Isaac Asimov" };

async function setup(settings: Partial<C.Settings> = {}) {
  const db = await openTestDatabase({ settings: { trackedRetailers: ["audible", "kindle", "chirp"], ...settings } });
  return { db, s: seed(db) };
}

const q = (p: Partial<WishlistQuery> = {}): WishlistQuery => ({
  sort: "title", dir: "asc", window: { offset: 0, limit: 50 }, ...p,
});
const names = (page: WishlistPage) => page.items.map((r) => (r.format === "any" ? r.title : `${r.title}/${r.format}`));
const exportView = (e: C.LibraryExport): OriginView => ({ origin: `export:${e.id}`, kind: "export", label: e.displayName });
const retailerView = (r: C.RetailerCode, label: string): OriginView => ({ origin: `retailer:${r}`, kind: "retailer", label });
const usd = (amount: number): C.DisplayPrice => ({
  charged: { amount, currency: "USD" }, display: { amount, currency: "USD" }, converted: false, unconvertible: false,
  ratesDate: null,
});

describe("wishlist", () => {
  it("lists TBR rows with origins, muted flag and addedAt", async () => {
    const { db, s } = await setup();
    const sg = s.exportList({ kind: "storygraph", displayName: "StoryGraph", importedAt: T0 + 2 * D }, [DUNE, EMMA]);
    s.wishlist(aWishlistItem({ origin: "retailer:audible", ...DUNE, format: "audiobook", firstSeen: T0 + D, lastSeen: T0 + D }));
    s.tbr(
      aTbrBook({ ...DUNE, imageUrl: "https://img.example/dune.jpg" }),
      aTbrBook({ ...EMMA }),
      aTbrBook({ ...FOUNDATION, format: "ebook", isInternal: true }),
    );
    s.mute(EMMA);

    const page = db.views.wishlist(q());
    const audible = retailerView("audible", "Audible wishlist");
    expect(page.items).toEqual([
      { ...DUNE, format: "any", imageUrl: "https://img.example/dune.jpg", origins: [exportView(sg), audible],
        muted: false, bestDeal: null, addedAt: T0 + D },
      { ...EMMA, format: "any", imageUrl: null, origins: [exportView(sg)], muted: true, bestDeal: null, addedAt: T0 + 2 * D },
    ]);
    expect(page.total).toBe(2);
    expect(page.offset).toBe(0);
    expect(page.origins).toEqual([exportView(sg), audible]);
    expect(page.empty).toBeNull();
  });

  it("filters by origin, a single export or a retailer wishlist", async () => {
    const { db, s } = await setup();
    const sg = s.exportList({ kind: "storygraph", displayName: "StoryGraph" }, [DUNE, EMMA]);
    const gr = s.exportList({ displayName: "Goodreads", importedAt: T0 + D }, [HOBBIT]);
    s.wishlist(aWishlistItem({ origin: "retailer:audible", ...EMMA, format: "audiobook" }));
    s.tbr(aTbrBook({ ...DUNE }), aTbrBook({ ...EMMA }), aTbrBook({ ...HOBBIT }));

    expect(names(db.views.wishlist(q({ origin: `export:${sg.id}` })))).toEqual(["Dune", "Emma"]);
    expect(names(db.views.wishlist(q({ origin: `export:${gr.id}` })))).toEqual(["The Hobbit"]);
    expect(names(db.views.wishlist(q({ origin: "retailer:audible" })))).toEqual(["Emma"]);
    const none = db.views.wishlist(q({ origin: "retailer:kindle" }));
    expect(none.items).toEqual([]);
    expect(none.total).toBe(0);
    expect(none.empty).toBe("filtered_out");
  });

  it("filters by muted include, only and exclude", async () => {
    const { db, s } = await setup();
    s.exportList({}, [DUNE, EMMA, HOBBIT]);
    s.tbr(aTbrBook({ ...DUNE }), aTbrBook({ ...EMMA }), aTbrBook({ ...HOBBIT }));
    s.mute(EMMA);
    s.mute(HOBBIT, false);

    expect(names(db.views.wishlist(q()))).toEqual(["Dune", "Emma", "The Hobbit"]);
    expect(names(db.views.wishlist(q({ muted: "include" })))).toEqual(["Dune", "Emma", "The Hobbit"]);
    expect(names(db.views.wishlist(q({ muted: "only" })))).toEqual(["Emma"]);
    expect(names(db.views.wishlist(q({ muted: "exclude" })))).toEqual(["Dune", "The Hobbit"]);
  });

  it("filters by format", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook({ ...DUNE, format: "ebook" }), aTbrBook({ ...DUNE, format: "audiobook" }), aTbrBook({ ...EMMA }));
    expect(names(db.views.wishlist(q({ formats: ["ebook"] })))).toEqual(["Dune/ebook"]);
    expect(names(db.views.wishlist(q({ formats: ["any", "audiobook"] })))).toEqual(["Dune/audiobook", "Emma"]);
    expect(names(db.views.wishlist(q({ formats: [] })))).toEqual(["Dune/audiobook", "Dune/ebook", "Emma"]);
  });

  it("multiList keeps books on more than one list", async () => {
    const { db, s } = await setup();
    s.exportList({}, [DUNE, EMMA, HOBBIT]);
    s.exportList({ displayName: "Goodreads 2", importedAt: T0 + D }, [DUNE]);
    s.wishlist(aWishlistItem({ origin: "retailer:kindle", ...EMMA, format: "ebook" }));
    s.tbr(aTbrBook({ ...DUNE }), aTbrBook({ ...EMMA }), aTbrBook({ ...HOBBIT }));

    const page = db.views.wishlist(q({ multiList: true }));
    expect(names(page)).toEqual(["Dune", "Emma"]);
    expect(page.items.map((r) => r.origins.length)).toEqual([2, 2]);
  });

  it("withDeal and bestDeal use qualifying visible offers only", async () => {
    const { db, s } = await setup();
    s.exportList({}, [DUNE, EMMA, HOBBIT, FOUNDATION]);
    s.tbr(
      aTbrBook({ ...DUNE, format: "audiobook" }),
      aTbrBook({ ...DUNE, format: "ebook" }),
      aTbrBook({ ...EMMA }),
      aTbrBook({ ...HOBBIT }),
      aTbrBook({ ...FOUNDATION }),
    );
    s.mute(FOUNDATION);
    s.observations(
      // Dune: each concrete row takes its own format's card.
      anObservation({ ...DUNE, listPrice: 2000, currentPrice: 500 }),
      anObservation({ ...DUNE, retailer: "kindle", format: "ebook", listPrice: 1500, currentPrice: 600 }),
      // Emma (any): the best over both formats, here the cheaper ebook.
      anObservation({ ...EMMA, listPrice: 2000, currentPrice: 500 }),
      anObservation({ ...EMMA, retailer: "kindle", format: "ebook", listPrice: 1500, currentPrice: 450 }),
      // The Hobbit: nothing qualifying and visible.
      anObservation({ ...HOBBIT, listPrice: 2000, currentPrice: 1500 }),                            // 25%: too small
      anObservation({ ...HOBBIT, retailer: "kobo_ebook", format: "ebook", listPrice: 2000, currentPrice: 200 }), // untracked
      anObservation({ ...HOBBIT, retailer: "kindle", format: "ebook", currentPrice: 100, isInternal: true }),  // internal
      anObservation({ ...HOBBIT, retailer: "chirp", observedAt: T0, currentPrice: 300 }),
      anObservation({ ...HOBBIT, retailer: "chirp", observedAt: T0 + D, currentPrice: 2000 }),       // newer, not a deal
      // Foundation: qualifying, but muted.
      anObservation({ ...FOUNDATION, currentPrice: 100 }),
    );

    const all = db.views.wishlist(q());
    expect(all.items.map((r) => [r.title, r.format, r.bestDeal])).toEqual([
      ["Dune", "audiobook", { retailer: "audible", price: usd(500), discountPct: 75 }],
      ["Dune", "ebook", { retailer: "kindle", price: usd(600), discountPct: 60 }],
      ["Emma", "any", { retailer: "kindle", price: usd(450), discountPct: 70 }],
      ["Foundation", "any", null],
      ["The Hobbit", "any", null],
    ]);
    const withDeal = db.views.wishlist(q({ withDeal: true }));
    expect(names(withDeal)).toEqual(["Dune/audiobook", "Dune/ebook", "Emma"]);
    expect(withDeal.total).toBe(3);
  });

  it("sorts by title, author, added and discount, with no-deal rows last", async () => {
    const { db, s } = await setup();
    s.exportList({ importedAt: T0 }, [EMMA]);
    s.exportList({ displayName: "Later", importedAt: T0 + D }, [DUNE, HOBBIT]);
    s.tbr(aTbrBook({ ...DUNE }), aTbrBook({ ...EMMA }), aTbrBook({ ...HOBBIT }), aTbrBook({ ...ANATHEM }));
    s.observations(
      anObservation({ ...DUNE, listPrice: 2000, currentPrice: 500 }),   // 75%
      anObservation({ ...EMMA, listPrice: 1000, currentPrice: 400 }),   // 60%
    );
    const sorted = (sort: WishlistQuery["sort"], dir: WishlistQuery["dir"]) => names(db.views.wishlist(q({ sort, dir })));

    expect(sorted("title", "asc")).toEqual(["Anathem", "Dune", "Emma", "The Hobbit"]);
    expect(sorted("title", "desc")).toEqual(["The Hobbit", "Emma", "Dune", "Anathem"]);
    expect(sorted("author", "asc")).toEqual(["Dune", "The Hobbit", "Emma", "Anathem"]);
    expect(sorted("author", "desc")).toEqual(["Anathem", "Emma", "The Hobbit", "Dune"]);
    // Anathem has no current origin, so addedAt 0. Ties break by title ascending in both directions.
    expect(sorted("added", "asc")).toEqual(["Anathem", "Emma", "Dune", "The Hobbit"]);
    expect(sorted("added", "desc")).toEqual(["Dune", "The Hobbit", "Emma", "Anathem"]);
    expect(sorted("discount", "asc")).toEqual(["Emma", "Dune", "Anathem", "The Hobbit"]);
    expect(sorted("discount", "desc")).toEqual(["Dune", "Emma", "Anathem", "The Hobbit"]);

    const page = db.views.wishlist(q({ window: { offset: 1, limit: 2 } }));
    expect(names(page)).toEqual(["Dune", "Emma"]);
    expect(page.total).toBe(4);
    expect(page.offset).toBe(1);
  });

  it("searches title words and author names", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook({ ...DUNE }), aTbrBook({ ...EMMA }), aTbrBook({ ...HOBBIT }));
    s.tbr(aTbrBook({ title: "Dune Messiah", authors: "Frank Herbert", format: "ebook", isInternal: true }));
    expect(names(db.views.wishlist(q({ search: "dune" })))).toEqual(["Dune"]);
    expect(names(db.views.wishlist(q({ search: "Austen" })))).toEqual(["Emma"]);
    expect(names(db.views.wishlist(q({ search: "hobbit  tolkien" })))).toEqual(["The Hobbit"]);
    expect(names(db.views.wishlist(q({ search: "herbert emma" })))).toEqual([]);
    expect(names(db.views.wishlist(q({ search: "   " })))).toEqual(["Dune", "Emma", "The Hobbit"]);
  });

  it("tbrTotals counts distinct books, multi-list books and muted books", async () => {
    const { db, s } = await setup();
    s.exportList({}, [DUNE, EMMA, HOBBIT]);
    s.exportList({ displayName: "Second", importedAt: T0 + D }, [HOBBIT]);
    s.wishlist(
      aWishlistItem({ origin: "retailer:audible", ...DUNE, format: "audiobook" }),
      aWishlistItem({ origin: "retailer:kobo_audiobook", ...EMMA, format: "audiobook" }), // untracked: not a list
    );
    s.tbr(
      aTbrBook({ ...DUNE, format: "audiobook" }),
      aTbrBook({ ...DUNE, format: "ebook" }),
      aTbrBook({ ...EMMA }),
      aTbrBook({ ...HOBBIT }),
      aTbrBook({ ...FOUNDATION, format: "ebook", isInternal: true }),
    );
    s.mute(EMMA);
    s.mute(FOUNDATION);
    s.mute(ANATHEM);

    const totals = db.views.tbrTotals();
    expect(totals).toEqual({ tbr: 3, multiList: 2, muted: 1 });
    expect(db.views.wishlist(q({ search: "nothing matches" })).totals).toEqual(totals);
  });

  it("tbrTotals counts one book once across author spellings, by match key", async () => {
    const { db, s } = await setup();
    const dotted = { title: "The Hobbit", authors: "J.R.R. Tolkien" };
    const spaced = { title: "The Hobbit", authors: "J. R. R. Tolkien" };
    s.wishlist(
      aWishlistItem({ origin: "retailer:kindle", ...dotted, format: "ebook" }),
      aWishlistItem({ origin: "retailer:audible", ...spaced, format: "audiobook" }),
    );
    s.tbr(aTbrBook({ ...dotted, format: "ebook" }), aTbrBook({ ...spaced, format: "audiobook" }));

    expect(db.views.tbrTotals()).toEqual({ tbr: 1, multiList: 1, muted: 0 });
    const page = db.views.wishlist(q());
    expect(page.items).toHaveLength(2);           // one row per TBR row: the screen lists both formats
    expect(page.items.map((r) => r.origins.map((o) => o.origin))).toEqual([
      ["retailer:audible", "retailer:kindle"],
      ["retailer:audible", "retailer:kindle"],
    ]);
    expect(page.totals).toEqual({ tbr: 1, multiList: 1, muted: 0 });

    s.mute(dotted);                                // one spelling muted: its deals hide, the other's still show
    expect(db.views.tbrTotals().muted).toBe(0);
    s.mute(spaced);
    expect(db.views.tbrTotals()).toEqual({ tbr: 1, multiList: 1, muted: 1 });
  });

  it("an untracked retailer's wishlist is not an origin", async () => {
    const { db, s } = await setup();
    const gr = s.exportList({ importedAt: T0 }, [DUNE, EMMA]);
    s.wishlist(aWishlistItem({ origin: "retailer:librofm", ...DUNE, format: "audiobook", firstSeen: T0 - D, lastSeen: T0 }));
    s.tbr(aTbrBook({ ...DUNE }), aTbrBook({ ...EMMA }));

    const page = db.views.wishlist(q());
    expect(page.origins).toEqual([exportView(gr)]);
    expect(page.items[0]).toMatchObject({ ...DUNE, origins: [exportView(gr)], addedAt: T0 });
    expect(db.views.wishlist(q({ origin: "retailer:librofm" })).items).toEqual([]);
    expect(db.views.wishlist(q({ multiList: true })).items).toEqual([]);
    expect(db.views.tbrTotals().multiList).toBe(0);
  });

  it("reports no_tbr and filtered_out", async () => {
    const { db, s } = await setup();
    const empty = db.views.wishlist(q());
    expect(empty).toMatchObject({ items: [], total: 0, empty: "no_tbr", totals: { tbr: 0, multiList: 0, muted: 0 } });

    s.tbr(aTbrBook({ ...FOUNDATION, format: "ebook", isInternal: true }));
    expect(db.views.wishlist(q()).empty).toBe("no_tbr");

    s.tbr(aTbrBook({ ...DUNE }));
    expect(db.views.wishlist(q()).empty).toBeNull();
    expect(db.views.wishlist(q({ search: "emma" })).empty).toBe("filtered_out");
    expect(db.views.wishlist(q({ withDeal: true })).empty).toBe("filtered_out");
    // Paging past the end is not an empty state.
    expect(db.views.wishlist(q({ window: { offset: 10, limit: 10 } }))).toMatchObject({ items: [], total: 1, empty: null });
  });

  it("pages 1,300 rows in a stable order with no repeats or gaps", async () => {
    const { db, s } = await setup();
    const books = Array.from({ length: 1300 }, (_, i) => ({
      title: `Book ${String(i).padStart(4, "0")}`, authors: `Author ${i % 7}`,
    }));
    s.exportList({ importedAt: T0 }, books.slice(0, 650));
    s.exportList({ displayName: "Second", importedAt: T0 + D }, books.slice(400));
    s.wishlist(...books.slice(0, 300).map((b) => aWishlistItem({ origin: "retailer:audible", ...b, format: "audiobook" })));
    s.tbr(...books.map((b, i) => aTbrBook({ ...b, format: i % 3 === 0 ? "ebook" : "any" })));
    s.observations(...books.filter((_, i) => i % 5 === 0).map((b, i) =>
      anObservation({ ...b, retailer: "kindle", format: "ebook", listPrice: 2000, currentPrice: 400 + (i % 4) * 100 })));

    for (const sort of ["title", "author", "added", "discount"] as const) {
      for (const dir of ["asc", "desc"] as const) {
        const seen: string[] = [];
        let total = -1;
        for (let offset = 0; offset < 1300; offset += 100) {
          const { value: page, ms } = bestOf(3, () => db.views.wishlist(q({ sort, dir, window: { offset, limit: 100 } })));
          expect(ms).toBeLessThan(VIEW_BUDGET_MS);
          total = page.total;
          seen.push(...page.items.map((r) => `${r.title}\u001f${r.authors}\u001f${r.format}`));
        }
        expect(total).toBe(1300);
        expect(seen).toHaveLength(1300);
        expect(new Set(seen).size).toBe(1300);
      }
    }
  }, 30_000); // best of three on every page

  it("stays fast with 1,250 books and a year of price history", async () => {
    const { db } = await seedHistory();
    expect(db.sql.value<number>("SELECT COUNT(*) FROM price_observation")).toBeGreaterThan(300_000);
    // Best of three per page, so one GC pause does not fail the run.
    const timed = (query: WishlistQuery) => {
      const { value: page, ms: best } = bestOf(3, () => db.views.wishlist(query));
      return { page, best };
    };
    const timings: Record<string, number> = {};
    for (const sort of ["title", "author", "added", "discount"] as const) {
      for (const offset of [0, 600, 1200]) {
        const { page, best } = timed(q({ sort, dir: "desc", window: { offset, limit: 100 } }));
        expect(page.total).toBe(1_250);
        expect(page.items).toHaveLength(offset === 1200 ? 50 : 100);
        timings[`${sort}@${offset}`] = best;
      }
    }
    const withDeal = timed(q({ withDeal: true, sort: "discount", dir: "desc", window: { offset: 0, limit: 100 } }));
    expect(withDeal.page.total).toBeGreaterThan(0);
    timings.withDeal = withDeal.best;
    timings.tbrTotals = bestOf(3, () => db.views.tbrTotals()).ms;
    console.info(`wishlist timings (ms): ${JSON.stringify(Object.fromEntries(
      Object.entries(timings).map(([k, v]) => [k, Math.round(v * 10) / 10])))}`);
    for (const ms of Object.values(timings)) expect(ms).toBeLessThan(VIEW_BUDGET_MS);
  }, 60_000);
});

/**
 * A year of realistic history: 1,250 TBR books ("any") on two exports (250 on both) and 300 on the Audible wishlist,
 * each priced weekly at Audible and Kindle and every other book at Chirp, with a heartbeat row between real rows.
 * One run per week; about 320k rows, bulk-inserted with one INSERT ... SELECT.
 */
async function seedHistory() {
  const { db, s } = await setup();
  const W = 7 * D;
  const books = Array.from({ length: 1_250 }, (_, i) => ({ title: `Book ${String(i).padStart(4, "0")}`, authors: `Author ${i % 9}` }));
  db.tx(() => {
    for (let w = 1; w <= 52; w++) s.run({ id: w, startedAt: T0 - (52 - w) * W });
    s.exportList({ importedAt: T0 - 300 * D }, books.slice(0, 750));
    s.exportList({ displayName: "Second", importedAt: T0 - 100 * D }, books.slice(500));
    s.wishlist(...books.slice(0, 300).map((b, i) =>
      aWishlistItem({ origin: "retailer:audible", ...b, format: "audiobook", firstSeen: T0 - i * D, lastSeen: T0 })));
    s.tbr(...books.map((b) => aTbrBook(b)));
    db.sql.run(
      `WITH RECURSIVE weeks(w) AS (SELECT 1 UNION ALL SELECT w + 1 FROM weeks WHERE w < 52),
       keys(title, authors, retailer, format, i) AS (
         SELECT t.title, t.authors, r.retailer, r.format, CAST(substr(t.title, 6) AS INTEGER)
           FROM tbr_book t,
                (SELECT 'audible' AS retailer, 'audiobook' AS format UNION ALL SELECT 'kindle', 'ebook'
                 UNION ALL SELECT 'chirp', 'audiobook') r)
       INSERT INTO price_observation(run_id, retailer, title, authors, format, currency, list_price, current_price,
                                     observed_at, is_internal, is_heartbeat)
       SELECT w, retailer, title, authors, format, 'USD', 2000, 300 + ((i * 7 + w) % 5) * 300,
              ${T0} - (52 - w) * ${W} - h * ${D}, 0, h
         FROM keys, weeks, (SELECT 0 AS h UNION ALL SELECT 1)
        WHERE retailer <> 'chirp' OR i % 2 = 0`,
    );
  });
  return { db };
}
