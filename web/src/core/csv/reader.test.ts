// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readCsv, sniffDelimiter } from "./reader";

describe("readCsv", () => {
  it("reads with a semicolon or tab delimiter, keeping commas in cells", () => {
    expect(readCsv("Title;Rating\nDune;4,5\n", ";").rows).toEqual([["Title", "Rating"], ["Dune", "4,5"]]);
    expect(readCsv("Title\tAuthor\r\nDune\tFrank Herbert", "\t").rows).toEqual([["Title", "Author"], ["Dune", "Frank Herbert"]]);
  });
  it("quotes protect the delimiter", () =>
    expect(readCsv('"Sordello; on ""the"" Shore";Robert Browning\n', ";").rows).toEqual([['Sordello; on "the" Shore', "Robert Browning"]]));
  it("reports a file that ends inside a quoted field", () => {
    expect(readCsv('a,b\n"unterminated\nfield', ",")).toEqual({ rows: [["a", "b"], ["unterminated\nfield"]], eofInQuotes: true });
    expect(readCsv('a,"b\n', ",").eofInQuotes).toBe(true);
    expect(readCsv('a,"b"\n', ",").eofInQuotes).toBe(false);
    expect(readCsv('a,"b""', ",").eofInQuotes).toBe(true);
    expect(readCsv('a,"b"""', ",").eofInQuotes).toBe(false);
    expect(readCsv("", ",").eofInQuotes).toBe(false);
  });
});

describe("sniffDelimiter", () => {
  it.each([
    ["Title,Author\nA;B", ","],
    ["Title;Author\nA,B", ";"],
    ["Title\tAuthor\nA,B", "\t"],
    ["﻿\r\n\r\nTitle;Author;Notes", ";"],
    ['"Title, with comma";Author', ";"],
    ["Title;Author,Notes", ","],
    ["Title;Author;Shelf\tX", ";"],
    ["Title\tAuthor\tShelf;X", "\t"],
    ["Title", ","],
    ["", ","],
    ["\n\n", ","],
  ])("%j uses %j", (text, delimiter) => expect(sniffDelimiter(text)).toBe(delimiter));
});
