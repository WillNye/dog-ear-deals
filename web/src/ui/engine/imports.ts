/**
 * Adding a to-read list from an export file: the one path setup's import step and Your lists both use. Every file is
 * its own list, so adding one always makes a new card, even beside a list from the same app.
 */
import type { BookKey, EngineApi, ExportView, ImportFile, ImportResult, LibraryExportKind } from "../../engine/api";
import { emptyListText, parseErrorText, type ImportProblem } from "../components/readingApps";

export type AddOutcome =
  | {
      ok: true;
      list: ExportView;
      /** From the file: up to five of its books, its rows, and how many of them are to-read. */
      sample: BookKey[];
      totalRows: number;
      toReadRows: number;
    }
  | ({
      ok: false;
      /**
       * refused: not a .csv, or too big (never read). unreadable: not an export we know. empty: an export with no
       * to-read books (`kind` and `totalRows` say which and how big). failed: it read, but couldn't be added.
       */
      reason: "refused" | "unreadable" | "empty" | "failed";
      kind?: LibraryExportKind;
      totalRows?: number;
    } & ImportProblem);

/**
 * Reads a file and adds it as a new list. If the engine asks for a choice because a list from the same app exists
 * (the contract's `needs_choice` for mode "new"), "keep both" is the new-card choice.
 */
export async function addListFromFile(engine: EngineApi, file: ImportFile): Promise<AddOutcome> {
  const refused = checkFile(file);
  if (refused) return { ok: false, reason: "refused", ...refused };
  const preview = await engine.previewExport(file);
  if (!preview.ok) {
    return preview.error === "empty"
      ? { ok: false, reason: "empty", totalRows: 0, ...parseErrorText("empty") }
      : { ok: false, reason: "unreadable", ...parseErrorText(preview.error, preview.missingColumns) };
  }
  if (preview.toReadRows === 0) {
    return { ok: false, reason: "empty", kind: preview.kind, totalRows: preview.totalRows, ...emptyListText(preview.kind) };
  }
  let result: ImportResult = await engine.commitExport(preview.previewId, { mode: "new" });
  if (!result.ok && result.error === "needs_choice") result = await engine.commitExport(preview.previewId, { mode: "keepBoth" });
  if (!result.ok) {
    return result.error === "preview_expired"
      ? { ok: false, reason: "failed", title: "That took too long", body: "Choose the file again and we’ll read it fresh." }
      : { ok: false, reason: "failed", title: "We couldn’t add that list", body: "Try again, or choose another file." };
  }
  return { ok: true, list: result.export, sample: preview.sample, totalRows: preview.totalRows, toReadRows: preview.toReadRows };
}

/** Files offered by a drop or a picker, in order. Each one is checked by checkFile before it is read. */
export function filesFrom(list: FileList | null | undefined): File[] {
  return list ? Array.from(list) : [];
}

/** Exports are a few hundred KB; anything this big isn't one, and reading it would stall the page. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** What file pickers offer: the guard below decides, the picker only filters. */
export const EXPORT_ACCEPT = ".csv,text/csv";

/**
 * Refuses a file before it is read: only .csv files (by name, or a text/csv type) up to MAX_FILE_BYTES. Pickers
 * filter by the accept attribute, but a drop or a mobile picker can hand over anything.
 */
export function checkFile(file: ImportFile): ImportProblem | null {
  const type = "type" in file ? file.type : "";
  const size = "size" in file ? file.size : file.text.length;
  const csv = /\.csv$/i.test(file.name) || type === "text/csv";
  if (!csv) return { title: "That isn’t a .csv file", body: "Choose the .csv export your reading app gave you." };
  if (size > MAX_FILE_BYTES) {
    return { title: "That file is too big", body: "Reading-app exports are well under 20 MB. Check it’s the export from your app." };
  }
  return null;
}
