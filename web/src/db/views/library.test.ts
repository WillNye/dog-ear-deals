// @vitest-environment node
import { describe, expect, it } from "vitest";
import type * as C from "../../core";
import type { LibraryQuery, Page } from "../api";
import { anOwnedBook } from "../testing/builders";
import { VIEW_BUDGET_MS, bestOf } from "../testing/perf";
import { seed } from "../testing/seed";
import { T0, openTestDatabase } from "../testing/testDb";

const DUNE = { title: "Dune", authors: "Frank Herbert" };
const EMMA = { title: "Emma", authors: "Jane Austen" };
const HOBBIT = { title: "The Hobbit", authors: "J R R Tolkien" };
const ANATHEM = { title: "Anathem", authors: "Neal Stephenson" };
const DRACULA = { title: "dracula", authors: "bram stoker" };

async function setup(settings: Partial<C.Settings> = {}) {
  const db = await openTestDatabase({ settings: { trackedRetailers: ["audible", "kindle", "chirp"], ...settings } });
  return { db, s: seed(db) };
}

const q = (p: Partial<LibraryQuery> = {}): LibraryQuery => ({
  sort: "title", dir: "asc", window: { offset: 0, limit: 50 }, ...p,
});
const names = (page: Page<C.OwnedBook>) => page.items.map((b) => `${b.retailer}:${b.title}`);

describe("library", () => {
  it("defaults to tracked retailers and filters by retailer, format and search", async () => {
    const { db, s } = await setup();
    const duneAudio = anOwnedBook({ ...DUNE, ebookAsin: null, audiobookIsbn: "9780000000001", imageUrl: "https://img.example/d.jpg" });
    s.owned(
      duneAudio,
      anOwnedBook({ ...DUNE, retailer: "kindle", format: "ebook", ebookAsin: "B000000001" }),
      anOwnedBook({ ...EMMA, retailer: "kindle", format: "ebook" }),
      anOwnedBook({ ...HOBBIT, retailer: "kobo_ebook", format: "ebook" }),
      anOwnedBook({ ...ANATHEM, retailer: "chirp" }),
    );

    const all = db.views.library(q());
    expect(names(all)).toEqual(["chirp:Anathem", "audible:Dune", "kindle:Dune", "kindle:Emma"]);
    expect(all.total).toBe(4);
    expect(all.items[1]).toEqual(duneAudio);
    expect(names(db.views.library(q({ retailers: [] })))).toEqual(names(all));
    expect(names(db.views.library(q({ retailers: ["kobo_ebook"] })))).toEqual(["kobo_ebook:The Hobbit"]);
    expect(names(db.views.library(q({ formats: ["ebook"] })))).toEqual(["kindle:Dune", "kindle:Emma"]);
    expect(names(db.views.library(q({ search: "DUNE" })))).toEqual(["audible:Dune", "kindle:Dune"]);
    expect(names(db.views.library(q({ search: "austen emma" })))).toEqual(["kindle:Emma"]);
    expect(names(db.views.library(q({ retailers: ["kindle"], search: "herbert" })))).toEqual(["kindle:Dune"]);
    const none = db.views.library(q({ search: "tolkien" }));
    expect(none).toEqual({ items: [], total: 0, offset: 0 });
  });

  it("sorts by each key and pages with a total", async () => {
    const { db, s } = await setup();
    // The Dune ties are chirp vs kindle: RETAILERS order puts kindle first, but SQLite's natural order (retailer code,
    // then insertion) puts chirp first, so only the explicit tiebreak gives the expected order.
    s.owned(
      anOwnedBook({ ...ANATHEM, retailer: "chirp", lastSeen: T0 + 4 }),
      anOwnedBook({ ...DUNE, retailer: "chirp", lastSeen: T0 + 1 }),
      anOwnedBook({ ...EMMA, retailer: "kindle", format: "ebook", lastSeen: T0 + 1 }),
      anOwnedBook({ ...DUNE, retailer: "kindle", format: "ebook", lastSeen: T0 + 1 }),
      anOwnedBook({ ...DRACULA, lastSeen: T0 }),
    );
    const sorted = (sort: LibraryQuery["sort"], dir: LibraryQuery["dir"]) => names(db.views.library(q({ sort, dir })));

    // Text compares without case: "dracula" sits between "Anathem" and "Dune".
    expect(sorted("title", "asc")).toEqual(["chirp:Anathem", "audible:dracula", "kindle:Dune", "chirp:Dune", "kindle:Emma"]);
    expect(sorted("title", "desc")).toEqual(["kindle:Emma", "kindle:Dune", "chirp:Dune", "audible:dracula", "chirp:Anathem"]);
    expect(sorted("author", "asc")).toEqual(["audible:dracula", "kindle:Dune", "chirp:Dune", "kindle:Emma", "chirp:Anathem"]);
    expect(sorted("author", "desc")).toEqual(["chirp:Anathem", "kindle:Emma", "kindle:Dune", "chirp:Dune", "audible:dracula"]);
    expect(sorted("retailer", "asc")).toEqual(["audible:dracula", "kindle:Dune", "kindle:Emma", "chirp:Anathem", "chirp:Dune"]);
    expect(sorted("retailer", "desc")).toEqual(["chirp:Dune", "chirp:Anathem", "kindle:Emma", "kindle:Dune", "audible:dracula"]);
    expect(sorted("lastSeen", "asc")).toEqual(["audible:dracula", "kindle:Dune", "chirp:Dune", "kindle:Emma", "chirp:Anathem"]);
    expect(sorted("lastSeen", "desc")).toEqual(["chirp:Anathem", "kindle:Dune", "chirp:Dune", "kindle:Emma", "audible:dracula"]);

    const page = db.views.library(q({ window: { offset: 1, limit: 2 } }));
    expect(page).toMatchObject({ total: 5, offset: 1 });
    expect(names(page)).toEqual(["audible:dracula", "kindle:Dune"]);
    expect(db.views.library(q({ window: { offset: -3, limit: 0 } }))).toMatchObject({ total: 5, offset: 0 });
    expect(db.views.library(q({ window: { offset: -3, limit: 0 } })).items).toHaveLength(1);
  });

  it("pages 1,300 owned books in a stable order with no repeats or gaps", async () => {
    const { db, s } = await setup();
    const retailers: C.RetailerCode[] = ["audible", "kindle", "chirp"];
    s.owned(...Array.from({ length: 1300 }, (_, i) => {
      const retailer = retailers[i % 3];
      return anOwnedBook({
        retailer, format: retailer === "kindle" ? "ebook" : "audiobook",
        title: `Book ${i % 650}`, authors: `Author ${i % 2}`, lastSeen: T0 + (i % 4),
      });
    }));

    for (const sort of ["title", "author", "retailer", "lastSeen"] as const) {
      for (const dir of ["asc", "desc"] as const) {
        const seen: string[] = [];
        for (let offset = 0; offset < 1300; offset += 100) {
          const { value: page, ms } = bestOf(3, () => db.views.library(q({ sort, dir, window: { offset, limit: 100 } })));
          expect(ms).toBeLessThan(VIEW_BUDGET_MS);
          expect(page.total).toBe(1300);
          seen.push(...page.items.map((b) => `${b.retailer}\u001f${b.title}\u001f${b.authors}\u001f${b.format}`));
        }
        expect(new Set(seen).size).toBe(1300);
      }
    }
  }, 30_000); // best of three on every page

  it("librarySummary reports every retailer with tracked flag, count and sync status", async () => {
    const { db, s } = await setup();
    s.owned(
      anOwnedBook({ ...DUNE }),
      anOwnedBook({ ...EMMA }),
      anOwnedBook({ ...DUNE, retailer: "kindle", format: "ebook" }),
      anOwnedBook({ ...HOBBIT, retailer: "kobo_ebook", format: "ebook" }),
    );
    s.sync("library_sync", { retailer: "audible", at: T0, ok: true, kind: "full", count: 2, details: null });
    s.sync("library_sync", { retailer: "kindle", at: T0, ok: true, kind: "full", count: 1, details: null });
    s.sync("library_sync", { retailer: "kindle", at: T0 + 1, ok: false, kind: "incremental", count: null, details: "timeout" });
    s.sync("wishlist_sync", { retailer: "chirp", at: T0, ok: true, kind: "full", count: 3, details: null });

    const never = (retailer: C.RetailerCode): C.SyncStatus => ({
      retailer, lastOkAt: null, lastFullOkAt: null, lastAttemptAt: null, lastAttemptOk: null, details: null,
    });
    expect(db.views.librarySummary()).toEqual([
      { retailer: "audible", tracked: true, count: 2,
        sync: { retailer: "audible", lastOkAt: T0, lastFullOkAt: T0, lastAttemptAt: T0, lastAttemptOk: true, details: null } },
      { retailer: "kindle", tracked: true, count: 1,
        sync: { retailer: "kindle", lastOkAt: T0, lastFullOkAt: T0, lastAttemptAt: T0 + 1, lastAttemptOk: false, details: "timeout" } },
      { retailer: "chirp", tracked: true, count: 0, sync: never("chirp") },
      { retailer: "librofm", tracked: false, count: 0, sync: never("librofm") },
      { retailer: "kobo_ebook", tracked: false, count: 1, sync: never("kobo_ebook") },
      { retailer: "kobo_audiobook", tracked: false, count: 0, sync: never("kobo_audiobook") },
    ]);
  });

  it("a tracked Chirp with no sign-in shows zero books and no sync", async () => {
    const { db } = await setup({ trackedRetailers: ["chirp"] });
    expect(db.views.library(q())).toEqual({ items: [], total: 0, offset: 0 });
    expect(db.views.librarySummary().find((r) => r.retailer === "chirp")).toEqual({
      retailer: "chirp", tracked: true, count: 0,
      sync: { retailer: "chirp", lastOkAt: null, lastFullOkAt: null, lastAttemptAt: null, lastAttemptOk: null, details: null },
    });
  });
});
