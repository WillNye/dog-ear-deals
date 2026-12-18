// @vitest-environment node
import { describe, expect, it } from "vitest";
import { defaultExportName, diffExports, parseExport } from "./exports";
import type { BookKey, ParsedExport, ParseExportResult } from "../types";

function parsed(r: ParseExportResult): ParsedExport {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}`);
  return r.parsed;
}

const GR_HEADER = "Book Id,Title,Author,Additional Authors,Bookshelves";

describe("parseExport", () => {
  it("storygraph", () => {
    const csv = [
      "Title,Authors,Contributors,ISBN/UID,Format,Read Status",
      '"Dune: Messiah","Frank Herbert",,9780000000001,paperback,to-read',
      '"Quiet Harbor","Mara Velt",,9780000000002,ebook,read',
    ].join("\n");
    const p = parsed(parseExport(csv));
    expect(p.kind).toBe("storygraph");
    expect(p.headers).toEqual(["Title", "Authors", "Contributors", "ISBN/UID", "Format", "Read Status"]);
    expect(p.toRead).toEqual([{ title: "Dune", authors: "Frank Herbert" }]);
    expect(p.notToRead).toEqual([{ title: "Quiet Harbor", authors: "Mara Velt" }]);
    expect(p.totalRows).toBe(2);
    expect(p.skippedRows).toBe(0);
  });

  describe("goodreads", () => {
    it("reads shelves, additional authors and series suffixes", () => {
      const csv = [
        GR_HEADER,
        '1,"Lantern Field",Ann Lee,Bo Li,"favorites, to-read"',
        "2,Stone Year,Cy Park,,read",
        '3,"Dune (Dune Chronicles, #1)",Frank Herbert,,to-read',
        '4,"The Long\nWay: A Novel",Dee Moss,,to-read',
      ].join("\n");
      const p = parsed(parseExport(csv));
      expect(p.kind).toBe("goodreads");
      expect(p.toRead).toEqual([
        { title: "Lantern Field", authors: "Ann Lee, Bo Li" },
        { title: "Dune", authors: "Frank Herbert" },
        { title: "The Long\nWay", authors: "Dee Moss" },
      ]);
      expect(p.notToRead).toEqual([{ title: "Stone Year", authors: "Cy Park" }]);
      expect(p.totalRows).toBe(4);
    });

    it("falls back to Author when Authors is present but empty", () => {
      const csv = "Title,Authors,Author,Bookshelves\nMoth Hour,,Eli Ward,to-read\nOwl Tide,Fay Rho,Gus Lin,to-read\n";
      const p = parsed(parseExport(csv));
      expect(p.kind).toBe("goodreads");
      expect(p.toRead).toEqual([
        { title: "Moth Hour", authors: "Eli Ward" },
        { title: "Owl Tide", authors: "Fay Rho" },
      ]);
    });

    it("treats a short row with no Bookshelves value as not to-read", () => {
      const p = parsed(parseExport(`${GR_HEADER}\n1,Pale Shore,Hal Oro\n`));
      expect(p.toRead).toEqual([]);
      expect(p.notToRead).toEqual([{ title: "Pale Shore", authors: "Hal Oro" }]);
    });
  });

  describe("hardcover", () => {
    it("keeps Want to Read, None and a missing Status", () => {
      const csv = [
        "Title,Author,ISBN,Status",
        "Book One,Ivy Ash,1,Want to Read",
        "Book Two,Jon Bay,2,None",
        "Book Three,Kai Cole,3,",
        "Book Four,Lu Dale,4,Read",
        "Book Five,Mo Eck,5",
      ].join("\r\n");
      const p = parsed(parseExport(csv));
      expect(p.kind).toBe("hardcover");
      expect(p.toRead).toEqual([
        { title: "Book One", authors: "Ivy Ash" },
        { title: "Book Two", authors: "Jon Bay" },
        { title: "Book Five", authors: "Mo Eck" },
      ]);
      expect(p.notToRead).toEqual([
        { title: "Book Three", authors: "Kai Cole" },
        { title: "Book Four", authors: "Lu Dale" },
      ]);
    });
  });

  it("custom without status", () => {
    const p = parsed(parseExport("Title,Author,Notes\nAmber Gate,Nia Fox,x\nBlue Kiln,Oli Gray,\n"));
    expect(p.kind).toBe("custom");
    expect(p.toRead).toEqual([
      { title: "Amber Gate", authors: "Nia Fox" },
      { title: "Blue Kiln", authors: "Oli Gray" },
    ]);
    expect(p.notToRead).toEqual([]);
  });

  it("custom with Read Status uses it", () => {
    const p = parsed(parseExport("Title,Authors,Read Status\nAmber Gate,Nia Fox,to-read\nBlue Kiln,Oli Gray,To-Read\n"));
    expect(p.kind).toBe("custom");
    expect(p.toRead).toEqual([{ title: "Amber Gate", authors: "Nia Fox" }]);
    expect(p.notToRead).toEqual([{ title: "Blue Kiln", authors: "Oli Gray" }]);
  });

  describe("dedupe", () => {
    it("keeps the first of rows with the same match key", () => {
      const p = parsed(parseExport('Title,Author\nDune,Frank Herbert\n"Dune: Messiah",Frank  Herbert\n'));
      expect(p.toRead).toEqual([{ title: "Dune", authors: "Frank Herbert" }]);
      expect(p.totalRows).toBe(2);
    });

    it("a book read in one row and to-read in another is only to-read", () => {
      const csv = [GR_HEADER, "1,Dune,Frank Herbert,,read", "2,Dune,Frank Herbert,,read", "3,Dune,Frank Herbert,,to-read"]
        .join("\n");
      const p = parsed(parseExport(csv));
      expect(p.toRead).toEqual([{ title: "Dune", authors: "Frank Herbert" }]);
      expect(p.notToRead).toEqual([]);
    });

    it("dedupes notToRead", () => {
      const p = parsed(parseExport(`${GR_HEADER}\n1,Dune,Frank Herbert,,read\n2,Dune: X,Frank  Herbert,,read\n`));
      expect(p.notToRead).toEqual([{ title: "Dune", authors: "Frank Herbert" }]);
    });
  });

  it("skips rows with no usable title or author", () => {
    const csv = [
      GR_HEADER,
      "1,(Untitled),Pia Hart,,to-read",
      '2,": A Novel",Quin Ives,,read',
      "3,Rain Atlas,,,to-read",
      "4,Salt Road,Rex Jay,,to-read",
      "5,Tin Crown,Sol Kim,,to-read",
    ].join("\n");
    const p = parsed(parseExport(csv));
    expect(p.skippedRows).toBe(3);
    expect(p.toRead).toEqual([
      { title: "Salt Road", authors: "Rex Jay" },
      { title: "Tin Crown", authors: "Sol Kim" },
    ]);
    expect(p.notToRead).toEqual([]);
    expect(p.totalRows).toBe(5);
  });

  it("skips whitespace-only authors and a missing Author column cell", () => {
    const p = parsed(parseExport("Title,Authors\nA Book,   \nB Book\nC Book,Uma Lo\n"));
    expect(p.skippedRows).toBe(2);
    expect(p.toRead).toEqual([{ title: "C Book", authors: "Uma Lo" }]);
  });

  it("keeps authors untrimmed", () => {
    const p = parsed(parseExport('Title,Author\nA Book," Uma Lo "\n'));
    expect(p.toRead).toEqual([{ title: "A Book", authors: " Uma Lo " }]);
  });

  it("totalRows excludes blank lines, and leading blank lines are skipped", () => {
    const p = parsed(parseExport("\n\r\nTitle,Author\n\nA Book,Uma Lo\n\n\nB Book,Vic Ma\n\n"));
    expect(p.headers).toEqual(["Title", "Author"]);
    expect(p.totalRows).toBe(2);
    expect(p.toRead).toHaveLength(2);
  });

  it("a BOM before the Title header is dropped (deliberate divergence from Python)", () => {
    expect(parsed(parseExport("\uFEFFTitle,Author\nA Book,Uma Lo\n")).toRead).toEqual([{ title: "A Book", authors: "Uma Lo" }]);
  });

  it("a non-empty Authors column wins over Author plus Additional Authors", () => {
    const p = parsed(parseExport("Title,Authors,Author,Additional Authors\nA,Ann Lee,Zed,Bo Li\nB,,Zed,Bo Li\n"));
    expect(p.toRead.map((b) => b.authors)).toEqual(["Ann Lee", "Zed, Bo Li"]);
  });

  it("a later duplicate header wins", () => {
    const p = parsed(parseExport("Title,Author,Title\nWrong,Wil Na,Right\n"));
    expect(p.toRead).toEqual([{ title: "Right", authors: "Wil Na" }]);
  });

  describe("errors", () => {
    it.each(["", "Title,Author\n", "\n\n", "Title,Author\n\n\r\n"])("%j is empty", (t) =>
      expect(parseExport(t)).toEqual({ ok: false, error: "empty" }));
    it("missing both columns", () =>
      expect(parseExport("Name,Writer\nx,y")).toEqual({ ok: false, error: "missing_columns", missingColumns: ["Title", "Author"] }));
    it("missing Author", () =>
      expect(parseExport("Title\nx")).toEqual({ ok: false, error: "missing_columns", missingColumns: ["Author"] }));
    it("missing Title", () =>
      expect(parseExport("Authors\nx")).toEqual({ ok: false, error: "missing_columns", missingColumns: ["Title"] }));
    it("binary is not_csv", () => expect(parseExport("PK\u0003\u0004\u0000")).toEqual({ ok: false, error: "not_csv" }));
    it.each([
      'Title,Author\nA Book,Uma Lo\n"Open quote,Vic Ma\nB Book,Wu Li\nC Book,Xi Yo\n',
      'Title,Author\r\nA Book,Uma Lo\r\nB Book,"Vic Ma\r\nC Book,Wu Li',
      '"Title,Author\nA Book,Uma Lo\n',
    ])("an unterminated quote that swallows later lines is an error: %j", (t) =>
      expect(parseExport(t)).toEqual({ ok: false, error: "unterminated_quote" }));
    it.each(['Title,Author\nA Book,"Uma Lo', 'Title,Author\r\nA Book,"Uma Lo\r\n', 'Title,Author\nA Book,"Uma Lo\n\n'])(
      "a quote left open in the last line swallows nothing and is kept, as in Python: %j", (t) =>
        expect(parsed(parseExport(t)).toRead).toEqual([{ title: "A Book", authors: expect.stringMatching(/^Uma Lo[\r\n]*$/) }]));
  });

  // Deliberate divergence from the desktop app, which read only commas and exact header names.
  describe("spreadsheet delimiters and padded headers", () => {
    it("reads a European Excel file saved with semicolons", () => {
      const t = "\uFEFFBook Id;Title;Author;Additional Authors;Average Rating;Bookshelves\r\n" +
        "1;Dune;Frank Herbert;;4,25;to-read\r\n" +
        '2;"Sordello; on the Shore";Robert Browning;"Aylmer Maude, translator";3,9;read\r\n' +
        "3;Les Misérables (Folio, #1);Victor Hugo;;4,2;favorites, to-read\r\n";
      const p = parsed(parseExport(t));
      expect(p.kind).toBe("goodreads");
      expect(p.headers).toEqual(["Book Id", "Title", "Author", "Additional Authors", "Average Rating", "Bookshelves"]);
      expect(p.toRead).toEqual([
        { title: "Dune", authors: "Frank Herbert" },
        { title: "Les Misérables", authors: "Victor Hugo" },
      ]);
      expect(p.notToRead).toEqual([{ title: "Sordello; on the Shore", authors: "Robert Browning, Aylmer Maude, translator" }]);
    });
    it("reads a tab-separated file", () => {
      const p = parsed(parseExport("Title\tAuthors\nDune\tFrank Herbert\n"));
      expect(p.kind).toBe("custom");
      expect(p.toRead).toEqual([{ title: "Dune", authors: "Frank Herbert" }]);
    });
    it("keeps commas when the header has one outside quotes", () =>
      expect(parseExport("Title;Author,Notes\nA;B,x\n")).toEqual({
        ok: false, error: "missing_columns", missingColumns: ["Title", "Author"],
      }));
    it("trims whitespace around header names", () => {
      const p = parsed(parseExport(" Title , Author\u00a0\nA Book, Uma Lo\n"));
      expect(p.headers).toEqual(["Title", "Author"]);
      expect(p.toRead).toEqual([{ title: "A Book", authors: " Uma Lo" }]);
    });
    it("a semicolon file with only a header is empty", () =>
      expect(parseExport("Title;Author\r\n")).toEqual({ ok: false, error: "empty" }));
  });

  it("a resaved export yields the same books as the original", () => {
    const rows = [
      GR_HEADER,
      '1,"Dune (Dune Chronicles, #1)",Frank Herbert,,to-read',
      '2,"Sordello, on ""the"" Shore",Robert Browning,"Aylmer Maude, translator","favorites, to-read"',
      "3,Stone Year,Cy Park,,read",
      "4,(Untitled),Pia Hart,,to-read",
    ];
    const original = parsed(parseExport(rows.join("\n") + "\n"));
    const resaved = parsed(parseExport("﻿" + rows.join("\r\n") + "\r\n\r\n\r\n"));
    expect(resaved.toRead).toEqual(original.toRead);
    expect(resaved.notToRead).toEqual(original.notToRead);
    expect(resaved.totalRows).toBe(original.totalRows);
    expect(resaved.skippedRows).toBe(original.skippedRows);
    expect(original.toRead).toHaveLength(2);
    expect(original.skippedRows).toBe(1);
  });
});

describe("diffExports", () => {
  it("counts added, unchanged, removed as read and removed otherwise", () => {
    const A: BookKey = { title: "Dune", authors: "Frank Herbert" };
    const B: BookKey = { title: "Stone Year", authors: "Cy Park" };
    const C: BookKey = { title: "Salt Road", authors: "Rex Jay" };
    const D: BookKey = { title: "Tin Crown", authors: "Sol Kim" };
    const E: BookKey = { title: "Owl Tide", authors: "Fay Rho" };
    const next: ParsedExport = {
      kind: "goodreads", headers: [], totalRows: 3, skippedRows: 0,
      toRead: [{ title: "Dune", authors: "Frank  Herbert" }, E], notToRead: [B],
    };
    expect(diffExports([A, B, C, D], next)).toEqual({ added: 1, unchanged: 1, removedAsRead: 1, removedOther: 2 });
  });
});

describe("defaultExportName", () => {
  it.each([
    ["goodreads", [], "Goodreads"],
    ["goodreads", ["Goodreads"], "Goodreads · 2"],
    ["goodreads", ["Goodreads", "Goodreads · 2"], "Goodreads · 3"],
    ["custom", [], "Spreadsheet"],
    ["storygraph", ["StoryGraph · 2"], "StoryGraph"],
    ["hardcover", ["hardcover"], "Hardcover"],
  ] as const)("defaultExportName(%j, %j) = %j", (kind, taken, name) => expect(defaultExportName(kind, taken)).toBe(name));
});
