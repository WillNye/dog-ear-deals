// @vitest-environment node
import { expect, it } from "vitest";
import { matchesSearch, searchTerms, searchText } from "./search";

it("folds title and authors", () => expect(searchText({ title: "Les Années de misère", authors: "Émile Zola" }))
  .toBe("les annees de misere emile zola"));
it("terms", () => {
  expect(searchTerms("  ÉMILE  ZOLA ")).toEqual(["emile", "zola"]);
  expect(searchTerms("dune dune")).toEqual(["dune"]);
  expect(searchTerms("  ")).toEqual([]);
  expect(searchTerms("O'Brien")).toEqual(["o", "brien"]);
});
it("every term must be a substring", () => {
  const t = searchText({ title: "Moby Dick", authors: "Robert Browning" });
  expect(matchesSearch(t, searchTerms("brown dick"))).toBe(true);
  expect(matchesSearch(t, searchTerms("browning sordello"))).toBe(false);
  expect(matchesSearch(t, [])).toBe(true);
});
it("CJK queries match transliterated titles", () =>
  expect(matchesSearch(searchText({ title: "夏目漱石", authors: "X" }), searchTerms("夏目"))).toBe(true));
