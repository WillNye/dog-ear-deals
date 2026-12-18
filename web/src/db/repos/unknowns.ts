/** Books a retailer could not find, so they are skipped until UNKNOWN_TTL_MS has passed since they were marked. */
import { UNKNOWN_TTL_MS, observationKey } from "../../core";
import type * as C from "../../core";
import type { UnknownRepo } from "../api";
import type { DbContext } from "../context";

export function createUnknownRepo(ctx: DbContext): UnknownRepo {
  return {
    activeKeys(now) {
      const rows = ctx.sql.all<C.RetailerBookKey>(
        "SELECT retailer, title, authors, format FROM unknown_book WHERE marked_at > ?",
        [now - UNKNOWN_TTL_MS],
      );
      return new Set(rows.map((k) => observationKey(k)));
    },

    add(rows, now) {
      const { sql } = ctx;
      sql.tx(() => {
        for (const k of rows) {
          sql.run(
            `INSERT INTO unknown_book(retailer, title, authors, format, marked_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(retailer, title, authors, format) DO UPDATE SET marked_at = excluded.marked_at`,
            [k.retailer, k.title, k.authors, k.format, now],
          );
        }
      });
    },

    clear() {
      ctx.sql.run("DELETE FROM unknown_book");
    },
  };
}
