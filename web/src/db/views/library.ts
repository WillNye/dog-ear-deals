/**
 * The owned-books screen (contract §3.4): one filtered, sorted page of owned_book rows with an exact total, and a
 * per-retailer summary. The ORDER BY ends in the full primary key, so the order is total and pages never repeat or
 * skip a row.
 */
import { RETAILERS, searchTerms } from "../../core";
import type { LibraryQuery, Views } from "../api";
import type { DbContext } from "../context";
import type { SqlBind } from "../driver";
import { clampWindow, syncStatusFrom, toOwnedBook } from "../rows";
import { viewContext } from "./shared";

/** RETAILERS index. The codes are core constants, safe to inline. */
const RETAILER_RANK = `CASE retailer ${RETAILERS.map((r, i) => `WHEN '${r}' THEN ${i}`).join(" ")} ELSE ${RETAILERS.length} END`;

/** The sort columns, which take `dir`. */
const SORT_KEYS: Record<LibraryQuery["sort"], string[]> = {
  title: ["title COLLATE NOCASE", "authors COLLATE NOCASE"],
  author: ["authors COLLATE NOCASE", "title COLLATE NOCASE"],
  retailer: [RETAILER_RANK, "title COLLATE NOCASE"],
  lastSeen: ["last_seen"],
};

/** Always ascending, ending in the primary key (retailer, title, authors, format). */
const TIEBREAK = ["title COLLATE NOCASE", "authors COLLATE NOCASE", "title", "authors", RETAILER_RANK, "format"];

export function libraryViews(ctx: DbContext): Pick<Views, "library" | "librarySummary"> {
  return {
    library(q) {
      const retailers = q.retailers && q.retailers.length > 0 ? q.retailers : viewContext(ctx).tracked;
      const where: string[] = ["retailer IN (SELECT value FROM json_each(?))"];
      const params: SqlBind[] = [JSON.stringify(retailers)];
      if (q.formats && q.formats.length > 0) {
        where.push(`format IN (${q.formats.map(() => "?").join(", ")})`);
        params.push(...q.formats);
      }
      for (const term of q.search ? searchTerms(q.search) : []) {
        where.push("instr(search_text, ?) > 0");
        params.push(term);
      }
      const dir = q.dir === "desc" ? "DESC" : "ASC";
      const orderBy = [...SORT_KEYS[q.sort].map((k) => `${k} ${dir}`), ...TIEBREAK].join(", ");
      const w = clampWindow(q.window);

      const total = ctx.sql.value<number>(`SELECT COUNT(*) FROM owned_book WHERE ${where.join(" AND ")}`, params) ?? 0;
      const items = ctx.sql
        .all(`SELECT * FROM owned_book WHERE ${where.join(" AND ")} ORDER BY ${orderBy} LIMIT ? OFFSET ?`, [
          ...params, w.limit, w.offset,
        ])
        .map(toOwnedBook);
      return { items, total, offset: w.offset };
    },

    librarySummary() {
      const tracked = new Set(viewContext(ctx).tracked);
      const counts = new Map(
        ctx.sql
          .all<{ retailer: string; n: number }>("SELECT retailer, COUNT(*) AS n FROM owned_book GROUP BY retailer")
          .map((r) => [r.retailer, r.n]),
      );
      const sync = new Map(syncStatusFrom(ctx.sql, "library_sync").map((st) => [st.retailer, st]));
      return RETAILERS.map((retailer) => ({
        retailer,
        tracked: tracked.has(retailer),
        count: counts.get(retailer) ?? 0,
        sync: sync.get(retailer) ?? {
          retailer, lastOkAt: null, lastFullOkAt: null, lastAttemptAt: null, lastAttemptOk: null, details: null,
        },
      }));
    },
  };
}
