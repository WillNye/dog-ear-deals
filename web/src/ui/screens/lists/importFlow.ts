import type { EngineApi, ExportView, ImportFile, ImportResult } from "../../../engine/api";
import { appOf, parseErrorText } from "./apps";

export type AddOutcome = { ok: true; list: ExportView } | { ok: false; title: string; body: string };

/**
 * Reads a file and adds it as a new list. It always adds a new card, even when a list from the same app exists:
 * if the engine still asks for a choice (older contract wording), "keep both" is the new-card choice.
 */
export async function addListFromFile(engine: EngineApi, file: ImportFile): Promise<AddOutcome> {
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

/** Files offered by a drop or a picker: CSV first; anything else is tried too (the parser decides). */
export function filesFrom(list: FileList | null | undefined): File[] {
  return list ? Array.from(list) : [];
}
