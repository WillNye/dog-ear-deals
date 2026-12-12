// @vitest-environment node
import { describe, expect, it } from "vitest";
import { RETENTION_MS } from "../core";
import type * as C from "../core";
import { aParsedExport, anObservation } from "./testing/builders";
import { T0, openTestDatabase, type TestDatabase } from "./testing/testDb";

const D = 24 * 3_600_000;
const DUNE: C.BookKey = { title: "Dune", authors: "Frank Herbert" };
const EMMA: C.BookKey = { title: "Emma", authors: "Jane Austen" };
const PERSUASION: C.BookKey = { title: "Persuasion", authors: "Jane Austen" };
const HOBBIT: C.BookKey = { title: "The Hobbit", authors: "J.R.R. Tolkien" };

async function setup(trackedRetailers: C.RetailerCode[] = ["audible", "kindle"]) {
  return openTestDatabase({ settings: { trackedRetailers } });
}

const addExport = (db: TestDatabase, toRead: C.BookKey[], now = T0, displayName = "Goodreads") =>
  db.exports.add(aParsedExport({ toRead }), { filename: "goodreads_library_export.csv", displayName }, now);

const wish = (b: C.BookKey, format: C.FormatCode, p: Partial<C.WishlistItemInput> = {}): C.WishlistItemInput => ({
  ...b, format, audiobookIsbn: null, ebookAsin: null, imageUrl: null, ...p,
});

const own = (retailer: C.RetailerCode, b: C.BookKey, format: C.ConcreteFormat): C.OwnedBookInput => ({
  retailer, ...b, format, audiobookIsbn: null, ebookAsin: null, imageUrl: null,
});

/** Non-internal TBR rows as [title, format]. */
const tbr = (db: TestDatabase) => db.tbr.list().map((b) => [b.title, b.format]);
const tbrAll = (db: TestDatabase) =>
  db.tbr.list({ includeInternal: true }).map((b) => [b.title, b.format, b.isInternal]);
const observed = (db: TestDatabase) =>
  db.sql
    .all<{ title: string; retailer: string; format: string }>(
      "SELECT title, retailer, format FROM price_observation ORDER BY id",
    )
    .map((r) => [r.title, r.retailer, r.format]);

describe("TBR rebuild, settings save and end-to-end data", () => {
  it("import, wishlist and rebuild produce a deduped TBR", async () => {
    const db = await setup();
    addExport(db, [DUNE, EMMA]);
    db.wishlist.upsertRetailer("audible", [wish(DUNE, "audiobook", { audiobookIsbn: "9780000000001" })], T0);

    expect(db.maintenance.rebuildTbr(T0)).toEqual({ added: 2, removed: 0, tbrCount: 2 });
    // The export's "any" entry wins over the Audible audiobook, so no internal copy either.
    expect(tbrAll(db)).toEqual([["Dune", "any", false], ["Emma", "any", false]]);
    expect(db.views.tbrTotals()).toEqual({ tbr: 2, multiList: 1, muted: 0 });
  });

  it("updating an export drops books now marked read unless another list keeps them", async () => {
    const db = await setup();
    const e = addExport(db, [DUNE, EMMA]);
    db.wishlist.upsertRetailer("audible", [wish(DUNE, "audiobook")], T0);
    db.maintenance.rebuildTbr(T0);

    const { diff } = db.exports.update(
      e.id, aParsedExport({ toRead: [], notToRead: [DUNE, EMMA], totalRows: 2 }), { filename: "newer.csv" }, T0 + D,
    );
    expect(diff.removedAsRead).toBe(2);
    expect(db.maintenance.rebuildTbr(T0 + D)).toMatchObject({ removed: 2, tbrCount: 1 });
    // Dune stays through the Audible wishlist (spec §9.1), now as the audiobook plus its internal ebook copy.
    expect(tbrAll(db)).toEqual([["Dune", "audiobook", false], ["Dune", "ebook", true]]);
  });

  it("two exports of the same app are separate lists", async () => {
    const db = await setup();
    const first = addExport(db, [DUNE, EMMA], T0, "Mine");
    const second = addExport(db, [EMMA, PERSUASION], T0 + 1, "Partner");
    expect(second.id).not.toBe(first.id);
    expect(db.exports.list().map((x) => [x.kind, x.displayName])).toEqual([["goodreads", "Mine"], ["goodreads", "Partner"]]);
    expect(db.maintenance.rebuildTbr(T0).tbrCount).toBe(3);

    db.exports.remove(first.id);
    expect(db.maintenance.rebuildTbr(T0)).toEqual({ added: 0, removed: 1, tbrCount: 2 });
    expect(tbr(db)).toEqual([["Emma", "any"], ["Persuasion", "any"]]);
  });

  describe("the removal preview matches the books that actually leave", () => {
    // The export to remove holds: Dune (on no other list), Emma (also on a second export), Persuasion (also on the
    // Audible wishlist as an audiobook the user already owns on Audible) and The Hobbit (owned in both formats).
    for (const tracked of [["audible", "kindle"], ["audible"]] as C.RetailerCode[][]) {
      it(`with ${tracked.join(" and ")} tracked`, async () => {
        const db = await setup(tracked);
        const e = addExport(db, [DUNE, EMMA, PERSUASION, HOBBIT]);
        addExport(db, [EMMA], T0 + 1, "Other");
        db.wishlist.upsertRetailer("audible", [wish(PERSUASION, "audiobook")], T0);
        db.owned.upsert("audible", [own("audible", PERSUASION, "audiobook"), own("audible", HOBBIT, "audiobook")], {
          kind: "full", now: T0,
        });
        db.owned.upsert("kindle", [own("kindle", HOBBIT, "ebook")], { kind: "full", now: T0 });
        db.maintenance.rebuildTbr(T0);

        const p = db.views.exportRemovalPreview(e.id);
        const before = db.views.tbrTotals().tbr;
        const exportBooks = new Set([DUNE, EMMA, PERSUASION, HOBBIT].map((b) => b.title));
        const onTbrBefore = new Set(db.tbr.list().map((b) => b.title).filter((t) => exportBooks.has(t)));

        db.exports.remove(e.id);
        db.maintenance.rebuildTbr(T0);
        const after = db.views.tbrTotals().tbr;
        const onTbrAfter = new Set(db.tbr.list().map((b) => b.title).filter((t) => onTbrBefore.has(t)));

        expect(before - after).toBe(p.leaveTbr);
        expect(onTbrAfter.size).toBe(p.stayViaOtherList);
        expect(p.leaveTbr + p.stayViaOtherList).toBe(onTbrBefore.size);
        // With Kindle tracked the owned-audiobook book stays as an ebook; with only Audible it was never on the TBR.
        expect(p).toEqual({ exportId: e.id, leaveTbr: 1, stayViaOtherList: tracked.includes("kindle") ? 2 : 1 });
      });
    }
  });

  it("removing the last export empties the TBR", async () => {
    const db = await setup();
    const e = addExport(db, [DUNE, EMMA]);
    db.maintenance.rebuildTbr(T0);
    db.exports.remove(e.id);
    expect(db.maintenance.rebuildTbr(T0)).toEqual({ added: 0, removed: 2, tbrCount: 0 });
    expect(db.tbr.list({ includeInternal: true })).toEqual([]);
    expect(db.views.tbrTotals()).toEqual({ tbr: 0, multiList: 0, muted: 0 });
  });

  it("rebuildTbr is idempotent", async () => {
    const db = await setup();
    addExport(db, [DUNE, EMMA]);
    db.wishlist.upsertRetailer("audible", [wish(PERSUASION, "audiobook")], T0);
    expect(db.maintenance.rebuildTbr(T0)).toEqual({ added: 4, removed: 0, tbrCount: 3 }); // plus one internal copy
    const rows = db.tbr.list({ includeInternal: true });
    expect(db.maintenance.rebuildTbr(T0 + 1)).toEqual({ added: 0, removed: 0, tbrCount: 3 });
    expect(db.tbr.list({ includeInternal: true })).toEqual(rows);
  });

  it("owning a book removes it from the TBR and housekeeping prunes its prices", async () => {
    const db = await setup();
    addExport(db, [DUNE, EMMA]);
    db.maintenance.rebuildTbr(T0);
    db.prices.insert([
      anObservation({ ...DUNE, retailer: "audible", format: "audiobook" }),
      anObservation({ ...DUNE, retailer: "kindle", format: "ebook" }),
      anObservation({ ...EMMA, retailer: "audible", format: "audiobook" }),
    ]);

    db.owned.upsert("audible", [own("audible", DUNE, "audiobook")], { kind: "full", now: T0 });
    db.maintenance.rebuildTbr(T0);
    expect(tbr(db)).toEqual([["Dune", "ebook"], ["Emma", "any"]]);
    expect(db.maintenance.housekeeping(T0).observationsDeleted).toBe(1);
    expect(observed(db)).toEqual([["Dune", "kindle", "ebook"], ["Emma", "audible", "audiobook"]]);

    db.owned.upsert("kindle", [own("kindle", DUNE, "ebook")], { kind: "full", now: T0 });
    db.maintenance.rebuildTbr(T0);
    expect(tbr(db)).toEqual([["Emma", "any"]]);
    expect(db.maintenance.housekeeping(T0).observationsDeleted).toBe(1);
    expect(observed(db)).toEqual([["Emma", "audible", "audiobook"]]);
  });

  it("housekeeping rebuilds the TBR when wishlist items expire", async () => {
    const db = await setup(["audible"]);
    addExport(db, [EMMA]);
    db.wishlist.upsertRetailer("audible", [wish(DUNE, "audiobook")], T0);
    db.maintenance.rebuildTbr(T0);
    db.prices.insert([anObservation({ ...DUNE }), anObservation({ ...EMMA })]);

    // Nothing expires: no rebuild, so a TBR row no list backs is left alone.
    db.sql.run(
      "INSERT INTO tbr_book(title, authors, format, match_key, search_text) VALUES ('Stray', 'Nobody', 'any', 'k', 's')",
    );
    expect(db.maintenance.housekeeping(T0).wishlistExpired).toBe(0);
    expect(tbr(db)).toEqual([["Dune", "audiobook"], ["Emma", "any"], ["Stray", "any"]]);

    // An idle week changes nothing: only successful syncs that miss the book for 7 days expire it.
    const later = T0 + RETENTION_MS + 1;
    expect(db.maintenance.housekeeping(later).wishlistExpired).toBe(0);
    db.wishlist.upsertRetailer("audible", [], later);
    db.wishlist.recordSync({ retailer: "audible", at: later, ok: true, kind: "full", count: 0, details: null });
    const report = db.maintenance.housekeeping(later);
    expect(report).toMatchObject({ wishlistExpired: 1, observationsDeleted: 1 });
    expect(tbr(db)).toEqual([["Emma", "any"]]);
    expect(observed(db)).toEqual([["Emma", "audible", "audiobook"]]);
  });

  it("afterSettingsSaved untracks a retailer's books and prices, clears unknowns and re-queues enrichment", async () => {
    const db = await setup(["audible", "kindle"]);
    addExport(db, [DUNE]);
    db.wishlist.upsertRetailer("audible", [wish(EMMA, "audiobook")], T0);
    db.maintenance.rebuildTbr(T0);
    expect(tbrAll(db)).toEqual([["Dune", "any", false], ["Emma", "audiobook", false], ["Emma", "ebook", true]]);
    db.prices.insert([
      anObservation({ ...DUNE, retailer: "audible", format: "audiobook" }),
      anObservation({ ...DUNE, retailer: "kindle", format: "ebook" }),
      anObservation({ ...EMMA, retailer: "audible", format: "audiobook" }),
      anObservation({ ...EMMA, retailer: "kindle", format: "ebook", isInternal: true }),
    ]);
    db.unknowns.add([{ retailer: "kindle", ...DUNE, format: "ebook" }], T0);
    // Enriched while Libro.fm was untracked: an ASIN but no ISBN.
    db.tbr.setEnrichment({ ...DUNE, format: "any" }, { ebookAsin: "B000000001", enrichedAt: T0 });
    expect(db.tbr.needingEnrichment().map((b) => b.title)).not.toContain("Dune");

    const prev = db.settings.get();
    const next: C.Settings = { ...prev, trackedRetailers: ["kindle", "librofm"] };
    db.settings.save(next);
    db.maintenance.afterSettingsSaved(prev, next, T0 + 1);

    // Emma came only from the Audible wishlist; with Audible untracked she leaves, internal copy included.
    expect(tbrAll(db)).toEqual([["Dune", "any", false]]);
    expect(observed(db)).toEqual([["Dune", "kindle", "ebook"]]);
    expect(db.unknowns.activeKeys(T0 + 1).size).toBe(0);
    expect(db.tbr.needingEnrichment().map((b) => b.title)).toEqual(["Dune"]);
    expect(db.tbr.list()[0]).toMatchObject({ ebookAsin: "B000000001", enrichedAt: null });
  });

  it("muting survives a rebuild and keeps history", async () => {
    const db = await setup();
    addExport(db, [DUNE, EMMA]);
    db.maintenance.rebuildTbr(T0);
    db.prefs.setMuted(DUNE, true, T0);
    db.prices.insert([
      anObservation({ ...DUNE, retailer: "kindle", format: "ebook", observedAt: T0 - 300 * D }),
      anObservation({ ...DUNE, retailer: "kindle", format: "ebook", observedAt: T0 }),
    ]);

    // Owning the audiobook rewrites Dune's TBR row to the ebook: a new row, the same book.
    db.owned.upsert("audible", [own("audible", DUNE, "audiobook")], { kind: "full", now: T0 });
    expect(db.maintenance.rebuildTbr(T0)).toMatchObject({ added: 1, removed: 1 });
    expect(tbr(db)).toEqual([["Dune", "ebook"], ["Emma", "any"]]);
    expect(db.prefs.isMuted(DUNE)).toBe(true);
    expect(db.views.tbrTotals().muted).toBe(1);
    expect(db.tbr.needingEnrichment().map((b) => b.title)).toEqual(["Emma"]);
    expect(db.maintenance.housekeeping(T0).observationsDeleted).toBe(0);
    expect(observed(db)).toHaveLength(2);
  });
});
