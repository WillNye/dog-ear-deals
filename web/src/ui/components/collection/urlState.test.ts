import { describe, expect, it } from "vitest";
import { filterKey, readCollectionParams, withFilters, withPage, withSize, withView } from "./urlState";

const qs = (s: string) => new URLSearchParams(s);

describe("collection URL state", () => {
  it("reads page, size and view with defaults", () => {
    expect(readCollectionParams(qs(""))).toEqual({ page: 1, size: 48, view: "grid" });
    expect(readCollectionParams(qs("page=3&size=24&view=list"))).toEqual({ page: 3, size: 24, view: "list" });
    expect(readCollectionParams(qs("view=bogus"), "list").view).toBe("list");
  });

  it("drops defaults from the URL", () => {
    expect(withPage(qs("q=salt&page=3"), 1).toString()).toBe("q=salt");
    expect(withPage(qs("q=salt"), 4).toString()).toBe("q=salt&page=4");
    expect(withView(qs("view=list"), "grid").toString()).toBe("");
    expect(withView(qs(""), "list").toString()).toBe("view=list");
  });

  it("keeps the first visible item when the page size changes", () => {
    // Page 3 of 48 starts at item 97; with 24 per page that is page 5.
    const next = withSize(qs("page=3"), 24);
    expect(next.get("page")).toBe("5");
    expect(next.get("size")).toBe("24");
    // Back to the default size: item 97 is on page 3 of 48, and size=48 is dropped.
    const back = withSize(next, 48);
    expect(back.get("page")).toBe("3");
    expect(back.has("size")).toBe(false);
  });

  it("resets to page 1 whenever a filter, sort or search changes", () => {
    const next = withFilters(qs("format=ebook&page=4&size=96&view=list"), { format: "audiobook", sort: "discount" });
    expect(next.has("page")).toBe(false);
    expect(next.get("format")).toBe("audiobook");
    expect(next.get("sort")).toBe("discount");
    expect(next.get("size")).toBe("96");
    expect(next.get("view")).toBe("list");
  });

  it("removes empty filters and writes arrays as repeated params", () => {
    const next = withFilters(qs("q=salt&origin=a&page=2"), { q: "", origin: ["sg", "gr"], muted: null });
    expect(next.has("q")).toBe(false);
    expect(next.getAll("origin")).toEqual(["sg", "gr"]);
    expect(next.has("page")).toBe(false);
  });

  it("derives a stable filter key that ignores page, size and view", () => {
    expect(filterKey(qs("b=2&a=1&page=3&size=24&view=list"))).toBe("a=1&b=2");
    expect(filterKey(qs("a=1&b=2"))).toBe(filterKey(qs("b=2&a=1&page=9")));
    expect(filterKey(qs("a=1"))).not.toBe(filterKey(qs("a=2")));
  });
});
