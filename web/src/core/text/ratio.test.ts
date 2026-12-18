// @vitest-environment node
import { describe, expect, it } from "vitest";
import { closeTo } from "../testing/golden";
import { indelDistance, isMatchingAuthors, levenshteinRatio } from "./ratio";

describe("indelDistance", () => {
  it.each([["", "", 0], ["abc", "", 3], ["abc", "abc", 0], ["abc", "axc", 2], ["kitten", "sitting", 5], ["😀a", "😀", 1]] as const)("(%j, %j) = %d",
    (a, b, d) => expect(indelDistance(a, b)).toBe(d));
});
describe("levenshteinRatio", () => {
  it.each([["lewenstein","levenshtein",0.8571428571428572],["abcde","abcdf",0.8],["","",1],["a","",0],
    ["夏目","夏",0.6666666666666667],["robertbrowning","browningrobert",0.5714285714285714],["😀a","😀",2/3]])("(%j, %j) = %d",
    (a, b, r) => expect(closeTo(levenshteinRatio(a, b), r)).toBe(true));
});
describe("isMatchingAuthors", () => {
  it("rejects a pair at exactly 0.8 (rapidfuzz cutoff arithmetic)", () => expect(isMatchingAuthors(["abcde"],["abcdf"])).toBe(false));
  it.each([[["abcdefghijk"],["abcdefghijx"],true],[[""],[""],true],[[],["x"],false],[["robertbrowning"],["robertbrownin"],true]])("%j ~ %j = %s",
    (a, b, r) => expect(isMatchingAuthors(a, b)).toBe(r));
});
