// @vitest-environment node
import { describe, expect, it } from "vitest";
import { detectExportKind, parseCsv } from "./parse";

// Expected rows were produced by Python's csv.reader (excel dialect, strict=False, newline='').
describe("parseCsv", () => {
  it.each([
    ["a,b\n1,2", [["a","b"],["1","2"]]], ['"a""b",c\r\n', [['a"b',"c"]]], ['"ab"cd,e\n', [["abcd","e"]]],
    ['ab"c,d\n', [['ab"c',"d"]]], [' "a",b\n', [[' "a"',"b"]]], ["a,b\n\n1,2\n", [["a","b"],[],["1","2"]]],
    ["a,b\n,\n", [["a","b"],["",""]]], ['"multi\nline",x\n', [["multi\nline","x"]]],
    ['"unterminated\nfield', [["unterminated\nfield"]]], ["a\rb\rc", [["a"],["b"],["c"]]],
    ["a,b\r\n1,2\r\n", [["a","b"],["1","2"]]], ['"a\r\nb",c', [["a\r\nb","c"]]], ["", []],
  ])("parseCsv(%j)", (t, rows) => expect(parseCsv(t)).toEqual(rows));
  it("drops a leading BOM", () => expect(parseCsv("﻿Title,Author\n")).toEqual([["Title","Author"]]));
  it("parses a spreadsheet-resaved Goodreads export", () => {
    const t = '﻿Book Id,Title,Author,Additional Authors,Bookshelves\r\n1,"Dune: Messiah\r\n(Book 2)",Frank Herbert,,to-read\r\n\r\n2,"Sordello, on ""the"" Shore",Robert Browning,"Aylmer Maude, translator","favorites, to-read"\r\n\r\n3,"Open quote,X,,read';
    expect(parseCsv(t)).toEqual([["Book Id","Title","Author","Additional Authors","Bookshelves"],
      ["1","Dune: Messiah\r\n(Book 2)","Frank Herbert","","to-read"],[],
      ["2",'Sordello, on "the" Shore',"Robert Browning","Aylmer Maude, translator","favorites, to-read"],[],
      ["3","Open quote,X,,read"]]);
  });
  it.each([
    ['"ab"', [["ab"]]], ['""', [[""]]], ['a,"b"x"y",c\r\n\r\n', [["a",'bx"y"',"c"],[]]],
    ['"a"""\n"', [['a"'],[""]]], ["\r\n\r\na", [[],[],["a"]]],
  ])("matches Python on edge case %j", (t, rows) => expect(parseCsv(t)).toEqual(rows));
  it("keeps a BOM that is not leading", () => expect(parseCsv("a,\uFEFFb")).toEqual([["a","\uFEFFb"]]));
});

describe("detectExportKind", () => {
  it.each([
    [["Title","Authors","Contributors","ISBN/UID","Format","Read Status","Date Added"], "storygraph"],
    [["Book Id","Title","Author","Author l-f","Additional Authors","ISBN","ISBN13","My Rating","Bookshelves","Exclusive Shelf"], "goodreads"],
    [["Title","Author","ISBN","Status","Date Added"], "hardcover"],
    [["Title","Authors","Read Status"], "custom"], [["Title","Authors"], "custom"], [["Title","Author"], "custom"],
    [["Name","Writer"], null], [["Title"], null],
    [["Title","Authors","Read Status","Moods"], "storygraph"], [["Title","Author","Read Status","Pace"], "custom"],
    [["Title","Author","Status","Read Status"], "custom"], [["Title","Authors","Status"], "custom"],
    [["Title","Authors","Bookshelves","Read Status","ISBN/UID"], "goodreads"],
    [["title","author"], null], [["Title","authors"], null], [["Title ","Author"], null],
  ])("detectExportKind(%j) = %s", (h, k) => expect(detectExportKind(h)).toBe(k));
});
