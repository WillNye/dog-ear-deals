import { describe, expect, it } from "vitest";
import { detectExportKind, diffExports, parseCsv, parseExport } from "./csv";
import { sampleExportFile } from "./world";

describe("parseCsv", () => {
  it("handles quotes, escaped quotes, embedded newlines, CRLF and a BOM", () => {
    const text = '﻿Title,Author\r\n"Salt, and Static","J. R. ""Jay"" Whitlock"\r\n"Two\nLines",Ana\n\n';
    expect(parseCsv(text)).toEqual([["Title", "Author"], ["Salt, and Static", 'J. R. "Jay" Whitlock'], ["Two\nLines", "Ana"]]);
  });
});

describe("export detection", () => {
  it("detects StoryGraph, Goodreads, Hardcover and custom files from their headers", () => {
    const kinds = (["storygraph", "goodreads", "hardcover", "custom"] as const).map((name) => {
      const r = parseExport(sampleExportFile(name).text);
      return r.ok ? r.parsed.kind : r.error;
    });
    expect(kinds).toEqual(["storygraph", "goodreads", "hardcover", "custom"]);
    expect(detectExportKind(["Title", "Authors", "Read Status"])).toBe("storygraph");
    expect(detectExportKind(["Title", "Author", "Bookshelves"])).toBe("goodreads");
    expect(detectExportKind(["Title", "Author", "Status"])).toBe("hardcover");
    expect(detectExportKind(["title", "author", "notes"])).toBe("custom");
    expect(detectExportKind(["Name", "Writer"])).toBeNull();
  });

  it("keeps only to-read rows, dedupes them and normalizes titles", () => {
    const sg = parseExport(sampleExportFile("storygraph").text);
    const gr = parseExport(sampleExportFile("goodreads").text);
    const hc = parseExport(sampleExportFile("hardcover").text);
    if (!sg.ok || !gr.ok || !hc.ok) throw new Error("parse failed");
    expect(sg.parsed.toRead).toHaveLength(142);
    expect(sg.parsed.totalRows).toBe(318);
    expect(gr.parsed.toRead).toHaveLength(87);
    expect(hc.parsed.toRead).toHaveLength(20);
    // Goodreads series suffixes "(Saltmarsh, #2)" and StoryGraph subtitles ": A Novel" are stripped.
    expect([...sg.parsed.toRead, ...gr.parsed.toRead].some((b) => /[:(]/.test(b.title))).toBe(false);
    const dup = parseExport("Title,Author\nA Book,Ann Lee\nA Book,Ann Lee\n,No Title\n");
    expect(dup.ok && dup.parsed.toRead.length).toBe(1);
    expect(dup.ok && dup.parsed.skippedRows).toBe(1);
  });

  it("joins Goodreads additional authors", () => {
    const r = parseExport('Title,Author,Additional Authors,Exclusive Shelf\nSmall Rooms,Felix Hartmann,"Yuki Tanabe, Ines Okonkwo",to-read\n');
    expect(r.ok && r.parsed.toRead[0]).toEqual({ title: "Small Rooms", authors: "Felix Hartmann, Yuki Tanabe, Ines Okonkwo" });
  });

  it("reports empty files, non-CSV files and missing columns", () => {
    expect(parseExport("   ")).toEqual({ ok: false, error: "empty" });
    expect(parseExport("Title,Author\n")).toEqual({ ok: false, error: "empty" });
    expect(parseExport("%PDF-1.7 binary")).toEqual({ ok: false, error: "not_csv" });
    expect(parseExport('{"books": []}')).toEqual({ ok: false, error: "not_csv" });
    expect(parseExport("Name,Writer\nA,B\n")).toEqual({ ok: false, error: "missing_columns", missingColumns: ["Title", "Author"] });
    expect(parseExport("Title,Pages\nA,100\n")).toEqual({ ok: false, error: "missing_columns", missingColumns: ["Author"] });
  });

  it("diffs a newer file against the old to-read list", () => {
    const old = parseExport(sampleExportFile("storygraph").text);
    const next = parseExport(sampleExportFile("storygraph-newer").text);
    if (!old.ok || !next.ok) throw new Error("parse failed");
    expect(diffExports(old.parsed.toRead, next.parsed)).toEqual({ added: 12, removedAsRead: 5, removedOther: 0, unchanged: 137 });
  });
});
