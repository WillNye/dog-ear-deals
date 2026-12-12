// @vitest-environment node
import { describe, expect, it } from "vitest";
import type * as C from "../../core";
import { aTbrBook, aWishlistItem } from "../testing/builders";
import { seed } from "../testing/seed";
import { T0, openTestDatabase } from "../testing/testDb";

const D = 24 * 3_600_000;
const DUNE = { title: "Dune", authors: "Frank Herbert" };
const EMMA = { title: "Emma", authors: "Jane Austen" };
const HOBBIT = { title: "The Hobbit", authors: "J R R Tolkien" };
const ANATHEM = { title: "Anathem", authors: "Neal Stephenson" };
const HOUSE = { title: "House Atreides", authors: "Brian Herbert, Kevin J Anderson" };
const HOUSE_REORDERED = { title: "House Atreides", authors: "Kevin J Anderson, Brian Herbert" };

async function setup(settings: Partial<C.Settings> = {}) {
  const db = await openTestDatabase({ settings: { trackedRetailers: ["audible", "kindle", "chirp"], ...settings } });
  return { db, s: seed(db) };
}

describe("exports", () => {
  it("exports lists every export with overlap and onTbr", async () => {
    const { db, s } = await setup();
    const sg = s.exportList(
      { kind: "storygraph", displayName: "StoryGraph", filename: "storygraph.csv", importedAt: T0 + D, totalRows: 9 },
      [DUNE, EMMA, HOBBIT],
    );
    const gr = s.exportList({ displayName: "Goodreads", importedAt: T0 + D }, [DUNE]);
    const early = s.exportList({ displayName: "Early", importedAt: T0 }, [ANATHEM]);
    s.tbr(aTbrBook({ ...DUNE }), aTbrBook({ ...EMMA }));

    expect(db.views.exports()).toEqual([
      { ...early, overlap: 0, onTbr: 0 },
      { ...sg, overlap: 1, onTbr: 2 },
      { ...gr, overlap: 1, onTbr: 1 },
    ]);
    expect(db.views.exports()[1]).toMatchObject({
      kind: "storygraph", displayName: "StoryGraph", filename: "storygraph.csv", importedAt: T0 + D, totalRows: 9,
      toReadRows: 3,
    });
  });

  it("overlap counts books also on another export or a tracked retailer wishlist", async () => {
    const { db, s } = await setup();
    const a = s.exportList({}, [DUNE, EMMA, HOBBIT, ANATHEM, HOUSE]);
    s.wishlist(aWishlistItem({ origin: `export:${a.id}`, ...DUNE, format: "ebook" })); // a second row, same book
    s.exportList({ displayName: "Other", importedAt: T0 + D }, [DUNE, HOUSE_REORDERED]);
    s.wishlist(
      aWishlistItem({ origin: "retailer:audible", ...EMMA, format: "audiobook" }),
      aWishlistItem({ origin: "retailer:librofm", ...HOBBIT, format: "audiobook" }), // untracked: not a list
      aWishlistItem({ origin: "export:999", ...ANATHEM }),                          // no such export: not a list
    );

    const [view, other] = db.views.exports();
    expect(view.overlap).toBe(3); // Dune, Emma and House Atreides (same matchKey, authors reordered)
    expect(other.overlap).toBe(2);
  });

  it("onTbr leaves out books filtered from the TBR", async () => {
    const { db, s } = await setup();
    s.exportList({}, [DUNE, EMMA, HOBBIT]);
    // Emma is owned, so the TBR holds only its internal ebook copy; The Hobbit is owned outright.
    s.tbr(aTbrBook({ ...DUNE }), aTbrBook({ ...EMMA, format: "ebook", isInternal: true }));
    expect(db.views.exports()[0].onTbr).toBe(1);
  });

  it("removal preview splits books that leave the TBR from those kept by another list", async () => {
    const { db, s } = await setup();
    const a = s.exportList({}, [DUNE, EMMA, HOBBIT, ANATHEM]);
    s.exportList({ displayName: "Other", importedAt: T0 + D }, [DUNE]);
    s.wishlist(aWishlistItem({ origin: "retailer:audible", ...EMMA, format: "audiobook" }));
    s.tbr(aTbrBook({ ...DUNE }), aTbrBook({ ...EMMA, format: "audiobook" }), aTbrBook({ ...HOBBIT }));

    expect(db.views.exportRemovalPreview(a.id)).toEqual({ exportId: a.id, leaveTbr: 1, stayViaOtherList: 2 });
  });

  it("a book only on an untracked retailer's wishlist counts as leaving", async () => {
    const { db, s } = await setup();
    const a = s.exportList({}, [DUNE]);
    s.wishlist(aWishlistItem({ origin: "retailer:librofm", ...DUNE, format: "audiobook" }));
    s.tbr(aTbrBook({ ...DUNE }));

    expect(db.views.exportRemovalPreview(a.id)).toEqual({ exportId: a.id, leaveTbr: 1, stayViaOtherList: 0 });
    expect(db.views.exports()[0].overlap).toBe(0);
  });

  it("books not on the TBR count in neither bucket", async () => {
    const { db, s } = await setup();
    const a = s.exportList({}, [DUNE, EMMA]);
    s.exportList({ displayName: "Other", importedAt: T0 + D }, [EMMA]);
    s.tbr(aTbrBook({ ...DUNE, format: "ebook", isInternal: true }));

    expect(db.views.exportRemovalPreview(a.id)).toEqual({ exportId: a.id, leaveTbr: 0, stayViaOtherList: 0 });
    expect(db.views.exports()[0]).toMatchObject({ overlap: 1, onTbr: 0 });
  });

  it("removal preview throws for an unknown export", async () => {
    const { db, s } = await setup();
    s.wishlist(aWishlistItem({ origin: "export:7" }));
    expect(() => db.views.exportRemovalPreview(7)).toThrow(new Error("export not found"));
    expect(db.views.exports()).toEqual([]);
  });
});
