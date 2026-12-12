import { describe, expect, it } from "vitest";
import {
  clampPage,
  pageCount,
  pageForOffset,
  pageOffset,
  pageTokens,
  parsePage,
  parseSize,
  shownRange,
  showingText,
} from "./pageMath";

describe("page math", () => {
  it("counts pages, with at least one page for an empty collection", () => {
    expect(pageCount(252, 48)).toBe(6);
    expect(pageCount(240, 48)).toBe(5);
    expect(pageCount(1240, 24)).toBe(52);
    expect(pageCount(0, 48)).toBe(1);
  });

  it("clamps pages into range", () => {
    expect(clampPage(0, 252, 48)).toBe(1);
    expect(clampPage(9, 252, 48)).toBe(6);
    expect(clampPage(3.7, 252, 48)).toBe(3);
  });

  it("maps pages to offsets and back", () => {
    expect(pageOffset(1, 48)).toBe(0);
    expect(pageOffset(3, 48)).toBe(96);
    expect(pageForOffset(96, 24)).toBe(5);
    expect(pageForOffset(95, 96)).toBe(1);
  });

  it("describes the shown range", () => {
    expect(shownRange(1, 48, 252)).toEqual({ from: 1, to: 48, total: 252 });
    expect(shownRange(6, 48, 252)).toEqual({ from: 241, to: 252, total: 252 });
    expect(shownRange(1, 48, 0)).toEqual({ from: 0, to: 0, total: 0 });
    expect(showingText(1, 48, 252)).toBe("Showing 1–48 of 252");
    expect(showingText(2, 96, 1240)).toBe("Showing 97–192 of 1,240");
    expect(showingText(1, 48, 0)).toBe("Showing 0 of 0");
  });

  it("lists every page when there are few", () => {
    expect(pageTokens(1, 1)).toEqual([1]);
    expect(pageTokens(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("uses ellipses only where they hide two or more pages, with a constant length", () => {
    expect(pageTokens(1, 52)).toEqual([1, 2, 3, 4, 5, "end-ellipsis", 52]);
    expect(pageTokens(4, 52)).toEqual([1, 2, 3, 4, 5, "end-ellipsis", 52]);
    expect(pageTokens(5, 52)).toEqual([1, "start-ellipsis", 4, 5, 6, "end-ellipsis", 52]);
    expect(pageTokens(48, 52)).toEqual([1, "start-ellipsis", 47, 48, 49, "end-ellipsis", 52]);
    expect(pageTokens(49, 52)).toEqual([1, "start-ellipsis", 48, 49, 50, 51, 52]);
    expect(pageTokens(52, 52)).toEqual([1, "start-ellipsis", 48, 49, 50, 51, 52]);
    for (let p = 1; p <= 52; p++) expect(pageTokens(p, 52)).toHaveLength(7);
  });

  it("parses URL values defensively", () => {
    expect(parsePage(null)).toBe(1);
    expect(parsePage("3")).toBe(3);
    expect(parsePage("-2")).toBe(1);
    expect(parsePage("2.5")).toBe(1);
    expect(parsePage("abc")).toBe(1);
    expect(parseSize(null)).toBe(48);
    expect(parseSize("24")).toBe(24);
    expect(parseSize("96")).toBe(96);
    expect(parseSize("50")).toBe(48);
  });
});
