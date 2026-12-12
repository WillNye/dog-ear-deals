import { EXPORT_KIND_LABEL, type LibraryExportKind } from "../codes";
import { matchKey } from "../match";
import { normalizeTitle, pyStrip } from "../text/normalize";
import type { BookKey, ExportDiff, ParseExportResult, ParsedExport } from "../types";
import { detectExportKind } from "./parse";
import { readCsv, sniffDelimiter } from "./reader";

/** A data row keyed by header name, as `csv.DictReader` builds it: a later duplicate header wins, a short row gives `undefined`. */
type Row = Map<string, string | undefined>;

/** `tracked_books.is_tbr_book`: the first status column present decides. */
function isToRead(headers: ReadonlySet<string>, row: Row): boolean {
  if (headers.has("Read Status")) return row.get("Read Status") === "to-read";
  if (headers.has("Bookshelves")) return row.get("Bookshelves")?.includes("to-read") ?? false; // Decision 3: short row
  if (headers.has("Status")) {
    const status = row.get("Status");
    return status === undefined || status === "None" || status === "Want to Read";
  }
  return true;
}

/** `tracked_books.get_book_authors`, untrimmed. `undefined` where Python raises a KeyError. */
function rowAuthors(row: Row): string | undefined {
  const column = row.get("Authors");
  if (column) return column;
  const authors = row.get("Author");
  const additional = row.get("Additional Authors");
  return authors !== undefined && additional ? `${authors}, ${additional}` : authors;
}

/** The unterminated last field of `record` holds a line break other than the file's trailing ones. */
function swallowsLines(record: readonly string[]): boolean {
  const field = record[record.length - 1] ?? "";
  return /[\r\n]/.test(field.replace(/[\r\n]+$/, ""));
}

/**
 * Parses a reading-app export (core inventory §3.1, §3.2). Titles are normalized and authors kept raw. Rows with
 * no usable title or author are counted in `skippedRows` (Decision 3). Both lists are deduped on `matchKey`, first
 * occurrence wins, and a book to-read in any row is never in `notToRead`.
 */
export function parseExport(text: string): ParseExportResult {
  if (text.includes("\u0000")) return { ok: false, error: "not_csv" };
  // Deliberate divergences from the desktop app, which reads commas only and exact header names:
  // - a header line with no comma outside quotes but with ";" or tabs uses that delimiter (European-locale Excel);
  // - header names are Python-stripped, so "Title, Author" has an Author column.
  const { rows, eofInQuotes } = readCsv(text, sniffDelimiter(text));
  // Deliberate divergence: Python returns the partial record (or raises once the field passes 128 KiB), so one stray
  // quote silently swallowed the rest of the file. Here that is an error. A quote left open in the last line swallows
  // nothing after it and is kept, as in Python (golden case goodreads-resaved-bom-crlf).
  if (eofInQuotes && swallowsLines(rows[rows.length - 1])) return { ok: false, error: "unterminated_quote" };
  // Deliberate divergence (Python raises): readCsv drops a leading BOM and blank lines before the header are skipped,
  // since Excel and Numbers exports add them. An all-blank file is "empty".
  const headerAt = rows.findIndex((r) => r.length > 0);
  if (headerAt < 0) return { ok: false, error: "empty" };
  const headers = rows[headerAt].map(pyStrip);
  const kind = detectExportKind(headers);
  if (kind === null) {
    const h = new Set(headers);
    const missingColumns: string[] = [];
    if (!h.has("Title")) missingColumns.push("Title");
    if (!h.has("Author") && !h.has("Authors")) missingColumns.push("Author");
    return { ok: false, error: "missing_columns", missingColumns };
  }
  const dataRows = rows.slice(headerAt + 1).filter((r) => r.length > 0);
  if (dataRows.length === 0) return { ok: false, error: "empty" };

  const headerSet = new Set(headers);
  const toRead = new Map<string, BookKey>();
  const notToRead = new Map<string, BookKey>();
  let skippedRows = 0;
  for (const cells of dataRows) {
    const row: Row = new Map();
    headers.forEach((h, i) => row.set(h, cells[i]));
    const rawTitle = row.get("Title");
    const title = rawTitle === undefined ? "" : normalizeTitle(pyStrip(rawTitle.split("(")[0]));
    const authors = rowAuthors(row);
    if (title === "" || authors === undefined || authors.trim() === "") {
      skippedRows++;
      continue;
    }
    const book: BookKey = { title, authors };
    const key = matchKey(book);
    const target = isToRead(headerSet, row) ? toRead : notToRead;
    if (!target.has(key)) target.set(key, book);
  }
  for (const key of toRead.keys()) notToRead.delete(key);

  return {
    ok: true,
    parsed: {
      kind,
      headers: [...headers],
      totalRows: dataRows.length,
      toRead: [...toRead.values()],
      notToRead: [...notToRead.values()],
      skippedRows,
    },
  };
}

/** Compares an export's stored to-read books with a newer parse of it, on `matchKey`. */
export function diffExports(previous: readonly BookKey[], next: ParsedExport): ExportDiff {
  const before = new Set(previous.map(matchKey));
  const after = new Set(next.toRead.map(matchKey));
  const nowNotToRead = new Set(next.notToRead.map(matchKey));
  const diff: ExportDiff = { added: 0, removedAsRead: 0, removedOther: 0, unchanged: 0 };
  for (const key of after) {
    if (before.has(key)) diff.unchanged++;
    else diff.added++;
  }
  for (const key of before) {
    if (after.has(key)) continue;
    if (nowNotToRead.has(key)) diff.removedAsRead++;
    else diff.removedOther++;
  }
  return diff;
}

/** `EXPORT_KIND_LABEL[kind]`, or the first of `"<label> · 2"`, `"<label> · 3"`… not in `taken` (exact match). */
export function defaultExportName(kind: LibraryExportKind, taken: readonly string[]): string {
  const label = EXPORT_KIND_LABEL[kind];
  const used = new Set(taken);
  if (!used.has(label)) return label;
  let n = 2;
  while (used.has(`${label} · ${n}`)) n++;
  return `${label} · ${n}`;
}
