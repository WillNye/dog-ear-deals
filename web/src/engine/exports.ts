import { defaultExportName, diffExports, parseExport, type ParsedExport } from "../core";
import type { EngineApi, ImportFile } from "./api";
import { EngineError, type ServiceEnv } from "./env";

export const PREVIEW_TTL_MS = 10 * 60_000;

export type ExportsApi = Pick<EngineApi,
  "listExports" | "previewExport" | "commitExport" | "updateExport" | "renameExport" | "previewRemoveExport" | "removeExport">;

export async function readImportFile(f: ImportFile): Promise<{ name: string; text: string }> {
  if (typeof File !== "undefined" && f instanceof File) return { name: f.name, text: await f.text() };
  return { name: f.name, text: (f as { text: string }).text };
}

interface Held { parsed: ParsedExport; filename: string; expiresAt: number }

export function createExportService(env: ServiceEnv, o: { newId?(): string } = {}): ExportsApi {
  const newId = o.newId ?? (() => crypto.randomUUID());
  const held = new Map<string, Held>();

  function sweep(now: number): void {
    for (const [id, h] of held) if (now > h.expiresAt) held.delete(id);
  }
  const exportView = (id: number) => env.db().views.exports().find((e) => e.id === id);

  return {
    async listExports() {
      return env.db().views.exports();
    },

    async previewExport(file) {
      const { name, text } = await readImportFile(file);
      const result = parseExport(text);
      if (!result.ok) return { ok: false, error: result.error, missingColumns: result.missingColumns };
      const db = env.db();
      const now = env.now();
      sweep(now);
      const previewId = newId();
      held.set(previewId, { parsed: result.parsed, filename: name, expiresAt: now + PREVIEW_TTL_MS });
      const { parsed } = result;
      return {
        ok: true,
        previewId,
        kind: parsed.kind,
        filename: name,
        suggestedName: defaultExportName(parsed.kind, db.exports.list().map((e) => e.displayName)),
        totalRows: parsed.totalRows,
        toReadRows: parsed.toRead.length,
        sample: parsed.toRead.slice(0, 5),
        sameKind: [],
      };
    },

    // `choice` is ignored: every import adds a new export (decision 14).
    async commitExport(previewId) {
      const now = env.now();
      const h = held.get(previewId);
      if (!h || now > h.expiresAt) {
        held.delete(previewId);
        return { ok: false, error: "preview_expired" };
      }
      const db = env.db();
      const added = db.tx(() => {
        const row = db.exports.add(
          h.parsed,
          { filename: h.filename, displayName: defaultExportName(h.parsed.kind, db.exports.list().map((e) => e.displayName)) },
          now,
        );
        db.maintenance.rebuildTbr(now);
        return row;
      });
      held.delete(previewId);
      env.events.data("exports", "wishlist", "tbr");
      const view = exportView(added.id);
      if (!view) return { ok: false, error: "not_found" };
      return { ok: true, export: view, diff: null, totals: db.views.tbrTotals() };
    },

    async updateExport(exportId, file) {
      const { name, text } = await readImportFile(file);
      const result = parseExport(text);
      if (!result.ok) return { ok: false, error: result.error };
      const db = env.db();
      const existing = db.exports.get(exportId);
      if (!existing) return { ok: false, error: "not_found" };
      if (result.parsed.kind !== existing.kind) return { ok: false, error: "kind_mismatch" };
      const now = env.now();
      const diff = db.tx(() => {
        const d = diffExports(db.exports.toRead(exportId), result.parsed);
        db.exports.replace(exportId, result.parsed, { filename: name }, now);
        db.maintenance.rebuildTbr(now);
        return d;
      });
      env.events.data("exports", "wishlist", "tbr");
      const view = exportView(exportId);
      if (!view) return { ok: false, error: "not_found" };
      return { ok: true, export: view, diff, totals: db.views.tbrTotals() };
    },

    async renameExport(exportId, displayName) {
      const db = env.db();
      if (!db.exports.get(exportId)) throw new EngineError("not_found");
      db.exports.rename(exportId, displayName);
      env.events.data("exports", "wishlist");
      const view = exportView(exportId);
      if (!view) throw new EngineError("not_found");
      return view;
    },

    async previewRemoveExport(exportId) {
      const db = env.db();
      if (!db.exports.get(exportId)) throw new EngineError("not_found");
      return db.views.exportRemovalPreview(exportId);
    },

    async removeExport(exportId) {
      const db = env.db();
      if (!db.exports.get(exportId)) throw new EngineError("not_found");
      const now = env.now();
      db.tx(() => {
        db.exports.remove(exportId);
        db.maintenance.rebuildTbr(now);
      });
      env.events.data("exports", "wishlist", "tbr");
      return db.views.tbrTotals();
    },
  };
}
