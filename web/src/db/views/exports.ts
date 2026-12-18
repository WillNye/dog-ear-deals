/**
 * The exports screen (contract §3.4): one card per library export with its overlap and TBR counts, and the removal
 * preview. Every count is over the export's distinct match keys. "Another current origin" is another export or a
 * tracked retailer's wishlist (currentOrigins), never an untracked retailer's (Review Focus 5).
 */
import type { ExportView, Views } from "../api";
import type { DbContext } from "../context";
import { originOf, toLibraryExport } from "../rows";
import { currentOrigins, viewContext } from "./shared";

/** Per (origin, key) of the selected export rows: whether another current origin holds the key, and whether a
 *  non-internal TBR row has it. `which` is a fixed SQL fragment, never user input. */
const keyFlags = (which: string) => `
  SELECT k.origin,
         EXISTS (SELECT 1 FROM wishlist_item w
                  WHERE w.match_key = k.match_key AND w.origin <> k.origin
                    AND w.origin IN (SELECT value FROM json_each($current))) AS elsewhere,
         EXISTS (SELECT 1 FROM tbr_book t WHERE t.match_key = k.match_key AND t.is_internal = 0) AS on_tbr
    FROM (SELECT DISTINCT origin, match_key FROM wishlist_item WHERE ${which}) k`;

export function exportViews(ctx: DbContext): Pick<Views, "exports" | "exportRemovalPreview"> {
  const current = () => JSON.stringify(currentOrigins(ctx, viewContext(ctx)).map((o) => o.origin));

  return {
    exports() {
      const counts = new Map(
        ctx.sql
          .all<{ origin: string; overlap: number; on_tbr: number }>(
            `SELECT origin, SUM(elsewhere) AS overlap, SUM(on_tbr) AS on_tbr
               FROM (${keyFlags("origin LIKE 'export:%'")}) GROUP BY origin`,
            { $current: current() },
          )
          .map((r) => [r.origin, r]),
      );
      return ctx.sql.all("SELECT * FROM library_export ORDER BY imported_at, id").map((r): ExportView => {
        const e = toLibraryExport(r);
        const c = counts.get(originOf(e.id));
        return { ...e, overlap: c?.overlap ?? 0, onTbr: c?.on_tbr ?? 0 };
      });
    },

    exportRemovalPreview(id) {
      if (ctx.sql.value<number>("SELECT EXISTS (SELECT 1 FROM library_export WHERE id = ?)", [id]) !== 1) {
        throw new Error("export not found");
      }
      const r = ctx.sql.get<{ leave: number | null; stay: number | null }>(
        `SELECT SUM(on_tbr AND NOT elsewhere) AS leave, SUM(on_tbr AND elsewhere) AS stay
           FROM (${keyFlags("origin = $origin")})`,
        { $current: current(), $origin: originOf(id) },
      );
      return { exportId: id, leaveTbr: r?.leave ?? 0, stayViaOtherList: r?.stay ?? 0 };
    },
  };
}
