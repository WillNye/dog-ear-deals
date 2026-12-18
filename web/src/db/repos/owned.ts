/**
 * Owned libraries per retailer (core inventory §2.5, §6.1; spec §9.2; contract decision 9 as ruled in Plan 4).
 * Both kinds of sync upsert the returned books (lastSeen = now) and delete the keys the retailer reported as removed.
 * A key both returned and removed is kept: owned wins. Only the returned rows are bumped, never the whole library, so
 * a book that an incremental fetch cannot see (a returned book) keeps the lastSeen of the last fetch that returned it.
 * A full sync then expires this retailer's rows not seen for RETENTION_MS, which is how the weekly full re-fetch
 * catches returned books. Incremental syncs run no retention pass.
 */
import { RETAILERS, RETENTION_MS } from "../../core";
import type * as C from "../../core";
import type { OwnedRepo } from "../api";
import type { DbContext } from "../context";
import { bookColumns, recordSyncAttempt, syncStatusFrom, toOwnedBook } from "../rows";

const KEY = "retailer = ? AND title = ? AND authors = ? AND format = ?";
const keyParams = (k: C.RetailerBookKey) => [k.retailer, k.title, k.authors, k.format];
const dedupeKey = (k: C.RetailerBookKey) => JSON.stringify([k.title, k.authors, k.format]);

export function createOwnedRepo(ctx: DbContext): OwnedRepo {
  return {
    upsert(retailer, items, o) {
      const removed = o.removed ?? [];
      if (items.some((i) => i.retailer !== retailer) || removed.some((k) => k.retailer !== retailer)) {
        throw new Error("retailer mismatch");
      }
      // Deduped by (title, authors, format), the last one wins.
      const unique = new Map<string, C.OwnedBookInput>();
      for (const i of items) {
        const k = dedupeKey(i);
        unique.delete(k);
        unique.set(k, i);
      }
      const { sql } = ctx;
      const now = o.now;
      return sql.tx(() => {
        let added = 0;
        let updated = 0;
        let deleted = 0;
        for (const i of unique.values()) {
          const exists = sql.value(`SELECT EXISTS(SELECT 1 FROM owned_book WHERE ${KEY})`, keyParams(i)) === 1;
          if (exists) {
            sql.run(
              `UPDATE owned_book SET last_seen = ?, ebook_asin = COALESCE(?, ebook_asin),
                      audiobook_isbn = COALESCE(?, audiobook_isbn), image_url = COALESCE(?, image_url)
                WHERE ${KEY}`,
              [now, i.ebookAsin, i.audiobookIsbn, i.imageUrl, ...keyParams(i)],
            );
            updated++;
          } else {
            sql.run(
              `INSERT INTO owned_book(retailer, title, authors, format, ebook_asin, audiobook_isbn, image_url, first_seen,
                                      last_seen, search_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [...keyParams(i), i.ebookAsin, i.audiobookIsbn, i.imageUrl, now, now, bookColumns(i).search_text],
            );
            added++;
          }
        }
        for (const k of removed) {
          if (unique.has(dedupeKey(k))) continue; // returned and removed in one sync: owned wins
          deleted += sql.run(`DELETE FROM owned_book WHERE ${KEY}`, keyParams(k)).changes;
        }
        if (o.kind === "full") {
          // Runs even when the fetch returned no books.
          deleted += sql.run("DELETE FROM owned_book WHERE retailer = ? AND last_seen < ?", [retailer, now - RETENTION_MS]).changes;
        }
        return { added, updated, deleted };
      });
    },

    recordSync(a) {
      recordSyncAttempt(ctx.sql, "library_sync", a);
    },

    syncStatus() {
      return syncStatusFrom(ctx.sql, "library_sync");
    },

    hasStoredCopy(retailer) {
      return ctx.sql.value("SELECT EXISTS(SELECT 1 FROM library_sync WHERE retailer = ? AND ok = 1)", [retailer]) === 1;
    },

    listFor(retailers) {
      if (retailers.length === 0) return [];
      return ctx.sql
        .all(
          `SELECT o.* FROM owned_book o
            WHERE o.retailer IN (SELECT value FROM json_each($filter))
            ORDER BY (SELECT CAST(key AS INTEGER) FROM json_each($order) WHERE value = o.retailer),
                     o.title, o.authors, o.format`,
          { $filter: JSON.stringify(retailers), $order: JSON.stringify(RETAILERS) },
        )
        .map(toOwnedBook);
    },
  };
}
