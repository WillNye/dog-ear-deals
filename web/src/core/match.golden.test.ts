// @vitest-environment node
import { describe, expect, it } from "vitest";
import { BookMatchIndex } from "./match";
import { loadGolden } from "./testing/golden";
import { normalizeTitle } from "./text/normalize";
import type { BookKey } from "./types";

describe("golden: book_match_index", () => {
  for (const c of loadGolden<[BookKey[], BookKey], number[]>("book_match_index").cases) {
    it(c.id, () => {
      const [books, q] = c.args;
      const index = new BookMatchIndex(books.map((b, i) => ({ title: normalizeTitle(b.title), authors: b.authors, i })));
      const got = index.matches({ title: normalizeTitle(q.title), authors: q.authors }).map((m) => m.i).sort((a, b) => a - b);
      expect(got).toEqual(c.expected);
    });
  }
});
