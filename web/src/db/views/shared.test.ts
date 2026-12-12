// @vitest-environment node
import { describe, expect, it } from "vitest";
import type * as C from "../../core";
import type { DbContext } from "../context";
import { aTbrBook, aWishlistItem, anObservation } from "../testing/builders";
import { seed } from "../testing/seed";
import { T0, openTestDatabase } from "../testing/testDb";
import { createTokenVault, memoryKeyStore } from "../vault";
import {
  compareOffers, currentOrigins, latestSucceededRunId, offerOf, originsByMatchKey, selectVisible, toDealCards, viewContext,
} from "./shared";

const D = 24 * 3_600_000;
const DUNE = { title: "Dune", authors: "Frank Herbert" };
const EMMA = { title: "Emma", authors: "Jane Austen" };

async function setup(settings: Partial<C.Settings> = {}) {
  const db = await openTestDatabase({ settings: { trackedRetailers: ["audible", "kindle", "chirp"], ...settings } });
  const ctx: DbContext = { sql: db.sql, vault: createTokenVault(memoryKeyStore()), now: () => T0, epoch: 0, db };
  return { db, s: seed(db), ctx, vc: viewContext(ctx) };
}

const active = { kind: "active" } as const;
const summary = (rows: ReturnType<typeof selectVisible>) =>
  rows.map((r) => ({ id: r.observation.id, retailer: r.observation.retailer, format: r.observation.format }));

describe("selectVisible", () => {
  it("active picks the newest row per key, id breaking observedAt ties", async () => {
    const { s, ctx, vc } = await setup();
    s.tbr(aTbrBook());
    const [, , newest, kindle] = s.observations(
      anObservation({ observedAt: T0, currentPrice: 500 }),
      anObservation({ observedAt: T0 + 1, currentPrice: 400 }),
      anObservation({ observedAt: T0 + 1, currentPrice: 300 }),
      anObservation({ retailer: "kindle", format: "ebook", observedAt: T0 }),
    );
    expect(summary(selectVisible(ctx, vc, active))).toEqual([
      { id: newest, retailer: "audible", format: "audiobook" },
      { id: kindle, retailer: "kindle", format: "ebook" },
    ]);
  });

  it("internal rows never compete for active", async () => {
    const { s, ctx, vc } = await setup();
    s.tbr(aTbrBook());
    const [real] = s.observations(
      anObservation({ observedAt: T0 }),
      anObservation({ observedAt: T0 + D, isInternal: true }),
    );
    expect(summary(selectVisible(ctx, vc, active))).toEqual([{ id: real, retailer: "audible", format: "audiobook" }]);
  });

  it("hides observations whose book is not on the TBR", async () => {
    const { s, ctx, vc } = await setup();
    s.tbr(aTbrBook());
    s.observations(anObservation({ ...EMMA }));
    expect(selectVisible(ctx, vc, active)).toEqual([]);
  });

  it("an ebook-only TBR row hides audiobook observations; an 'any' row shows both", async () => {
    const { s, ctx, vc } = await setup();
    s.tbr(aTbrBook({ format: "ebook" }), aTbrBook({ ...EMMA, format: "any" }));
    const [, duneKindle, emmaAudible, emmaKindle] = s.observations(
      anObservation(),
      anObservation({ retailer: "kindle", format: "ebook" }),
      anObservation({ ...EMMA }),
      anObservation({ ...EMMA, retailer: "kindle", format: "ebook" }),
    );
    expect(selectVisible(ctx, vc, active).map((r) => r.observation.id)).toEqual([duneKindle, emmaAudible, emmaKindle]);
  });

  it("an internal-only TBR row does not make a real observation visible", async () => {
    const { s, ctx, vc } = await setup();
    s.tbr(aTbrBook({ format: "ebook", isInternal: true }));
    s.observations(anObservation({ retailer: "kindle", format: "ebook", isInternal: false }));
    expect(selectVisible(ctx, vc, active)).toEqual([]);
    expect(selectVisible(ctx, vc, active, { ignoreMute: true })).toEqual([]);
  });

  it("hides untracked retailers", async () => {
    const { s, ctx, vc } = await setup();
    s.tbr(aTbrBook());
    const [audible] = s.observations(anObservation(), anObservation({ retailer: "kobo_ebook", format: "ebook" }));
    expect(selectVisible(ctx, vc, active).map((r) => r.observation.id)).toEqual([audible]);
  });

  it("hides muted books unless ignoreMute", async () => {
    const { s, ctx, vc } = await setup();
    s.tbr(aTbrBook(), aTbrBook({ ...EMMA }));
    const [, emma] = s.observations(anObservation(), anObservation({ ...EMMA }));
    s.mute(DUNE);
    s.mute(EMMA, false);
    expect(selectVisible(ctx, vc, active).map((r) => r.observation.id)).toEqual([emma]);
    expect(selectVisible(ctx, vc, active, { ignoreMute: true })).toHaveLength(2);
  });

  it("filters by book and format", async () => {
    const { s, ctx, vc } = await setup();
    s.tbr(aTbrBook(), aTbrBook({ ...EMMA }));
    const [, duneKindle] = s.observations(
      anObservation(),
      anObservation({ retailer: "kindle", format: "ebook" }),
      anObservation({ ...EMMA, retailer: "kindle", format: "ebook" }),
    );
    expect(selectVisible(ctx, vc, active, { book: DUNE, format: "ebook" }).map((r) => r.observation.id)).toEqual([duneKindle]);
  });

  it("run select returns only that run's non-heartbeat rows", async () => {
    const { s, ctx, vc } = await setup();
    s.tbr(aTbrBook(), aTbrBook({ ...EMMA }));
    const [, run2Real] = s.observations(
      anObservation({ runId: 1 }),
      anObservation({ runId: 2, retailer: "chirp", observedAt: T0 + D }),
      anObservation({ runId: 2, observedAt: T0 + D, isHeartbeat: true }),
      anObservation({ runId: 2, ...EMMA, retailer: "kindle", format: "ebook", isInternal: true }),
    );
    expect(selectVisible(ctx, vc, { kind: "run", runId: 2 }).map((r) => r.observation.id)).toEqual([run2Real]);
  });

  it("foundAt ignores later heartbeats", async () => {
    const { s, ctx, vc } = await setup();
    s.tbr(aTbrBook());
    const [, heartbeat] = s.observations(
      anObservation({ observedAt: T0 }),
      anObservation({ observedAt: T0 + D, isHeartbeat: true }),
    );
    const [row] = selectVisible(ctx, vc, active);
    expect(row.observation.id).toBe(heartbeat);
    expect(row.foundAt).toBe(T0);
  });

  it("imageUrl comes from the TBR cover", async () => {
    const { s, ctx, vc } = await setup();
    s.tbr(aTbrBook({ format: "audiobook", imageUrl: "https://covers/dune.jpg" }), aTbrBook({ ...EMMA }));
    s.observations(anObservation(), anObservation({ ...EMMA }));
    const rows = selectVisible(ctx, vc, active);
    expect(rows.map((r) => r.imageUrl)).toEqual(["https://covers/dune.jpg", null]);
    expect(rows[0].searchText).toBe(storedSearchText(ctx, DUNE));
  });
});

function storedSearchText(ctx: DbContext, b: C.BookKey): string {
  return ctx.sql.value<string>("SELECT search_text FROM tbr_book WHERE title = ? AND authors = ?", [b.title, b.authors])!;
}

describe("offers", () => {
  it("toDealCards groups by book and format, excluding non-qualifying offers", async () => {
    const { s, ctx, vc } = await setup();
    s.tbr(aTbrBook({ imageUrl: "https://covers/dune.jpg" }), aTbrBook({ ...EMMA }));
    s.observations(
      anObservation({ retailer: "chirp", currentPrice: 600 }),                      // 70%
      anObservation({ currentPrice: 500 }),                                         // 75%
      anObservation({ retailer: "kindle", format: "ebook", currentPrice: 1900 }),  // 5%: not qualifying
      anObservation({ ...EMMA, listPrice: 1000, currentPrice: 300 }),
    );
    const offers = selectVisible(ctx, vc, active).map((r) => ({ offer: offerOf(r, vc), imageUrl: r.imageUrl }));
    const cards = toDealCards(offers);
    expect(cards.map((c) => ({ title: c.title, format: c.format, imageUrl: c.imageUrl, best: c.best.observation.retailer,
      others: c.others.map((o) => o.observation.retailer) }))).toEqual([
      { title: "Dune", format: "audiobook", imageUrl: "https://covers/dune.jpg", best: "audible", others: ["chirp"] },
      { title: "Emma", format: "audiobook", imageUrl: null, best: "audible", others: [] },
    ]);
    expect(cards[0].best).toMatchObject({ discountPct: 75, qualifies: true, foundAt: T0 });
  });

  it("compareOffers puts unconvertible prices after convertible ones", async () => {
    const { s, ctx, vc } = await setup({ region: "uk", criteria: { maxPrice: { amount: 700, currency: "GBP" }, minDiscountPct: 30 } });
    s.tbr(aTbrBook());
    s.observations(
      anObservation({ retailer: "chirp", currency: "USD", currentPrice: 100 }),
      anObservation({ currency: "GBP", currentPrice: 900 }),
    );
    expect(vc.rates).toBeNull();
    const offers = selectVisible(ctx, vc, active).map((r) => offerOf(r, vc)).sort(compareOffers);
    expect(offers.map((o) => [o.observation.retailer, o.price.unconvertible])).toEqual([["audible", false], ["chirp", true]]);
  });

  it("compareOffers breaks equal prices by discount, then retailer order", async () => {
    const { s, ctx, vc } = await setup();
    s.tbr(aTbrBook());
    s.observations(
      anObservation({ retailer: "chirp", listPrice: 1000, currentPrice: 500 }),
      anObservation({ retailer: "audible", listPrice: 1000, currentPrice: 500 }),
      anObservation({ retailer: "kindle", format: "ebook", listPrice: 2000, currentPrice: 500 }),
    );
    const offers = selectVisible(ctx, vc, active).map((r) => offerOf(r, vc)).sort(compareOffers);
    expect(offers.map((o) => o.observation.retailer)).toEqual(["kindle", "audible", "chirp"]);
  });
});

describe("origins and runs", () => {
  it("currentOrigins lists exports then tracked retailer wishlists, never untracked ones", async () => {
    const { s, ctx, vc } = await setup();
    const later = s.exportList({ displayName: "Goodreads", importedAt: T0 + 1 }, [DUNE]);
    const earlier = s.exportList({ kind: "storygraph", displayName: "StoryGraph", importedAt: T0 }, [EMMA]);
    s.wishlist(
      aWishlistItem({ origin: "retailer:kindle", format: "ebook" }),
      aWishlistItem({ origin: "retailer:audible", format: "audiobook", ...EMMA }),
      aWishlistItem({ origin: "retailer:kobo_ebook", format: "ebook" }),
    );
    const eOrigin = (e: C.LibraryExport) => ({ origin: `export:${e.id}`, kind: "export", label: e.displayName });
    expect(currentOrigins(ctx, vc)).toEqual([
      eOrigin(earlier),
      eOrigin(later),
      { origin: "retailer:audible", kind: "retailer", label: "Audible wishlist" },
      { origin: "retailer:kindle", kind: "retailer", label: "Kindle wishlist" },
    ]);
    const byKey = originsByMatchKey(ctx, vc);
    expect(byKey.get("Dune\u001ffrankherbert")).toEqual([
      eOrigin(later),
      { origin: "retailer:kindle", kind: "retailer", label: "Kindle wishlist" },
    ]);
    expect(byKey.get("Emma\u001fjaneausten")?.map((o) => o.origin)).toEqual([`export:${earlier.id}`, "retailer:audible"]);
  });

  it("orphaned export origins are not current", async () => {
    const { s, ctx, vc } = await setup();
    s.wishlist(aWishlistItem({ origin: "export:99" }));
    expect(currentOrigins(ctx, vc)).toEqual([]);
    expect(originsByMatchKey(ctx, vc).size).toBe(0);
  });

  it("latestSucceededRunId ignores failed, cancelled and running runs", async () => {
    const { s, ctx } = await setup();
    expect(latestSucceededRunId(ctx)).toBeNull();
    const ok = s.run({ status: "succeeded" });
    s.run({ status: "failed", startedAt: T0 + 1 });
    s.run({ status: "cancelled", startedAt: T0 + 2 });
    s.run({ status: "running", startedAt: T0 + 3 });
    expect(latestSucceededRunId(ctx)).toBe(ok.id);
  });

  it("viewContext reads settings and the latest stored rates", async () => {
    const { s, ctx } = await setup();
    s.fx({ date: "2026-11-30", perEur: { USD: 1.05 } }, { date: "2026-06-01", perEur: { USD: 1.1 } });
    const vc = viewContext(ctx);
    expect(vc).toMatchObject({ region: "us", tracked: ["audible", "kindle", "chirp"], now: T0 });
    expect(vc.rates?.date).toBe("2026-11-30");
    expect(vc.fxHistory.map((f) => f.date)).toEqual(["2026-06-01", "2026-11-30"]);
  });
});

describe("active selection", () => {
  /** The original whole-history ranking, kept here as the oracle for the per-key seek. */
  function rankedActiveIds(ctx: DbContext, vc: ReturnType<typeof viewContext>, ignoreMute: boolean): number[] {
    return ctx.sql
      .all<{ id: number }>(
        `SELECT o.id FROM (
           SELECT *, ROW_NUMBER() OVER (PARTITION BY title, authors, retailer, format
                                        ORDER BY observed_at DESC, id DESC) AS rn
             FROM price_observation WHERE is_internal = 0) o
          WHERE o.rn = 1 AND o.retailer IN (SELECT value FROM json_each(?))
            AND EXISTS (SELECT 1 FROM tbr_book t WHERE t.title = o.title AND t.authors = o.authors
                        AND t.is_internal = 0 AND (t.format = 'any' OR t.format = o.format))
            AND (? OR NOT EXISTS (SELECT 1 FROM book_pref p WHERE p.title = o.title AND p.authors = o.authors
                                  AND p.muted = 1))
          ORDER BY o.id`,
        [JSON.stringify(vc.tracked), ignoreMute],
      )
      .map((r) => r.id);
  }

  it("picks the same rows as ranking every stored row", async () => {
    const { s, ctx, vc } = await setup();
    const books = Array.from({ length: 12 }, (_, i) => ({ title: `Book ${i}`, authors: `Author ${i % 3}` }));
    const formats: C.FormatCode[] = ["any", "audiobook", "ebook"];
    books.forEach((b, i) => {
      if (i % 6 !== 5) s.tbr(aTbrBook({ ...b, format: formats[i % 3], isInternal: i % 6 === 4 }));
    });
    s.tbr(aTbrBook({ ...books[4], format: "ebook" }));               // an internal and a real row for one book
    s.mute(books[1]);
    const retailers: C.RetailerCode[] = ["audible", "kindle", "chirp", "kobo_ebook"];
    let n = 0;
    for (const b of books) {
      for (const retailer of retailers) {
        for (const format of ["audiobook", "ebook"] as const) {
          for (let k = 0; k < 3; k++) {
            n++;
            s.observations(anObservation({
              ...b, retailer, format, currentPrice: 100 + n, observedAt: T0 + (n % 4) * D,
              isInternal: n % 5 === 0, isHeartbeat: n % 3 === 0,
            }));
          }
        }
      }
    }
    for (const ignoreMute of [false, true]) {
      const ids = selectVisible(ctx, vc, active, { ignoreMute }).map((r) => r.observation.id);
      expect(ids.length).toBeGreaterThan(10);
      expect(ids).toEqual(rankedActiveIds(ctx, vc, ignoreMute));
    }
  });
});
