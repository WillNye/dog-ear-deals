import { enrichmentNeeds } from "../../core";
import type * as C from "../../core";
import type { TbrRepo } from "../api";
import type { DbContext } from "../context";
import type { SqlValue } from "../driver";
import { bookColumns, toTbrBook } from "../rows";

const NOT_MUTED = `NOT EXISTS (SELECT 1 FROM book_pref p
                                WHERE p.title = t.title AND p.authors = t.authors AND p.muted = 1)`;

/** The TBR, keyed on exact (title, authors, format). Mutes live in book_pref, keyed on (title, authors). */
export function createTbrRepo(ctx: DbContext): TbrRepo {
  return {
    replaceAll(drafts) {
      const unique = new Map<string, C.TbrBookDraft>();
      for (const d of drafts) {
        const k = JSON.stringify([d.title, d.authors, d.format]);
        if (!unique.has(k)) unique.set(k, d);
      }
      return ctx.sql.tx(() => {
        ctx.sql.exec(`CREATE TEMP TABLE IF NOT EXISTS tbr_keep (
                        title TEXT NOT NULL, authors TEXT NOT NULL, format TEXT NOT NULL,
                        PRIMARY KEY (title, authors, format));
                      DELETE FROM temp.tbr_keep;`);
        let added = 0;
        for (const d of unique.values()) {
          const key = { $title: d.title, $authors: d.authors, $format: d.format };
          const exists = ctx.sql.value(
            "SELECT 1 FROM tbr_book WHERE title = $title AND authors = $authors AND format = $format", key,
          );
          if (exists === undefined) added++;
          const cols = bookColumns(d);
          ctx.sql.run(
            `INSERT INTO tbr_book(title, authors, format, is_internal, ebook_asin, audiobook_isbn, image_url, enriched_at,
                                  match_key, search_text)
             VALUES ($title, $authors, $format, $internal, $asin, $isbn, $image, NULL, $matchKey, $searchText)
             ON CONFLICT(title, authors, format) DO UPDATE SET
               is_internal = excluded.is_internal,
               ebook_asin = COALESCE(tbr_book.ebook_asin, excluded.ebook_asin),
               audiobook_isbn = COALESCE(tbr_book.audiobook_isbn, excluded.audiobook_isbn),
               image_url = COALESCE(tbr_book.image_url, excluded.image_url)`,
            {
              ...key, $internal: d.isInternal, $asin: d.ebookAsin, $isbn: d.audiobookIsbn, $image: d.imageUrl,
              $matchKey: cols.match_key, $searchText: cols.search_text,
            },
          );
          ctx.sql.run("INSERT INTO temp.tbr_keep(title, authors, format) VALUES ($title, $authors, $format)", key);
        }
        const { changes: removed } = ctx.sql.run(
          `DELETE FROM tbr_book WHERE NOT EXISTS
             (SELECT 1 FROM temp.tbr_keep k
               WHERE k.title = tbr_book.title AND k.authors = tbr_book.authors AND k.format = tbr_book.format)`,
        );
        ctx.sql.exec("DROP TABLE temp.tbr_keep");
        return { added, removed };
      });
    },

    list: (opts) =>
      ctx.sql
        .all(
          `SELECT * FROM tbr_book ${opts?.includeInternal ? "" : "WHERE is_internal = 0"}
           ORDER BY title, authors, format`,
        )
        .map(toTbrBook),

    needingEnrichment: () =>
      ctx.sql
        .all(`SELECT t.* FROM tbr_book t WHERE t.enriched_at IS NULL AND ${NOT_MUTED} ORDER BY title, authors, format`)
        .map(toTbrBook),

    setEnrichment(k, e) {
      const sets: string[] = ["enriched_at = $enrichedAt"];
      const params: Record<string, SqlValue> = {
        $title: k.title, $authors: k.authors, $format: k.format, $enrichedAt: e.enrichedAt,
      };
      if (e.ebookAsin !== undefined) {
        sets.push("ebook_asin = $asin");
        params.$asin = e.ebookAsin;
      }
      if (e.audiobookIsbn !== undefined) {
        sets.push("audiobook_isbn = $isbn");
        params.$isbn = e.audiobookIsbn;
      }
      if (e.audiobookListPrice !== undefined) {
        sets.push("audiobook_list_price_minor = $priceMinor", "audiobook_list_price_currency = $priceCurrency");
        params.$priceMinor = e.audiobookListPrice?.amount ?? null;
        params.$priceCurrency = e.audiobookListPrice?.currency ?? null;
      }
      if (e.imageUrl !== undefined) {
        sets.push("image_url = $image");
        params.$image = e.imageUrl;
      }
      ctx.sql.run(
        `UPDATE tbr_book SET ${sets.join(", ")} WHERE title = $title AND authors = $authors AND format = $format`,
        params,
      );
    },

    fillCovers(covers) {
      ctx.sql.tx(() => {
        for (const c of covers) {
          ctx.sql.run(
            "UPDATE tbr_book SET image_url = ? WHERE title = ? AND authors = ? AND image_url IS NULL",
            [c.imageUrl, c.key.title, c.key.authors],
          );
        }
      });
    },

    clearIncompleteEnrichment(tracked) {
      return ctx.sql.tx(() => {
        let cleared = 0;
        const enriched = ctx.sql
          .all(`SELECT t.* FROM tbr_book t WHERE t.enriched_at IS NOT NULL AND ${NOT_MUTED}`)
          .map(toTbrBook);
        for (const b of enriched) {
          const needs = enrichmentNeeds(b, tracked);
          const missing =
            (needs.ebookAsin && b.ebookAsin === null) ||
            (needs.audiobookIsbn && b.audiobookIsbn === null) ||
            (needs.audiobookListPrice && b.audiobookListPrice === null);
          if (!missing) continue;
          cleared += ctx.sql.run(
            "UPDATE tbr_book SET enriched_at = NULL WHERE title = ? AND authors = ? AND format = ?",
            [b.title, b.authors, b.format],
          ).changes;
        }
        return cleared;
      });
    },
  };
}
