// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { BookKey, TbrBookDraft } from "../../core";
import { T0, openTestDatabase } from "../testing/testDb";

const DUNE: BookKey = { title: "Dune", authors: "Frank Herbert" };
const draft = (p: Partial<TbrBookDraft> = {}): TbrBookDraft => ({
  ...DUNE, format: "any", isInternal: false, ebookAsin: null, audiobookIsbn: null, imageUrl: null, ...p,
});

describe("PrefRepo", () => {
  it("mute is keyed by title and authors and survives a format change", async () => {
    const db = await openTestDatabase();
    db.tbr.replaceAll([draft()], T0);
    db.prefs.setMuted(DUNE, true, T0);
    db.tbr.replaceAll([draft({ format: "ebook" })], T0 + 1);
    expect(db.tbr.list().map((b) => b.format)).toEqual(["ebook"]);
    expect(db.prefs.isMuted(DUNE)).toBe(true);
    expect(db.tbr.needingEnrichment()).toEqual([]);
    expect(db.prefs.isMuted({ title: "Dune", authors: "Brian Herbert" })).toBe(false);
    expect(db.prefs.isMuted({ title: "Dune Messiah", authors: "Frank Herbert" })).toBe(false);
  });

  it("isMuted is false by default and unmute clears it", async () => {
    const db = await openTestDatabase();
    expect(db.prefs.isMuted(DUNE)).toBe(false);
    db.prefs.setMuted(DUNE, true, T0);
    expect(db.prefs.isMuted(DUNE)).toBe(true);
    expect(db.sql.get("SELECT * FROM book_pref")).toEqual({ ...DUNE, muted: 1, updated_at: T0 });
    db.prefs.setMuted(DUNE, false, T0 + 5);
    expect(db.prefs.isMuted(DUNE)).toBe(false);
    expect(db.sql.all("SELECT * FROM book_pref")).toEqual([{ ...DUNE, muted: 0, updated_at: T0 + 5 }]);
  });
});
