/**
 * A tiny reading-app export parser for the sample engine. It follows the contract's parseExport rules closely
 * enough for the screens: RFC 4180 CSV, kind detection from the headers, to-read filtering, in-file dedupe.
 */
import { EXPORT_KIND_LABEL } from "../../../core";
import type { BookKey, ExportDiff, LibraryExportKind, ParseExportResult, ParsedExport } from "../../../engine/api";
import { matchKey, normalizeTitle } from "./text";

/** RFC 4180: quoted fields (with commas, newlines and "" escapes), CRLF or LF, an optional BOM. Blank lines are dropped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') {
      quoted = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

const lower = (headers: readonly string[]) => headers.map((h) => h.trim().toLowerCase());

/** null when there is no Title column or no Author(s) column. */
export function detectExportKind(headers: readonly string[]): LibraryExportKind | null {
  const h = new Set(lower(headers));
  if (!h.has("title") || !(h.has("author") || h.has("authors"))) return null;
  if (h.has("read status")) return "storygraph";
  if (h.has("exclusive shelf") || h.has("bookshelves")) return "goodreads";
  if (h.has("status") || [...h].some((x) => x.includes("hardcover"))) return "hardcover";
  return "custom";
}

export function parseExport(text: string): ParseExportResult {
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (!trimmed) return { ok: false, error: "empty" };
  if (trimmed.includes("\u0000") || /^(%PDF|PK|\{|\[|<)/.test(trimmed)) return { ok: false, error: "not_csv" };
  const rows = parseCsv(text);
  const headers = rows[0].map((h) => h.trim());
  if (headers.length < 2 && !/^(title|authors?)$/i.test(headers[0] ?? "")) return { ok: false, error: "not_csv" };
  const kind = detectExportKind(headers);
  const cols = lower(headers);
  if (!kind) {
    const missingColumns: string[] = [];
    if (!cols.includes("title")) missingColumns.push("Title");
    if (!cols.includes("author") && !cols.includes("authors")) missingColumns.push("Author");
    return { ok: false, error: "missing_columns", missingColumns };
  }
  const data = rows.slice(1);
  if (data.length === 0) return { ok: false, error: "empty" };

  const col = (name: string) => cols.indexOf(name);
  const titleCol = col("title");
  const authorCol = col("author");
  const authorsCol = col("authors");
  const extraAuthorsCol = col("additional authors");
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "").trim() : "");

  const authorsOf = (r: string[]): string => {
    if (kind === "storygraph") return cell(r, authorsCol >= 0 ? authorsCol : authorCol);
    if (kind === "goodreads") {
      const extra = cell(r, extraAuthorsCol);
      const main = cell(r, authorCol >= 0 ? authorCol : authorsCol);
      return extra && main ? `${main}, ${extra}` : main;
    }
    return cell(r, authorCol >= 0 ? authorCol : authorsCol);
  };
  const isToRead = (r: string[]): boolean => {
    switch (kind) {
      case "storygraph":
        return cell(r, col("read status")).toLowerCase() === "to-read";
      case "goodreads": {
        const shelf = col("exclusive shelf");
        if (shelf >= 0) return cell(r, shelf).toLowerCase() === "to-read";
        return cell(r, col("bookshelves")).toLowerCase().split(/[,\s]+/).includes("to-read");
      }
      case "hardcover": {
        const status = cell(r, col("status")).toLowerCase();
        return status === "" || status === "none" || status === "want to read" || status === "want-to-read";
      }
      default:
        return true;
    }
  };

  const toRead: BookKey[] = [];
  const notToRead: BookKey[] = [];
  const seenToRead = new Set<string>();
  const seenOther = new Set<string>();
  let skippedRows = 0;
  for (const r of data) {
    const title = normalizeTitle(cell(r, titleCol));
    const authors = authorsOf(r);
    if (!title || !authors) {
      skippedRows++;
      continue;
    }
    const book = { title, authors };
    const key = matchKey(book);
    if (isToRead(r)) {
      if (!seenToRead.has(key)) {
        seenToRead.add(key);
        toRead.push(book);
      }
    } else if (!seenOther.has(key)) {
      seenOther.add(key);
      notToRead.push(book);
    }
  }
  const parsed: ParsedExport = { kind, headers, totalRows: data.length, toRead, notToRead, skippedRows };
  return { ok: true, parsed };
}

export function diffExports(previous: readonly BookKey[], next: ParsedExport): ExportDiff {
  const prev = new Set(previous.map(matchKey));
  const nextToRead = new Set(next.toRead.map(matchKey));
  const nextOther = new Set(next.notToRead.map(matchKey));
  let added = 0;
  let unchanged = 0;
  let removedAsRead = 0;
  let removedOther = 0;
  for (const k of nextToRead) if (!prev.has(k)) added++;
  for (const k of prev) {
    if (nextToRead.has(k)) unchanged++;
    else if (nextOther.has(k)) removedAsRead++;
    else removedOther++;
  }
  return { added, removedAsRead, removedOther, unchanged };
}

/** "Goodreads", then "Goodreads · 3" when two Goodreads lists exist already (as in the mockups). */
export function defaultExportName(kind: LibraryExportKind, taken: readonly string[], sameKindCount: number): string {
  const base = EXPORT_KIND_LABEL[kind];
  if (!taken.includes(base)) return base;
  for (let n = Math.max(2, sameKindCount + 1); ; n++) {
    const name = `${base} · ${n}`;
    if (!taken.includes(name)) return name;
  }
}
