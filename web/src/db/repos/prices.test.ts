// @vitest-environment node
import { describe, expect, it } from "vitest";
import { observationKey, planObservationWrites, type NewObservation, type PriceObservation } from "../../core";
import { anObservation } from "../testing/builders";
import { VIEW_BUDGET_MS, bestOf } from "../testing/perf";
import { seed } from "../testing/seed";
import { T0, openTestDatabase, type TestDatabase } from "../testing/testDb";

const DUNE_AUDIBLE = { retailer: "audible", title: "Dune", authors: "Frank Herbert", format: "audiobook" } as const;
const DUNE_KINDLE = { retailer: "kindle", title: "Dune", authors: "Frank Herbert", format: "ebook" } as const;

async function setup() {
  const db = await openTestDatabase();
  return { db, s: seed(db) };
}

/** The window-function form `active()` replaced, as the reference for what it must return. */
function referenceActive(db: TestDatabase, includeInternal: boolean): number[] {
  return db.sql
    .all<{ id: number }>(
      `SELECT id FROM
         (SELECT id, ROW_NUMBER() OVER (PARTITION BY title, authors, retailer, format
                                        ORDER BY observed_at DESC, id DESC) AS rn
            FROM price_observation WHERE $includeInternal OR is_internal = 0)
        WHERE rn = 1 ORDER BY id`,
      { $includeInternal: includeInternal },
    )
    .map((r) => r.id);
}

const activeIds = (db: TestDatabase, includeInternal: boolean) =>
  [...db.prices.active({ includeInternal }).values()].map((o) => o.id).sort((a, b) => a - b);

/**
 * A year of weekly history for 1,250 books at Audible, Kindle and (every other book) Chirp, a heartbeat between real
 * rows, and an internal Kindle row for every tenth book: about 320k rows.
 */
function seedYear(db: TestDatabase): void {
  const D = 24 * 3_600_000;
  db.sql.run(
    `WITH RECURSIVE weeks(w) AS (SELECT 1 UNION ALL SELECT w + 1 FROM weeks WHERE w < 52),
       books(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM books WHERE i < 1249),
       keys(title, authors, retailer, format, i) AS (
         SELECT 'Book ' || i, 'Author ' || (i % 9), r.retailer, r.format, i
           FROM books, (SELECT 'audible' AS retailer, 'audiobook' AS format UNION ALL SELECT 'kindle', 'ebook'
                        UNION ALL SELECT 'chirp', 'audiobook') r)
     INSERT INTO price_observation(run_id, retailer, title, authors, format, currency, list_price, current_price,
                                   observed_at, is_internal, is_heartbeat)
     SELECT w, retailer, title, authors, format, 'USD', 2000, 300 + ((i * 7 + w) % 5) * 100,
            $t0 - (52 - w) * $week + hb * ($week / 2) + internal, internal, hb
       FROM keys, weeks, (SELECT 0 AS hb UNION ALL SELECT 1), (SELECT 0 AS internal UNION ALL SELECT 1)
      WHERE NOT (retailer = 'chirp' AND i % 2 = 1) AND NOT (hb = 1 AND w = 52)
        AND (internal = 0 OR (retailer = 'kindle' AND i % 10 = 0 AND hb = 0))`,
    { $t0: T0, $week: 7 * D },
  );
}

const all = (db: Awaited<ReturnType<typeof setup>>["db"]) =>
  db.sql.all<{ id: number }>("SELECT id FROM price_observation ORDER BY id").map((r) => r.id);

describe("PriceRepo", () => {
  it("insert stores rows and round-trips customDeal", async () => {
    const { db } = await setup();
    const rows: NewObservation[] = [
      anObservation({ productUrl: "https://audible/dune" }),
      anObservation({
        ...DUNE_KINDLE, currency: "JPY", listPrice: 1500, currentPrice: 1200, isInternal: true,
        customDeal: { type: "Whispersync", details: "ebook plus narration", overridePriceEnforcement: false },
      }),
      anObservation({
        title: "Emma", authors: "Jane Austen", isHeartbeat: true, listPrice: 0,
        customDeal: { type: "Plus", details: null, overridePriceEnforcement: true },
      }),
    ];
    expect(db.prices.insert(rows)).toBe(3);
    const ids = all(db);
    expect(ids).toHaveLength(3);
    const stored = db.prices.active({ includeInternal: true });
    // Each price keeps the currency it was charged in.
    expect([...stored.values()].sort((a, b) => a.id - b.id)).toEqual<PriceObservation[]>(
      rows.map((r, i) => ({ ...r, id: ids[i]! })),
    );
    expect(db.prices.insert([])).toBe(0);
  });

  it("active returns the newest row per key, keyed by observationKey", async () => {
    const { db, s } = await setup();
    const [, newest, kindle] = s.observations(
      anObservation({ observedAt: T0 - 2000, currentPrice: 900 }),
      anObservation({ observedAt: T0, currentPrice: 700 }),
      anObservation({ ...DUNE_KINDLE, observedAt: T0 - 5000 }),
      anObservation({ observedAt: T0 - 1000, currentPrice: 800 }),
    );
    const active = db.prices.active({ includeInternal: false });
    expect([...active.keys()].sort()).toEqual([observationKey(DUNE_AUDIBLE), observationKey(DUNE_KINDLE)].sort());
    expect(active.get(observationKey(DUNE_AUDIBLE))).toMatchObject({ id: newest, currentPrice: 700 });
    expect(active.get(observationKey(DUNE_KINDLE))?.id).toBe(kindle);
  });

  it("active breaks same-time ties by id", async () => {
    const { db, s } = await setup();
    const [, second] = s.observations(anObservation({ currentPrice: 600 }), anObservation({ currentPrice: 500 }));
    expect(db.prices.active({ includeInternal: false }).get(observationKey(DUNE_AUDIBLE))?.id).toBe(second);
  });

  it("active carries listPrice, so a list-only change is visible to the observation writer", async () => {
    const { db, s } = await setup();
    s.observations(anObservation({ ...DUNE_AUDIBLE, listPrice: 2000, currentPrice: 500, observedAt: T0 }));
    const active = db.prices.active({ includeInternal: false });
    expect(active.get(observationKey(DUNE_AUDIBLE))?.listPrice).toBe(2000);
    const cand = {
      ...DUNE_AUDIBLE, currency: "USD", listPrice: 2500, currentPrice: 500, altPrice: null, audiblePlus: false,
      productUrl: null, imageUrl: null, isInternal: false, customDeal: null,
    } as const;
    const rows = planObservationWrites(active, [cand], { runId: 1, now: T0 + 1000 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ listPrice: 2500, currentPrice: 500, isHeartbeat: true });
    // Unchanged list and price writes nothing.
    expect(planObservationWrites(active, [{ ...cand, listPrice: 2000 }], { runId: 1, now: T0 + 1000 })).toEqual([]);
  });

  it("internal rows are excluded before ranking unless includeInternal", async () => {
    const { db, s } = await setup();
    const [real, internal, internalOnly] = s.observations(
      anObservation({ ...DUNE_KINDLE, observedAt: T0 - 1000 }),
      anObservation({ ...DUNE_KINDLE, observedAt: T0, isInternal: true }),
      anObservation({ title: "Emma", authors: "Jane Austen", retailer: "kindle", format: "ebook", isInternal: true }),
    );
    const without = db.prices.active({ includeInternal: false });
    // The older real row is still the active one; the newer internal row never competes.
    expect([...without.values()].map((o) => o.id)).toEqual([real]);
    const withInternal = db.prices.active({ includeInternal: true });
    expect([...withInternal.values()].map((o) => o.id).sort()).toEqual([internal, internalOnly].sort());
  });

  it("active returns exactly what the window-function form returns, ties and internal rows included", async () => {
    const { db, s } = await setup();
    // Small key space, few distinct times: many same-time ties, keys with only internal rows, keys with mixed rows.
    let seedValue = 7;
    const rand = (n: number) => {
      seedValue = (seedValue * 48_271) % 2_147_483_647; // MINSTD: exact in doubles
      return Math.floor((seedValue / 2_147_483_647) * n);
    };
    const titles = ["Dune", "Emma", "Ulysses", "Persuasion"];
    const retailers = [DUNE_AUDIBLE, DUNE_KINDLE, { retailer: "chirp", format: "audiobook" }] as const;
    s.observations(
      ...Array.from({ length: 400 }, () => {
        const r = retailers[rand(retailers.length)];
        return anObservation({
          title: titles[rand(titles.length)], authors: `Author ${rand(2)}`, retailer: r.retailer, format: r.format,
          observedAt: T0 + rand(4) * 1000, isInternal: rand(3) === 0, currentPrice: 100 * rand(10),
        });
      }),
    );
    for (const includeInternal of [false, true]) {
      const reference = referenceActive(db, includeInternal);
      expect(reference.length).toBeGreaterThan(10);
      expect(activeIds(db, includeInternal)).toEqual(reference);
    }
  });

  it("active stays fast and correct on a year of history", async () => {
    const { db } = await setup();
    seedYear(db);
    expect(db.sql.value<number>("SELECT count(*) FROM price_observation")).toBeGreaterThan(300_000);
    for (const includeInternal of [false, true]) {
      const { value, ms } = bestOf(3, () => db.prices.active({ includeInternal }));
      expect(value.size).toBe(3_125);
      expect([...value.values()].map((o) => o.id).sort((a, b) => a - b)).toEqual(referenceActive(db, includeInternal));
      expect(ms).toBeLessThan(VIEW_BUDGET_MS);
    }
  }, 30_000);

  it("refuses an unparseable price or an unknown currency without storing anything", async () => {
    const { db } = await setup();
    const bad: NewObservation[] = [
      anObservation({ currentPrice: Number.NaN }),
      anObservation({ listPrice: 7.99 }),
      anObservation({ currentPrice: -1 }),
      anObservation({ currency: "XYZ" as NewObservation["currency"] }),
      anObservation({ currency: undefined as unknown as NewObservation["currency"] }),
    ];
    for (const row of bad) {
      expect(() => db.prices.insert([anObservation({ title: "Emma", authors: "Jane Austen" }), row])).toThrow(
        "invalid price observation",
      );
    }
    // The whole batch is refused: never a 0 or a guessed currency in its place.
    expect(all(db)).toEqual([]);
  });

  it("price history survives muting the book", async () => {
    const { db, s } = await setup();
    db.prices.insert([anObservation({ observedAt: T0 - 1000 }), anObservation()]);
    // Muting is a book_pref row; it never touches price_observation.
    s.mute({ title: "Dune", authors: "Frank Herbert" });
    expect(all(db)).toHaveLength(2);
    expect(db.prices.active({ includeInternal: false }).size).toBe(1);
  });
});
