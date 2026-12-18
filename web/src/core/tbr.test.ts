// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { RetailerCode } from "./codes";
import { buildTbr, enrichmentNeeds } from "./tbr";
import type { OwnedBook, TbrBook, WishlistItem } from "./types";

function item(p: Partial<WishlistItem> & Pick<WishlistItem, "title" | "authors">): WishlistItem {
  return {
    origin: "export:1", format: "any", audiobookIsbn: null, ebookAsin: null, imageUrl: null, firstSeen: 0, lastSeen: 0,
    ...p,
  };
}
function owned(p: Partial<OwnedBook> & Pick<OwnedBook, "title" | "authors" | "retailer" | "format">): OwnedBook {
  return { ebookAsin: null, audiobookIsbn: null, imageUrl: null, firstSeen: 0, lastSeen: 0, ...p };
}

const DUNE = { title: "Dune", authors: "Frank Herbert" };
const NW = { title: "Moby Dick", authors: "Robert Browning" };
const AK: RetailerCode[] = ["audible", "kindle"];
const pick = (rows: ReturnType<typeof buildTbr>) => rows.map((r) => [r.title, r.authors, r.format, r.isInternal]);

describe("buildTbr dedupe", () => {
  it("an export's any entry wins over a wishlist copy", () => {
    const rows = buildTbr({
      items: [item(DUNE), item({ ...DUNE, origin: "retailer:audible", format: "audiobook", audiobookIsbn: "9781" })],
      owned: [], tracked: AK,
    });
    expect(pick(rows)).toEqual([["Dune", "Frank Herbert", "any", false]]);
    expect(rows[0].audiobookIsbn).toBeNull();
  });
  it("two exports with differently spaced authors give one row with the first raw authors", () => {
    const rows = buildTbr({ items: [item(DUNE), item({ ...DUNE, authors: "Frank  Herbert", origin: "export:2" })], owned: [], tracked: AK });
    expect(pick(rows)).toEqual([["Dune", "Frank Herbert", "any", false]]);
  });
  it("processes every any item first, so a wishlist item listed before the export is still skipped", () => {
    const rows = buildTbr({
      items: [item({ ...DUNE, origin: "retailer:audible", format: "audiobook" }), item(DUNE)], owned: [], tracked: ["audible"],
    });
    expect(pick(rows)).toEqual([["Dune", "Frank Herbert", "any", false]]);
  });
});

describe("buildTbr ISBN precedence", () => {
  it("keeps an earlier item that carries an ISBN", () => {
    const rows = buildTbr({
      items: [
        item({ ...DUNE, origin: "retailer:audible", format: "audiobook", audiobookIsbn: "9780000000001" }),
        item({ ...DUNE, origin: "retailer:chirp", format: "audiobook", audiobookIsbn: "9780000000002" }),
      ],
      owned: [], tracked: ["audible", "chirp"],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].audiobookIsbn).toBe("9780000000001");
  });
  it("lets a later item replace an earlier one without an ISBN, at the earlier position", () => {
    const rows = buildTbr({
      items: [
        item({ ...DUNE, origin: "retailer:chirp", format: "audiobook", imageUrl: "chirp.jpg" }),
        item({ ...NW, origin: "retailer:chirp", format: "audiobook" }),
        item({ ...DUNE, origin: "retailer:librofm", format: "audiobook", audiobookIsbn: "9780000000003", imageUrl: "libro.jpg" }),
      ],
      owned: [], tracked: ["chirp", "librofm"],
    });
    expect(pick(rows)).toEqual([["Dune", "Frank Herbert", "audiobook", false], ["Moby Dick", "Robert Browning", "audiobook", false]]);
    expect(rows[0].audiobookIsbn).toBe("9780000000003");
    expect(rows[0].imageUrl).toBe("libro.jpg");
  });
});

describe("buildTbr ownership", () => {
  const ownedAudio = owned({ title: "Moby Dick: A Novel", authors: "Robert Browning, Louise Maude - translator", retailer: "audible", format: "audiobook" });
  const ownedEbook = owned({ ...NW, retailer: "kindle", format: "ebook" });
  it("a loosely matched owned audiobook rewrites the book to ebook", () =>
    expect(pick(buildTbr({ items: [item(NW)], owned: [ownedAudio], tracked: AK }))).toEqual([["Moby Dick", "Robert Browning", "ebook", false]]));
  it("an owned Kindle ebook rewrites the book to audiobook", () =>
    expect(pick(buildTbr({ items: [item(NW)], owned: [ownedEbook], tracked: AK }))).toEqual([["Moby Dick", "Robert Browning", "audiobook", false]]));
  it("owning both formats drops the book", () =>
    expect(buildTbr({ items: [item(NW)], owned: [ownedAudio, ownedEbook], tracked: AK })).toEqual([]));
  it("owning the only tracked format drops the book", () =>
    expect(buildTbr({ items: [item(NW)], owned: [ownedAudio], tracked: ["audible"] })).toEqual([]));
  it("overrides the wishlist format", () => {
    const rows = buildTbr({
      items: [item({ ...NW, origin: "retailer:kobo_ebook", format: "ebook" })], owned: [ownedEbook], tracked: ["audible", "kindle", "kobo_ebook"],
    });
    expect(pick(rows)).toEqual([["Moby Dick", "Robert Browning", "audiobook", false]]);
  });
  it("does not mutate the input items", () => {
    const input = item(NW);
    buildTbr({ items: [input], owned: [ownedAudio], tracked: AK });
    expect(input.format).toBe("any");
  });
});

describe("buildTbr internal copies", () => {
  const audible = item({ ...DUNE, origin: "retailer:audible", format: "audiobook", ebookAsin: "B000", audiobookIsbn: "9781", imageUrl: "dune.jpg" });
  it("adds an internal ebook copy of an audiobook", () => {
    const rows = buildTbr({ items: [audible], owned: [], tracked: AK });
    expect(rows).toEqual([
      { title: "Dune", authors: "Frank Herbert", format: "audiobook", isInternal: false, ebookAsin: "B000", audiobookIsbn: "9781", imageUrl: "dune.jpg" },
      { title: "Dune", authors: "Frank Herbert", format: "ebook", isInternal: true, ebookAsin: "B000", audiobookIsbn: "9781", imageUrl: "dune.jpg" },
    ]);
  });
  it("adds no copy when a real ebook entry exists", () => {
    const rows = buildTbr({
      items: [audible, item({ ...DUNE, authors: "Frank  Herbert", origin: "retailer:kobo_ebook", format: "ebook" })],
      owned: [], tracked: [...AK, "kobo_ebook"],
    });
    expect(pick(rows)).toEqual([["Dune", "Frank Herbert", "audiobook", false], ["Dune", "Frank  Herbert", "ebook", false]]);
  });
  it("adds no copy of an any book", () =>
    expect(pick(buildTbr({ items: [item(DUNE)], owned: [], tracked: AK }))).toEqual([["Dune", "Frank Herbert", "any", false]]));
  it("adds no copy when the ebook is owned on Kindle", () =>
    expect(pick(buildTbr({ items: [audible], owned: [owned({ ...DUNE, retailer: "kindle", format: "ebook" })], tracked: AK })))
      .toEqual([["Dune", "Frank Herbert", "audiobook", false]]));
  it("adds a copy when the ebook is owned on Kobo", () =>
    expect(pick(buildTbr({ items: [audible], owned: [owned({ ...DUNE, retailer: "kobo_ebook", format: "ebook" })], tracked: AK })))
      .toEqual([["Dune", "Frank Herbert", "audiobook", false], ["Dune", "Frank Herbert", "ebook", true]]));
  it("adds no copies unless Audible and Kindle are both tracked", () =>
    expect(pick(buildTbr({ items: [audible], owned: [], tracked: ["audible"] }))).toEqual([["Dune", "Frank Herbert", "audiobook", false]]));
});

describe("buildTbr output", () => {
  it("is unique on exact title, authors and format", () => {
    const rows = buildTbr({
      items: [
        item({ ...DUNE, origin: "retailer:audible", format: "audiobook", audiobookIsbn: "9781" }),
        item({ ...DUNE, origin: "retailer:kobo_ebook", format: "ebook" }),
      ],
      owned: [owned({ ...DUNE, retailer: "audible", format: "audiobook" })],
      tracked: ["audible", "kobo_ebook"],
    });
    expect(pick(rows)).toEqual([["Dune", "Frank Herbert", "ebook", false]]);
    expect(rows[0].audiobookIsbn).toBe("9781");
  });
  it("is empty for empty input", () => expect(buildTbr({ items: [], owned: [], tracked: AK })).toEqual([]));
});

describe("enrichmentNeeds", () => {
  const book = (p: Partial<TbrBook> = {}): TbrBook => ({
    ...DUNE, format: "any", isInternal: false, ebookAsin: null, audiobookIsbn: null, imageUrl: null, audiobookListPrice: null,
    enrichedAt: null, ...p,
  });
  it("needs an ASIN for a non-audiobook when Kindle is tracked", () => {
    expect(enrichmentNeeds(book(), ["kindle"]).ebookAsin).toBe(true);
    expect(enrichmentNeeds(book({ format: "ebook" }), ["kindle"]).ebookAsin).toBe(true);
    expect(enrichmentNeeds(book({ format: "audiobook" }), ["kindle"]).ebookAsin).toBe(false);
    expect(enrichmentNeeds(book(), ["audible", "kobo_ebook"]).ebookAsin).toBe(false);
  });
  it("needs an ISBN for a non-ebook when Libro.fm is tracked", () => {
    expect(enrichmentNeeds(book(), ["librofm"]).audiobookIsbn).toBe(true);
    expect(enrichmentNeeds(book({ format: "audiobook" }), ["librofm"]).audiobookIsbn).toBe(true);
    expect(enrichmentNeeds(book({ format: "ebook" }), ["librofm"]).audiobookIsbn).toBe(false);
    expect(enrichmentNeeds(book(), ["audible", "chirp"]).audiobookIsbn).toBe(false);
  });
  it("needs a list price when Libro.fm is tracked without Audible or Chirp", () => {
    expect(enrichmentNeeds(book(), ["librofm"]).audiobookListPrice).toBe(true);
    expect(enrichmentNeeds(book({ format: "audiobook" }), ["librofm", "kindle"]).audiobookListPrice).toBe(true);
    expect(enrichmentNeeds(book({ format: "ebook" }), ["librofm"]).audiobookListPrice).toBe(false);
    for (const other of ["audible", "chirp"] as const)
      expect(enrichmentNeeds(book(), ["librofm", other]).audiobookListPrice).toBe(false);
    expect(enrichmentNeeds(book(), ["chirp"]).audiobookListPrice).toBe(false);
  });
  it("still needs a list price with Kobo audiobooks tracked, as in the desktop app", () => {
    // Kobo may not carry the book; without the lookup, Libro.fm's list falls back to its current price (0%).
    expect(enrichmentNeeds(book(), ["librofm", "kobo_audiobook"]).audiobookListPrice).toBe(true);
    expect(enrichmentNeeds(book({ format: "audiobook" }), ["librofm", "kobo_audiobook", "kobo_ebook"]).audiobookListPrice)
      .toBe(true);
  });
  it("needs nothing that is already present", () =>
    expect(enrichmentNeeds(
      book({ ebookAsin: "B000", audiobookIsbn: "9781", audiobookListPrice: { amount: 1999, currency: "USD" } }),
      ["kindle", "librofm"],
    )).toEqual({ ebookAsin: false, audiobookIsbn: false, audiobookListPrice: false }));
});
