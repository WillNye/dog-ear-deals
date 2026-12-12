import type { EngineApi, ExportView, ImportFile, ImportResult } from "../../../engine/api";
import { appOf, parseErrorText } from "./apps";

export type AddOutcome = { ok: true; list: ExportView } | { ok: false; title: string; body: string };

/**
 * Reads a file and adds it as a new list. It always adds a new card, even when a list from the same app exists:
 * if the engine still asks for a choice (older contract wording), "keep both" is the new-card choice.
 */
export async function addListFromFile(engine: EngineApi, file: ImportFile): Promise<AddOutcome> {
  const refused = checkFile(file);
  if (refused) return { ok: false, ...refused };
  const preview = await engine.previewExport(file);
  if (!preview.ok) return { ok: false, ...parseErrorText(preview.error, preview.missingColumns) };
  if (preview.toReadRows === 0) {
    const app = appOf(preview.kind);
    if (preview.kind === "custom") return { ok: false, ...parseErrorText("empty") };
    return {
      ok: false,
      title: `${app.shelf[0].toUpperCase()}${app.shelf.slice(1)} is empty`,
      body: `Your ${app.name} file opened, but ${app.shelf === "Want to Read" ? "Want to Read" : `the ${app.shelf}`} is empty. Try another file.`,
    };
  }
  let result: ImportResult = await engine.commitExport(preview.previewId, { mode: "new" });
  if (!result.ok && result.error === "needs_choice") result = await engine.commitExport(preview.previewId, { mode: "keepBoth" });
  if (!result.ok) {
    return result.error === "preview_expired"
      ? { ok: false, title: "That took too long", body: "Choose the file again and we’ll read it fresh." }
      : { ok: false, title: "We couldn’t add that list", body: "Try again, or choose another file." };
  }
  return { ok: true, list: result.export };
}

/** Files offered by a drop or a picker, in order. Each one is checked by checkFile before it is read. */
export function filesFrom(list: FileList | null | undefined): File[] {
  return list ? Array.from(list) : [];
}

/** Exports are a few hundred KB; anything this big isn't one, and reading it would stall the page. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

/**
 * Refuses a file before it is read: only .csv files (by name, or a text/csv type) up to MAX_FILE_BYTES. Pickers
 * filter by the accept attribute, but a drop or a mobile picker can hand over anything.
 */
export function checkFile(file: ImportFile): { title: string; body: string } | null {
  const type = "type" in file ? file.type : "";
  const size = "size" in file ? file.size : file.text.length;
  const csv = /\.csv$/i.test(file.name) || type === "text/csv";
  if (!csv) return { title: "That isn’t a .csv file", body: "Choose the .csv export your reading app gave you." };
  if (size > MAX_FILE_BYTES) {
    return { title: "That file is too big", body: "Reading-app exports are well under 20 MB. Check it’s the export from your app." };
  }
  return null;
}
