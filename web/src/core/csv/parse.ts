import type { LibraryExportKind } from "../codes";
import { readCsv } from "./reader";

/**
 * RFC 4180-ish parse mirroring Python's `csv.reader` (excel dialect, `strict=False`) over text opened with
 * `newline=''`: quoted multiline fields, `""` escapes, CR / LF / CRLF record ends, blank lines as `[]`.
 * One difference: a leading U+FEFF is dropped. Single pass, linear in the input.
 */
export function parseCsv(text: string): string[][] {
  return readCsv(text, ",").rows;
}

/**
 * Labels an export by its headers (plan Decision 4). Header names match exactly and case-sensitively,
 * as in Python's `DictReader`. `null` means there is no `Title` column, or neither `Author` nor `Authors`.
 */
export function detectExportKind(headers: readonly string[]): LibraryExportKind | null {
  const h = new Set(headers);
  if (!h.has("Title") || (!h.has("Author") && !h.has("Authors"))) return null;
  if (h.has("Bookshelves")) return "goodreads";
  if (h.has("Read Status") && h.has("Authors") && ["ISBN/UID", "Moods", "Pace", "Star Rating"].some((x) => h.has(x))) {
    return "storygraph";
  }
  if (h.has("Status") && h.has("Author") && !h.has("Read Status")) return "hardcover";
  return "custom";
}
