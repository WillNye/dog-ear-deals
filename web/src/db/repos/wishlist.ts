import type * as C from "../../core";
import type { WishlistRepo } from "../api";
import type { DbContext } from "../context";
import { bookColumns, recordSyncAttempt, syncStatusFrom, toWishlistItem } from "../rows";

/**
 * Wishlist rows of every origin. Retailer wishlists are upserted here; export rows belong to ExportRepo. Retention of
 * unseen retailer rows lives in housekeeping, which reads the per-source `partial_source` flag stored here.
 */
export function createWishlistRepo(ctx: DbContext): WishlistRepo {
  return {
    upsertRetailer(retailer, items, now, o) {
      const origin: C.WishlistOrigin = `retailer:${retailer}`;
      const unique = new Map<string, C.WishlistItemInput>();
      for (const i of items) unique.set(JSON.stringify([i.title, i.authors, i.format]), i);
      return ctx.sql.tx(() => {
        let added = 0;
        let updated = 0;
        for (const i of unique.values()) {
          const params = {
            $origin: origin, $title: i.title, $authors: i.authors, $format: i.format,
            $isbn: i.audiobookIsbn, $asin: i.ebookAsin, $image: i.imageUrl, $now: now,
          };
          const { changes } = ctx.sql.run(
            `UPDATE wishlist_item SET last_seen = $now,
                    audiobook_isbn = COALESCE($isbn, audiobook_isbn), ebook_asin = COALESCE($asin, ebook_asin),
                    image_url = COALESCE($image, image_url)
             WHERE origin = $origin AND title = $title AND authors = $authors AND format = $format`,
            params,
          );
          if (changes > 0) {
            updated++;
            continue;
          }
          const d = bookColumns(i);
          ctx.sql.run(
            `INSERT INTO wishlist_item(origin, title, authors, format, audiobook_isbn, ebook_asin, image_url, first_seen,
                                       last_seen, match_key, search_text)
             VALUES ($origin, $title, $authors, $format, $isbn, $asin, $image, $now, $now, $matchKey, $searchText)`,
            { ...params, $matchKey: d.match_key, $searchText: d.search_text },
          );
          added++;
        }
        // Per source: a partial fetch says nothing about the rows it did not return, so they all take its flag.
        ctx.sql.run("UPDATE wishlist_item SET partial_source = ? WHERE origin = ?", [o?.partial === true, origin]);
        return { added, updated };
      });
    },

    recordSync: (a) => recordSyncAttempt(ctx.sql, "wishlist_sync", a),

    syncStatus: () => syncStatusFrom(ctx.sql, "wishlist_sync"),

    listForTbr(tracked) {
      const exportRows = ctx.sql.all(
        `SELECT w.* FROM wishlist_item w JOIN library_export e ON w.origin = 'export:' || e.id
         ORDER BY e.imported_at, e.id, w.id`,
      );
      const retailerRows = [...new Set(tracked)].flatMap((r) =>
        ctx.sql.all("SELECT * FROM wishlist_item WHERE origin = ? ORDER BY id", [`retailer:${r}`]),
      );
      return [...exportRows, ...retailerRows].map(toWishlistItem);
    },
  };
}
