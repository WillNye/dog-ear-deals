// @vitest-environment node
import { describe, expect, it } from "vitest";
import { BookMatchIndex, decodeBookKey, encodeBookKey, exactKey, formatKey, matchKey, observationKey } from "./match";
import type { BookKey } from "./types";

describe("keys", () => {
  const dune = { title: "Dune", authors: "Frank Herbert, Brian Herbert" };
  it("matchKey joins the title and the sorted normalized authors", () =>
    expect(matchKey(dune)).toBe("Dune\u001fbrianherbert,frankherbert"));
  it("formatKey appends the format", () =>
    expect(formatKey({ ...dune, format: "audiobook" })).toBe("Dune\u001fbrianherbert,frankherbert\u001faudiobook"));
  it("observationKey is the exact JSON tuple", () =>
    expect(observationKey({ title: "Dune", authors: "Frank Herbert", retailer: "audible", format: "audiobook" }))
      .toBe(JSON.stringify(["Dune", "Frank Herbert", "audible", "audiobook"])));
  it("exactKey is the exact JSON pair", () =>
    expect(exactKey({ title: "Dune", authors: "Frank Herbert" })).toBe(JSON.stringify(["Dune", "Frank Herbert"])));
  it("matchKey ignores author spacing", () =>
    expect(matchKey({ title: "Dune", authors: "Frank Herbert" })).toBe(matchKey({ title: "Dune", authors: "Frank  Herbert" })));
});

describe("book-key encoding", () => {
  const k = { title: "夏目 \u001f \"q\"", authors: "José, Ann" };
  it("round-trips", () => expect(decodeBookKey(encodeBookKey(k))).toEqual(k));
  it("is URL-safe base64 without padding", () => expect(encodeBookKey(k)).toMatch(/^[A-Za-z0-9_-]+$/));
  const b64url = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  it.each([["not base64", "!!!"], ["an object", b64url('{"a":1}')], ["one string", b64url('["a"]')], ["a number", b64url('["a",1]')]])("rejects %s",
    (_name, s) => expect(decodeBookKey(s)).toBeNull());
  it("rejects padding, standard base64 characters and invalid UTF-8", () => {
    expect(decodeBookKey(encodeBookKey({ title: "a", authors: "b" }) + "=")).toBeNull();
    expect(decodeBookKey(b64url('["?aad","b"]'))).toEqual({ title: "?aad", authors: "b" });
    expect(decodeBookKey(btoa('["?aad","b"]'))).toBeNull();     // "WyI/YWFk…": "/" is not base64url
    expect(decodeBookKey(b64url('["\xff","b"]'))).toBeNull();   // lone 0xFF byte
  });
});

describe("BookMatchIndex", () => {
  const items = [
    { title: "Moby Dick", authors: "Robert Browning" },
    { title: "Moby Dick", authors: "Robert Browning, Louise Maude - translator" },
    { title: "Moby Dick", authors: "Someone Else" },
    { title: "Eighty Days Around the World", authors: "Emile Zola" },
    { title: "Sordello on the Shore", authors: "Robert Browning" },
  ];
  const index = new BookMatchIndex(items);
  const ids = (q: BookKey) => index.matches(q).map((m) => items.indexOf(m)).sort((a, b) => a - b);

  it("finds exact and loose matches, exact first", () => {
    const q = { title: "Moby Dick", authors: "Robert Browning" };
    expect(ids(q)).toEqual([0, 1]);
    expect(index.matches(q)[0]).toBe(items[0]);
  });
  it("does not match reordered names", () => expect(ids({ title: "moby dick", authors: "Browning Robert" })).toEqual([]));
  it("matches across numerals, accents and translator credits", () =>
    expect(ids({ title: "80 Days Around the World", authors: "Émile Zola, Constance Garnett - translator" })).toEqual([3]));
  it("does not loosely match blank authors", () => expect(ids({ title: "Sordello on the Shore", authors: "" })).toEqual([]));
  it("returns an item added twice once", () => {
    const item = { title: "Dune", authors: "Frank Herbert" };
    const twice = new BookMatchIndex<BookKey>();
    twice.add(item);
    twice.add(item);
    expect(twice.matches({ title: "Dune", authors: "Frank Herbert" })).toEqual([item]);
  });
  it("has() agrees with matches()", () => {
    for (const q of [...items, { title: "moby dick", authors: "Browning Robert" }, { title: "Sordello on the Shore", authors: "" }])
      expect(index.has(q)).toBe(index.matches(q).length > 0);
  });
  it("accepts any iterable", () => {
    const fromSet = new BookMatchIndex(new Set(items.slice(0, 1)));
    expect(fromSet.matches(items[0])).toEqual([items[0]]);
  });
});
