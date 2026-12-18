// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildTbr } from "../../core";
import type * as C from "../../core";
import type { DealSort, DealsPage, DealsQuery, SortDir } from "../api";
import { aTbrBook, aWishlistItem, anObservation, anOwnedBook } from "../testing/builders";
import { VIEW_BUDGET_MS, bestOf } from "../testing/perf";
import { seed } from "../testing/seed";
import { T0, openTestDatabase } from "../testing/testDb";

const D = 24 * 3_600_000;
const EMMA = { title: "Emma", authors: "Jane Austen" };
const ULYSSES = { title: "Ulysses", authors: "James Joyce" };
const MOBY = { title: "Moby Dick", authors: "Herman Melville" };

async function setup(settings: Partial<C.Settings> = {}) {
  const db = await openTestDatabase({ settings: { trackedRetailers: ["audible", "kindle", "chirp"], ...settings } });
  return { db, s: seed(db) };
}

const query = (p: Partial<DealsQuery> = {}): DealsQuery => ({
  mode: "all", sort: "discount", dir: "desc", window: { offset: 0, limit: 50 }, ...p,
});
const cards = (p: { items: C.DealCard[] }) => p.items.map((c) => `${c.title}/${c.format}`);

describe("deals", () => {
  it("latest shows only the last succeeded run's non-heartbeat rows", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook(), aTbrBook({ ...EMMA }), aTbrBook({ ...ULYSSES }));
    s.run({ id: 1 });
    s.run({ id: 2, startedAt: T0 + D });
    s.run({ id: 3, startedAt: T0 + 2 * D, status: "failed" });
    s.observations(
      anObservation({ runId: 1, currentPrice: 500 }),
      anObservation({ runId: 2, ...EMMA, currentPrice: 400, observedAt: T0 + D }),
      anObservation({ runId: 2, currentPrice: 500, observedAt: T0 + D, isHeartbeat: true }),
      anObservation({ runId: 3, ...ULYSSES, currentPrice: 300, observedAt: T0 + 2 * D }),
    );
    const latest = db.views.deals(query({ mode: "latest" }));
    expect(cards(latest)).toEqual(["Emma/audiobook"]);
    expect(latest).toMatchObject({ total: 1, offset: 0, latestRunId: 2, empty: null });
    expect(cards(db.views.deals(query({ mode: "all" })))).toEqual(["Ulysses/audiobook", "Emma/audiobook", "Dune/audiobook"]);
  });

  it("latest with no succeeded run is empty with no_check_yet", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook());
    s.run({ id: 1, status: "failed" });
    s.observations(anObservation({ runId: 1 }));
    expect(db.views.deals(query({ mode: "latest" }))).toMatchObject({
      items: [], total: 0, empty: "no_check_yet", latestRunId: null,
    });
  });

  it("all shows qualifying active prices", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook(), aTbrBook({ ...EMMA }));
    s.run({ id: 1 });
    s.run({ id: 2 });
    s.observations(
      anObservation({ runId: 1, currentPrice: 500, observedAt: T0 }),
      anObservation({ runId: 2, currentPrice: 1900, observedAt: T0 + D }),          // newer, 5%: Dune no longer qualifies
      anObservation({ runId: 1, ...EMMA, retailer: "kindle", format: "ebook", currentPrice: 300 }),
      anObservation({ runId: 1, ...EMMA, retailer: "chirp", currentPrice: 1500 }),  // 25%: not qualifying
    );
    const page = db.views.deals(query());
    expect(cards(page)).toEqual(["Emma/ebook"]);
    expect(page.items[0].best).toMatchObject({ discountPct: 85, qualifies: true });
    expect(page.items[0].others).toEqual([]);
  });

  it("criteria apply at read time", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook(), aTbrBook({ ...EMMA }));
    s.run({ id: 1 });
    s.observations(
      anObservation({ currentPrice: 500 }),             // 75%
      anObservation({ ...EMMA, currentPrice: 200 }),    // 90%
    );
    expect(cards(db.views.deals(query()))).toEqual(["Emma/audiobook", "Dune/audiobook"]);
    const rows = db.sql.value<number>("SELECT COUNT(*) FROM price_observation");
    db.settings.save({ ...db.settings.get(), criteria: { maxPrice: { amount: 800, currency: "USD" }, minDiscountPct: 80 } });
    expect(cards(db.views.deals(query()))).toEqual(["Emma/audiobook"]);
    expect(db.sql.value<number>("SELECT COUNT(*) FROM price_observation")).toBe(rows);
  });

  it("groups retailers into one card per book and format, best first", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook({ imageUrl: "https://covers/dune.jpg" }));
    s.run({ id: 1 });
    s.observations(
      anObservation({ retailer: "chirp", currentPrice: 600 }),
      anObservation({ retailer: "audible", currentPrice: 500 }),
      anObservation({ retailer: "kindle", format: "ebook", currentPrice: 400 }),
    );
    const page = db.views.deals(query({ sort: "title", dir: "asc" }));
    expect(page.items.map((c) => ({
      card: `${c.title}/${c.format}`, imageUrl: c.imageUrl, best: c.best.observation.retailer,
      others: c.others.map((o) => o.observation.retailer),
    }))).toEqual([
      { card: "Dune/audiobook", imageUrl: "https://covers/dune.jpg", best: "audible", others: ["chirp"] },
      { card: "Dune/ebook", imageUrl: "https://covers/dune.jpg", best: "kindle", others: [] },
    ]);
    expect(page.total).toBe(2);
  });

  it("filters by search, format, retailer, deal type and max price without changing facets", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook(), aTbrBook({ ...EMMA }), aTbrBook({ ...ULYSSES }), aTbrBook({ ...MOBY }));
    s.run({ id: 1 });
    s.observations(
      anObservation({ currentPrice: 500 }),                                                    // Dune audible 75%
      anObservation({ retailer: "kindle", format: "ebook", currentPrice: 300,
        customDeal: { type: "Kindle Unlimited", details: null, overridePriceEnforcement: false } }), // Dune kindle 85%
      anObservation({ ...EMMA, retailer: "chirp", currentPrice: 600,
        customDeal: { type: "Chirp Deal", details: "Daily deal", overridePriceEnforcement: false } }), // Emma chirp 70%
      anObservation({ ...ULYSSES, listPrice: 1000, currentPrice: 900,
        customDeal: { type: "Audible Plus", details: null, overridePriceEnforcement: true } }),  // Ulysses audible, override
      anObservation({ ...MOBY, retailer: "kindle", format: "ebook", currency: "JPY", listPrice: 2000, currentPrice: 500 }),
      anObservation({ ...MOBY, retailer: "audible", currentPrice: 1500 }),                      // 25%: not qualifying
    );
    const facets = {
      customDealTypes: ["Audible Plus", "Chirp Deal", "Kindle Unlimited"],
      retailers: ["audible", "kindle", "chirp"],
      formats: ["audiobook", "ebook"],
    };
    const run = (p: Partial<DealsQuery>) => {
      const page = db.views.deals(query({ sort: "title", dir: "asc", ...p }));
      expect(page.facets).toEqual(facets);
      return page;
    };
    expect(cards(run({}))).toEqual(["Dune/audiobook", "Dune/ebook", "Emma/audiobook", "Moby Dick/ebook", "Ulysses/audiobook"]);
    expect(cards(run({ search: "  AUSTEN " }))).toEqual(["Emma/audiobook"]);
    expect(cards(run({ search: "dune frank" }))).toEqual(["Dune/audiobook", "Dune/ebook"]);
    expect(cards(run({ formats: ["ebook"] }))).toEqual(["Dune/ebook", "Moby Dick/ebook"]);
    expect(cards(run({ retailers: ["chirp", "audible"] }))).toEqual(["Dune/audiobook", "Emma/audiobook", "Ulysses/audiobook"]);
    expect(cards(run({ dealType: { exclude: true } }))).toEqual(["Dune/audiobook", "Moby Dick/ebook"]);
    expect(cards(run({ dealType: { only: "Kindle Unlimited" } }))).toEqual(["Dune/ebook"]);
    // 300 ≤ 400 passes; the override (900) and the unconvertible JPY price pass; 500 and 600 do not.
    expect(cards(run({ maxPrice: 400 }))).toEqual(["Dune/ebook", "Moby Dick/ebook", "Ulysses/audiobook"]);
    expect(cards(run({ maxPrice: 500 }))).toEqual(["Dune/audiobook", "Dune/ebook", "Moby Dick/ebook", "Ulysses/audiobook"]);
    const combined = run({ search: "dune", formats: ["audiobook"], retailers: ["audible"], dealType: { exclude: true } });
    expect(cards(combined)).toEqual(["Dune/audiobook"]);
    expect(combined.total).toBe(1);
  });

  it("a retailer filter narrows a card to that retailer's offers", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook());
    s.run({ id: 1 });
    s.observations(anObservation({ currentPrice: 500 }), anObservation({ retailer: "chirp", currentPrice: 600 }));
    const [card] = db.views.deals(query({ retailers: ["chirp"] })).items;
    expect(card.best.observation.retailer).toBe("chirp");
    expect(card.others).toEqual([]);
  });

  it("sorts by each key in both directions, unconvertible prices last", async () => {
    const { db, s } = await setup();
    const ALPHA = { title: "alpha", authors: "Ann Able" };   // lower case: title sort is case-insensitive
    const BRAVO = { title: "Bravo", authors: "Bob Baker" };
    const CHARLIE = { title: "Charlie", authors: "Cat Cole" };
    const DELTA = { title: "Delta", authors: "Dan Dee" };
    s.tbr(aTbrBook({ ...ALPHA }), aTbrBook({ ...BRAVO }), aTbrBook({ ...CHARLIE }), aTbrBook({ ...DELTA }));
    s.run({ id: 1 });
    s.observations(
      anObservation({ ...ALPHA, listPrice: 1000, currentPrice: 500, observedAt: T0 + 3 * D }),             // 50%
      anObservation({ ...BRAVO, retailer: "kindle", format: "ebook", listPrice: 1000, currentPrice: 300,
        observedAt: T0 + D }),                                                                              // 70%
      anObservation({ ...CHARLIE, retailer: "chirp", listPrice: 1000, currentPrice: 700, observedAt: T0 + 2 * D }), // 30%
      anObservation({ ...DELTA, retailer: "kindle", format: "ebook", currency: "JPY", listPrice: 1000, currentPrice: 100,
        observedAt: T0 }),                                                                                  // 90%, unconvertible
    );
    const order = (sort: DealSort, dir: SortDir) => db.views.deals(query({ sort, dir })).items.map((c) => c.title);
    expect(order("discount", "desc")).toEqual(["Delta", "Bravo", "alpha", "Charlie"]);
    expect(order("discount", "asc")).toEqual(["Charlie", "alpha", "Bravo", "Delta"]);
    expect(order("price", "asc")).toEqual(["Bravo", "alpha", "Charlie", "Delta"]);
    expect(order("price", "desc")).toEqual(["Charlie", "alpha", "Bravo", "Delta"]);
    expect(order("title", "asc")).toEqual(["alpha", "Bravo", "Charlie", "Delta"]);
    expect(order("title", "desc")).toEqual(["Delta", "Charlie", "Bravo", "alpha"]);
    expect(order("found", "asc")).toEqual(["Delta", "Bravo", "Charlie", "alpha"]);
    expect(order("found", "desc")).toEqual(["alpha", "Charlie", "Bravo", "Delta"]);
    // Kindle ties (Bravo, Delta) break by title ascending in both directions.
    expect(order("retailer", "asc")).toEqual(["alpha", "Bravo", "Delta", "Charlie"]);
    expect(order("retailer", "desc")).toEqual(["Charlie", "Bravo", "Delta", "alpha"]);
  });

  it("breaks title ties by authors, then format", async () => {
    const { db, s } = await setup();
    const DUNE_B = { title: "Dune", authors: "Brian Herbert" };
    s.tbr(aTbrBook(), aTbrBook({ ...DUNE_B }));
    s.run({ id: 1 });
    s.observations(
      anObservation({ retailer: "kindle", format: "ebook" }),
      anObservation(),
      anObservation({ ...DUNE_B }),
    );
    const order = db.views.deals(query({ sort: "discount", dir: "desc" })).items.map((c) => `${c.authors}/${c.format}`);
    expect(order).toEqual(["Brian Herbert/audiobook", "Frank Herbert/audiobook", "Frank Herbert/ebook"]);
  });

  it("pages with total and offset and clamps limit to 500", async () => {
    const { db } = await seedMany(620);
    const page = db.views.deals(query({ window: { offset: 0, limit: 10_000 } }));
    expect(page.items).toHaveLength(500);
    expect(page.total).toBe(620);
    const tail = db.views.deals(query({ window: { offset: 600, limit: 50 } }));
    expect(tail).toMatchObject({ total: 620, offset: 600 });
    expect(tail.items).toHaveLength(20);
    expect(tail.items.map(cardKey)).toEqual(
      [...page.items, ...db.views.deals(query({ window: { offset: 500, limit: 500 } })).items].slice(600).map(cardKey),
    );
    const past = db.views.deals(query({ window: { offset: 620, limit: 50 } }));
    expect(past).toMatchObject({ items: [], total: 620, offset: 620, empty: null });
    expect(db.views.deals(query({ search: "book 0001 " })).total).toBe(1);
    expect(db.views.deals(query({ search: "book 0001 ", window: { offset: 0, limit: 0 } })).items).toHaveLength(1);
  });

  it("pages never repeat or skip a card at any offset and limit, for every sort", async () => {
    const { db } = await seedMany(1_250);
    for (const sort of ["discount", "price", "title", "found", "retailer"] as const) {
      for (const dir of ["asc", "desc"] as const) {
        const reference = collect(db, sort, dir, 500);
        expect(reference).toHaveLength(1_250);
        expect(new Set(reference).size).toBe(1_250);
        expect(collect(db, sort, dir, 173)).toEqual(reference);
      }
    }
  }, 30_000);

  it("stays fast with 1,250 books and a year of history", async () => {
    const { db } = await seedHistory();
    expect(db.sql.value<number>("SELECT COUNT(*) FROM price_observation")).toBeGreaterThan(300_000);
    const timed = (q: DealsQuery) => bestOf(3, () => db.views.deals(q));
    const all = timed(query({ mode: "all", sort: "title", dir: "asc", window: { offset: 600, limit: 100 } }));
    const latest = timed(query({ mode: "latest", sort: "discount", dir: "desc", window: { offset: 0, limit: 100 } }));
    expect(all.value.total).toBe(2_500);                        // an audiobook and an ebook card per book
    expect(latest.value.total).toBe(2_500);
    expect(all.value.items).toHaveLength(100);
    expect(all.ms).toBeLessThan(VIEW_BUDGET_MS);
    expect(latest.ms).toBeLessThan(VIEW_BUDGET_MS);
  }, 30_000);

  it("a book owned as an audiobook shows only its ebook deals", async () => {
    const { db, s } = await setup();
    s.run({ id: 1 });
    // Before the purchase: Dune is wanted in any format and both formats have deals.
    s.tbr(aTbrBook({ format: "any" }));
    s.observations(
      anObservation({ runId: 1, currentPrice: 500 }),
      anObservation({ runId: 1, retailer: "chirp", currentPrice: 600 }),
      anObservation({ runId: 1, retailer: "kindle", format: "ebook", currentPrice: 300 }),
    );
    expect(cards(db.views.deals(query({ sort: "title", dir: "asc" })))).toEqual(["Dune/audiobook", "Dune/ebook"]);

    // The audiobook is bought: the TBR rebuild keeps only the ebook. The old audiobook rows stay stored.
    const owned = [anOwnedBook({ retailer: "audible", format: "audiobook" })];
    const drafts = buildTbr({ items: [aWishlistItem({ format: "any" })], owned, tracked: db.settings.get().trackedRetailers });
    expect(drafts.map((d) => d.format)).toEqual(["ebook"]);
    db.sql.run("DELETE FROM tbr_book");
    s.tbr(...drafts.map((d) => aTbrBook(d)));
    s.owned(...owned);

    for (const mode of ["all", "latest"] as const) {
      const page = db.views.deals(query({ mode }));
      expect(cards(page)).toEqual(["Dune/ebook"]);
      expect(page.facets.formats).toEqual(["ebook"]);
    }
    expect(db.views.offersForRun(1).map((c) => c.format)).toEqual(["ebook"]);
  });

  it("reports no_tbr, filtered_out and none_qualifying", async () => {
    const empty = await setup();
    empty.s.run({ id: 1 });
    expect(empty.db.views.deals(query()).empty).toBe("no_tbr");

    const internalOnly = await setup();
    internalOnly.s.tbr(aTbrBook({ format: "ebook", isInternal: true }));
    internalOnly.s.run({ id: 1 });
    expect(internalOnly.db.views.deals(query()).empty).toBe("no_tbr");

    const { db, s } = await setup();
    s.tbr(aTbrBook(), aTbrBook({ ...EMMA }));
    s.run({ id: 1 });
    s.observations(anObservation({ currentPrice: 500 }), anObservation({ ...EMMA, currentPrice: 1900 }));
    expect(db.views.deals(query()).empty).toBeNull();
    expect(db.views.deals(query({ search: "emma" }))).toMatchObject({ items: [], total: 0, empty: "filtered_out" });
    expect(db.views.deals(query({ mode: "latest", retailers: ["kindle"] })).empty).toBe("filtered_out");
    db.settings.save({ ...db.settings.get(), criteria: { maxPrice: { amount: 800, currency: "USD" }, minDiscountPct: 90 } });
    expect(db.views.deals(query())).toMatchObject({ items: [], total: 0, empty: "none_qualifying" });
    expect(db.views.deals(query()).facets).toEqual({ customDealTypes: [], retailers: [], formats: [] });
  });

  it("shows Chirp deals with no Chirp connection", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook());
    s.run({ id: 1 });
    s.observations(anObservation({ retailer: "chirp", currentPrice: 400 }));
    expect(db.sql.value<number>("SELECT COUNT(*) FROM connection")).toBe(0);
    const page = db.views.deals(query({ mode: "latest" }));
    expect(page.items.map((c) => c.best.observation.retailer)).toEqual(["chirp"]);
  });

  it("converts to the region currency and reports ratesDate", async () => {
    const { db, s } = await setup({
      region: "uk", criteria: { maxPrice: { amount: 700, currency: "GBP" }, minDiscountPct: 30 },
    });
    s.tbr(aTbrBook());
    s.run({ id: 1 });
    s.fx({ date: "2026-11-30", perEur: { GBP: 0.8, USD: 1.0 } });
    s.observations(anObservation({ currency: "USD", listPrice: 2000, currentPrice: 500 }));
    const page = db.views.deals(query({ mode: "latest" }));
    expect(page.ratesDate).toBe("2026-11-30");
    expect(page.items[0].best.price).toMatchObject({
      charged: { amount: 500, currency: "USD" }, display: { amount: 400, currency: "GBP" }, converted: true,
      ratesDate: "2026-11-30",
    });
  });

  it("reports a null ratesDate with no stored rates", async () => {
    const { db } = await setup();
    expect(db.views.deals(query()).ratesDate).toBeNull();
  });
});

describe("offersForRun", () => {
  it("offersForRun lists a running run's qualifying deals", async () => {
    const { db, s } = await setup();
    s.tbr(aTbrBook(), aTbrBook({ ...EMMA }), aTbrBook({ ...ULYSSES }));
    s.run({ id: 1 });
    s.run({ id: 2, status: "running", startedAt: T0 + D });
    s.observations(
      anObservation({ runId: 1, ...ULYSSES, currentPrice: 100 }),                                   // another run
      anObservation({ runId: 2, currentPrice: 500, observedAt: T0 + D }),                           // 75%
      anObservation({ runId: 2, ...EMMA, retailer: "kindle", format: "ebook", currentPrice: 200, observedAt: T0 + D }), // 90%
      anObservation({ runId: 2, ...EMMA, currentPrice: 1900, observedAt: T0 + D }),                 // 5%
      anObservation({ runId: 2, ...ULYSSES, currentPrice: 100, observedAt: T0 + D, isHeartbeat: true }),
    );
    const found = db.views.offersForRun(2);
    expect(found.map((c) => `${c.title}/${c.format}`)).toEqual(["Emma/ebook", "Dune/audiobook"]);
    expect(found.map((c) => c.best.discountPct)).toEqual([90, 75]);
    expect(db.views.offersForRun(99)).toEqual([]);
  });
});

const cardKey = (c: C.DealCard) => JSON.stringify([c.title, c.authors, c.format]);

function collect(db: Awaited<ReturnType<typeof setup>>["db"], sort: DealSort, dir: SortDir, limit: number): string[] {
  const out: string[] = [];
  let page: DealsPage;
  let offset = 0;
  do {
    page = db.views.deals(query({ sort, dir, window: { offset, limit } }));
    out.push(...page.items.map(cardKey));
    offset += limit;
  } while (offset < page.total);
  return out;
}

/**
 * `n` books with one card each and heavy ties on every sort key: three discounts, three prices, three found times,
 * three retailers, and every 50th title repeated in upper case. Every 4th book also has an older superseded price and
 * every 7th a second, dearer audiobook retailer in the same card.
 */
async function seedMany(n: number) {
  const { db, s } = await setup();
  db.tx(() => {
    s.run({ id: 1 });
    const books: C.BookKey[] = [];
    for (let i = 0; books.length < n; i++) {
      const title = `Book ${String(i).padStart(4, "0")}`;
      books.push({ title, authors: `Author ${i % 9}` });
      if (i % 50 === 0 && books.length < n) books.push({ title: title.toUpperCase(), authors: `Author ${i % 9}` });
    }
    s.tbr(...books.map((b) => aTbrBook(b)));
    const retailers = ["audible", "kindle", "chirp"] as const;
    const prices = [200, 500, 700];
    const rows: C.NewObservation[] = [];
    books.forEach((b, i) => {
      const retailer = retailers[i % 3];
      const format: C.ConcreteFormat = retailer === "kindle" ? "ebook" : "audiobook";
      const currentPrice = prices[Math.floor(i / 3) % 3];
      const observedAt = T0 - (i % 3) * D;
      if (i % 4 === 0) rows.push(anObservation({ ...b, retailer, format, currentPrice: 1900, observedAt: observedAt - 5 * D }));
      rows.push(anObservation({ ...b, retailer, format, currentPrice, observedAt }));
      if (i % 7 === 0 && format === "audiobook") {
        rows.push(anObservation({ ...b, retailer: retailer === "audible" ? "chirp" : "audible", format, currentPrice: 750, observedAt }));
      }
    });
    s.observations(...rows);
  });
  return { db, s };
}

/**
 * A year of realistic history: 1,250 TBR books ("any"), each priced weekly at Audible and Kindle and every other book at
 * Chirp, with a heartbeat row between real rows (spec §6.6's 7-day rule writes at least one row per key per week). One
 * run per week; about 320k rows. Bulk-inserted with one INSERT … SELECT for speed.
 */
async function seedHistory() {
  const { db, s } = await setup();
  const W = 7 * D;
  db.tx(() => {
    for (let w = 1; w <= 52; w++) s.run({ id: w, startedAt: T0 - (52 - w) * W });
    for (let i = 0; i < 1_250; i++) s.tbr(aTbrBook({ title: `Book ${String(i).padStart(4, "0")}`, authors: `Author ${i % 9}` }));
    db.sql.run(
      `WITH RECURSIVE weeks(w) AS (SELECT 1 UNION ALL SELECT w + 1 FROM weeks WHERE w < 52),
       keys(title, authors, retailer, format, i) AS (
         SELECT t.title, t.authors, r.retailer, r.format, CAST(substr(t.title, 6) AS INTEGER)
           FROM tbr_book t,
                (SELECT 'audible' AS retailer, 'audiobook' AS format UNION ALL SELECT 'kindle', 'ebook'
                 UNION ALL SELECT 'chirp', 'audiobook') r)
       INSERT INTO price_observation(run_id, retailer, title, authors, format, currency, list_price, current_price,
                                     observed_at, is_internal, is_heartbeat)
       SELECT w, retailer, title, authors, format, 'USD', 2000, 300 + ((i * 7 + w) % 5) * 100,
              $t0 - (52 - w) * $week + hb * ($week / 2), 0, hb
         FROM keys, weeks, (SELECT 0 AS hb UNION ALL SELECT 1)
        WHERE NOT (retailer = 'chirp' AND i % 2 = 1) AND NOT (hb = 1 AND w = 52)`,
      { $t0: T0, $week: W },
    );
  });
  return { db, s };
}
