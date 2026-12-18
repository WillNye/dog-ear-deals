// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { BookKey, TbrBook, TbrBookDraft } from "../../core";
import { bookColumns } from "../rows";
import { aTbrBook } from "../testing/builders";
import { seed } from "../testing/seed";
import { T0, openTestDatabase } from "../testing/testDb";

const DUNE: BookKey = { title: "Dune", authors: "Frank Herbert" };
const EMMA: BookKey = { title: "Emma", authors: "Jane Austen" };
const ULYSSES: BookKey = { title: "Ulysses", authors: "James Joyce" };

const draft = (p: Partial<TbrBookDraft> = {}): TbrBookDraft => ({
  ...DUNE, format: "any", isInternal: false, ebookAsin: null, audiobookIsbn: null, imageUrl: null, ...p,
});
const asBook = (d: TbrBookDraft): TbrBook => ({ ...d, audiobookListPrice: null, enrichedAt: null });

describe("TbrRepo", () => {
  it("replaceAll inserts new drafts and deletes rows no longer drafted", async () => {
    const db = await openTestDatabase();
    expect(db.tbr.replaceAll([draft(), draft({ ...EMMA, format: "ebook", ebookAsin: "B000000001" })], T0)).toEqual({
      added: 2, removed: 0,
    });
    expect(db.tbr.list()).toEqual([
      asBook(draft()),
      asBook(draft({ ...EMMA, format: "ebook", ebookAsin: "B000000001" })),
    ]);
    expect(db.sql.all("SELECT match_key, search_text FROM tbr_book ORDER BY title")).toEqual([
      bookColumns(DUNE), bookColumns(EMMA),
    ]);
    expect(db.tbr.replaceAll([draft(), draft(ULYSSES), draft({ format: "audiobook" })], T0 + 1)).toEqual({
      added: 2, removed: 1,
    });
    expect(db.tbr.list().map((b) => [b.title, b.format])).toEqual([
      ["Dune", "any"], ["Dune", "audiobook"], ["Ulysses", "any"],
    ]);
    expect(db.tbr.replaceAll([], T0 + 2)).toEqual({ added: 0, removed: 3 });
    expect(db.tbr.list()).toEqual([]);
  });

  it("kept rows keep enrichment and only fill null ids and covers from the draft", async () => {
    const db = await openTestDatabase();
    seed(db).tbr(
      aTbrBook({
        ebookAsin: "B000000001", audiobookIsbn: null, imageUrl: null,
        audiobookListPrice: { amount: 1999, currency: "USD" }, enrichedAt: T0,
      }),
    );
    expect(
      db.tbr.replaceAll(
        [draft({ ebookAsin: "B000000002", audiobookIsbn: "9780000000001", imageUrl: "https://img/dune.jpg" })], T0 + 1,
      ),
    ).toEqual({ added: 0, removed: 0 });
    expect(db.tbr.list()).toEqual([
      aTbrBook({
        ebookAsin: "B000000001", audiobookIsbn: "9780000000001", imageUrl: "https://img/dune.jpg",
        audiobookListPrice: { amount: 1999, currency: "USD" }, enrichedAt: T0,
      }),
    ]);
  });

  it("a real ebook draft clears a stored internal flag", async () => {
    const db = await openTestDatabase();
    seed(db).tbr(aTbrBook({ format: "ebook", isInternal: true, enrichedAt: T0 }));
    expect(db.tbr.list()).toEqual([]);
    db.tbr.replaceAll([draft({ format: "ebook", isInternal: false })], T0 + 1);
    expect(db.tbr.list()).toEqual([aTbrBook({ format: "ebook", isInternal: false, enrichedAt: T0 })]);
    db.tbr.replaceAll([draft({ format: "ebook", isInternal: true })], T0 + 2);
    expect(db.tbr.list({ includeInternal: true })).toEqual([aTbrBook({ format: "ebook", isInternal: true, enrichedAt: T0 })]);
  });

  it("duplicate drafts keep the first", async () => {
    const db = await openTestDatabase();
    expect(
      db.tbr.replaceAll([draft({ ebookAsin: "B000000001" }), draft(EMMA), draft({ ebookAsin: "B000000002" })], T0),
    ).toEqual({ added: 2, removed: 0 });
    expect(db.tbr.list().map((b) => [b.title, b.ebookAsin])).toEqual([["Dune", "B000000001"], ["Emma", null]]);
  });

  it("list hides internal rows unless asked", async () => {
    const db = await openTestDatabase();
    db.tbr.replaceAll([draft({ format: "audiobook" }), draft({ format: "ebook", isInternal: true }), draft(EMMA)], T0);
    expect(db.tbr.list().map((b) => [b.title, b.format])).toEqual([["Dune", "audiobook"], ["Emma", "any"]]);
    expect(db.tbr.list({ includeInternal: false })).toHaveLength(2);
    expect(db.tbr.list({ includeInternal: true }).map((b) => [b.title, b.format, b.isInternal])).toEqual([
      ["Dune", "audiobook", false], ["Dune", "ebook", true], ["Emma", "any", false],
    ]);
  });

  it("needingEnrichment returns unenriched, unmuted rows, internal included", async () => {
    const db = await openTestDatabase();
    const s = seed(db);
    s.tbr(
      aTbrBook({ format: "audiobook" }),
      aTbrBook({ format: "ebook", isInternal: true }),
      aTbrBook({ ...EMMA, enrichedAt: T0 }),
      aTbrBook({ ...ULYSSES }),
    );
    s.mute(ULYSSES);
    s.mute(EMMA, false);
    expect(db.tbr.needingEnrichment().map((b) => [b.title, b.format, b.isInternal])).toEqual([
      ["Dune", "audiobook", false], ["Dune", "ebook", true],
    ]);
  });

  it("setEnrichment changes only the given fields", async () => {
    const db = await openTestDatabase();
    seed(db).tbr(
      aTbrBook({ ebookAsin: "B000000001", imageUrl: "https://img/old.jpg" }),
      aTbrBook({ format: "audiobook", audiobookIsbn: "9780000000009" }),
    );
    db.tbr.setEnrichment(
      { ...DUNE, format: "any" },
      { audiobookIsbn: "9780000000001", audiobookListPrice: { amount: 1999, currency: "USD" }, enrichedAt: T0 },
    );
    expect(db.tbr.list()[0]).toEqual(
      aTbrBook({
        ebookAsin: "B000000001", audiobookIsbn: "9780000000001", imageUrl: "https://img/old.jpg",
        audiobookListPrice: { amount: 1999, currency: "USD" }, enrichedAt: T0,
      }),
    );
    db.tbr.setEnrichment(
      { ...DUNE, format: "any" },
      { ebookAsin: null, imageUrl: undefined, audiobookListPrice: null, enrichedAt: null },
    );
    expect(db.tbr.list()[0]).toEqual(
      aTbrBook({ ebookAsin: null, audiobookIsbn: "9780000000001", imageUrl: "https://img/old.jpg", enrichedAt: null }),
    );
    expect(db.sql.get("SELECT audiobook_list_price_minor, audiobook_list_price_currency FROM tbr_book WHERE format = 'any'"))
      .toEqual({ audiobook_list_price_minor: null, audiobook_list_price_currency: null });
    expect(db.tbr.list()[1]).toEqual(aTbrBook({ format: "audiobook", audiobookIsbn: "9780000000009" }));
  });

  it("fillCovers fills only empty covers, across formats", async () => {
    const db = await openTestDatabase();
    seed(db).tbr(
      aTbrBook({ format: "audiobook" }),
      aTbrBook({ format: "ebook", imageUrl: "https://img/kept.jpg" }),
      aTbrBook({ format: "any", isInternal: true }),
      aTbrBook({ ...EMMA }),
      aTbrBook({ title: "Dune", authors: "Brian Herbert" }),
    );
    db.tbr.fillCovers([{ key: DUNE, imageUrl: "https://img/dune.jpg" }]);
    expect(db.tbr.list({ includeInternal: true }).map((b) => [b.title, b.authors, b.format, b.imageUrl])).toEqual([
      ["Dune", "Brian Herbert", "any", null],
      ["Dune", "Frank Herbert", "any", "https://img/dune.jpg"],
      ["Dune", "Frank Herbert", "audiobook", "https://img/dune.jpg"],
      ["Dune", "Frank Herbert", "ebook", "https://img/kept.jpg"],
      ["Emma", "Jane Austen", "any", null],
    ]);
  });

  it("clearIncompleteEnrichment re-queues enriched rows missing a needed id", async () => {
    const db = await openTestDatabase();
    const s = seed(db);
    s.tbr(
      aTbrBook({ format: "any", ebookAsin: null, enrichedAt: T0 }),
      aTbrBook({ format: "audiobook", ebookAsin: null, enrichedAt: T0 }),
      aTbrBook({ ...EMMA, format: "any", ebookAsin: null, enrichedAt: T0 }),
      aTbrBook({ ...ULYSSES, format: "ebook", ebookAsin: "B000000001", enrichedAt: T0 }),
    );
    s.mute(EMMA);
    expect(db.tbr.clearIncompleteEnrichment(["kindle"])).toBe(1);
    expect(db.tbr.list().map((b) => [b.title, b.format, b.enrichedAt])).toEqual([
      ["Dune", "any", null], ["Dune", "audiobook", T0], ["Emma", "any", T0], ["Ulysses", "ebook", T0],
    ]);
    expect(db.tbr.clearIncompleteEnrichment(["kindle"])).toBe(0);
    expect(db.tbr.clearIncompleteEnrichment([])).toBe(0);
  });

  it("clearIncompleteEnrichment includes internal rows", async () => {
    const db = await openTestDatabase();
    seed(db).tbr(aTbrBook({ format: "ebook", isInternal: true, ebookAsin: null, enrichedAt: T0 }));
    expect(db.tbr.clearIncompleteEnrichment(["kindle"])).toBe(1);
    expect(db.tbr.list({ includeInternal: true })[0].enrichedAt).toBeNull();
  });
});
