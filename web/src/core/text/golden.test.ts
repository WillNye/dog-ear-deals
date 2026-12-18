// @vitest-environment node
import { describe, expect, it } from "vitest";
import { closeTo, loadGolden } from "../testing/golden";
import { canonicalMatchTitle, creditedAuthors, normalizeAuthors, normalizeTitle } from "./normalize";
import { isMatchingAuthors, levenshteinRatio } from "./ratio";
import { transliterate } from "./transliterate";

describe("golden: unidecode", () => {
  for (const c of loadGolden<[string], string>("unidecode").cases) it(c.id, () => expect(transliterate(...c.args)).toBe(c.expected));
});
describe("golden: normalize_title", () => {
  for (const c of loadGolden<[string], string>("normalize_title").cases) it(c.id, () => expect(normalizeTitle(...c.args)).toBe(c.expected));
});
describe("golden: normalize_authors", () => {
  for (const c of loadGolden<[string | string[]], string[]>("normalize_authors").cases)
    it(c.id, () => expect(normalizeAuthors(...c.args)).toEqual(c.expected));
});
describe("golden: levenshtein_ratio", () => {
  for (const c of loadGolden<[string, string], number>("levenshtein_ratio").cases)
    it(c.id, () => expect(closeTo(levenshteinRatio(...c.args), c.expected)).toBe(true));
});
describe("golden: is_matching_authors", () => {
  for (const c of loadGolden<[string[], string[]], boolean>("is_matching_authors").cases)
    it(c.id, () => expect(isMatchingAuthors(...c.args)).toBe(c.expected));
});
describe("golden: canonical_match_title", () => {
  for (const c of loadGolden<[string], string>("canonical_match_title").cases)
    it(c.id, () => expect(canonicalMatchTitle(...c.args)).toBe(c.expected));
});
describe("golden: credited_authors", () => {
  for (const c of loadGolden<[string | string[]], string[]>("credited_authors").cases)
    it(c.id, () => expect(creditedAuthors(...c.args)).toEqual(c.expected));
});
