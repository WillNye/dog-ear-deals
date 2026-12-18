/**
 * Raw-SQL seeding for tests, so a lane never depends on another lane's repositories. Derived columns come from
 * `bookColumns`. Timestamps default to T0.
 */
import type * as C from "../../core";
import { bookColumns, originOf, toLibraryExport, toRun, type SyncTable } from "../rows";
import { T0, type TestDatabase } from "./testDb";

export interface Seed {
  /** Inserts the export, then its `export:<id>` rows (format any, firstSeen = lastSeen = importedAt) in order. */
  exportList(p?: Partial<C.LibraryExport>, books?: readonly C.BookKey[]): C.LibraryExport;
  wishlist(...items: C.WishlistItem[]): void;
  tbr(...books: C.TbrBook[]): void;
  owned(...rows: C.OwnedBook[]): void;
  /** Returns the new ids, in order. */
  observations(...rows: C.NewObservation[]): number[];
  /** Default status "succeeded", startedAt T0; finishedAt = updatedAt unless running. */
  run(p?: Partial<C.Run>): C.Run;
  /** fetched_at T0. */
  fx(...sets: C.FxRateSet[]): void;
  mute(b: C.BookKey, muted?: boolean): void;
  unknown(...rows: (C.RetailerBookKey & { markedAt: number })[]): void;
  sync(table: SyncTable, a: C.SyncAttempt): void;
}

export function seed(db: TestDatabase): Seed {
  const sql = db.sql;

  const wishlist = (...items: C.WishlistItem[]) => {
    for (const i of items) {
      const d = bookColumns(i);
      sql.run(
        `INSERT INTO wishlist_item(origin, title, authors, format, audiobook_isbn, ebook_asin, image_url, first_seen,
                                   last_seen, match_key, search_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [i.origin, i.title, i.authors, i.format, i.audiobookIsbn, i.ebookAsin, i.imageUrl, i.firstSeen, i.lastSeen,
          d.match_key, d.search_text],
      );
    }
  };

  return {
    exportList(p = {}, books = []) {
      const e = {
        kind: "goodreads" as C.LibraryExportKind, displayName: "Goodreads", filename: "goodreads_library_export.csv",
        importedAt: T0, totalRows: books.length, toReadRows: books.length, ...p,
      };
      const { lastId } = sql.run(
        `INSERT INTO library_export(id, kind, display_name, filename, imported_at, total_rows, to_read_rows)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [p.id ?? null, e.kind, e.displayName, e.filename, e.importedAt, e.totalRows, e.toReadRows],
      );
      wishlist(
        ...books.map((b): C.WishlistItem => ({
          origin: originOf(lastId), title: b.title, authors: b.authors, format: "any",
          audiobookIsbn: null, ebookAsin: null, imageUrl: null, firstSeen: e.importedAt, lastSeen: e.importedAt,
        })),
      );
      return toLibraryExport(sql.get("SELECT * FROM library_export WHERE id = ?", [lastId])!);
    },

    wishlist,

    tbr(...books) {
      for (const b of books) {
        const d = bookColumns(b);
        sql.run(
          `INSERT INTO tbr_book(title, authors, format, is_internal, ebook_asin, audiobook_isbn,
                                audiobook_list_price_minor, audiobook_list_price_currency, image_url, enriched_at,
                                match_key, search_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [b.title, b.authors, b.format, b.isInternal, b.ebookAsin, b.audiobookIsbn,
            b.audiobookListPrice?.amount ?? null, b.audiobookListPrice?.currency ?? null, b.imageUrl, b.enrichedAt,
            d.match_key, d.search_text],
        );
      }
    },

    owned(...rows) {
      for (const o of rows) {
        sql.run(
          `INSERT INTO owned_book(retailer, title, authors, format, ebook_asin, audiobook_isbn, image_url, first_seen,
                                  last_seen, search_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [o.retailer, o.title, o.authors, o.format, o.ebookAsin, o.audiobookIsbn, o.imageUrl, o.firstSeen, o.lastSeen,
            bookColumns(o).search_text],
        );
      }
    },

    observations(...rows) {
      return rows.map(
        (o) =>
          sql.run(
            `INSERT INTO price_observation(run_id, retailer, title, authors, format, currency, list_price, current_price,
                                           observed_at, is_internal, is_heartbeat, product_url, custom_deal_type,
                                           custom_deal_details, override_price_enforcement)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [o.runId, o.retailer, o.title, o.authors, o.format, o.currency, o.listPrice, o.currentPrice, o.observedAt,
              o.isInternal, o.isHeartbeat, o.productUrl, o.customDeal?.type ?? null, o.customDeal?.details ?? null,
              o.customDeal?.overridePriceEnforcement ?? false],
          ).lastId,
      );
    },

    run(p = {}) {
      const status = p.status ?? "succeeded";
      const startedAt = p.startedAt ?? T0;
      const updatedAt = p.updatedAt ?? startedAt;
      const finishedAt = p.finishedAt !== undefined ? p.finishedAt : status === "running" ? null : updatedAt;
      const { lastId } = sql.run(
        `INSERT INTO run(id, started_at, updated_at, finished_at, status, error, summary, resume)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [p.id ?? null, startedAt, updatedAt, finishedAt, status, p.error ?? null,
          p.summary ? JSON.stringify(p.summary) : null, p.resume ?? null],
      );
      return toRun(sql.get("SELECT * FROM run WHERE id = ?", [lastId])!);
    },

    fx(...sets) {
      for (const s of sets) {
        for (const [currency, perEur] of Object.entries(s.perEur)) {
          sql.run("INSERT INTO fx_rate(date, currency, per_eur, fetched_at) VALUES (?, ?, ?, ?)", [s.date, currency, perEur, T0]);
        }
      }
    },

    mute(b, muted = true) {
      sql.run(
        `INSERT INTO book_pref(title, authors, muted, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(title, authors) DO UPDATE SET muted = excluded.muted, updated_at = excluded.updated_at`,
        [b.title, b.authors, muted, T0],
      );
    },

    unknown(...rows) {
      for (const u of rows) {
        sql.run("INSERT INTO unknown_book(retailer, title, authors, format, marked_at) VALUES (?, ?, ?, ?, ?)", [
          u.retailer, u.title, u.authors, u.format, u.markedAt,
        ]);
      }
    },

    sync(table, a) {
      if (table !== "wishlist_sync" && table !== "library_sync") throw new Error("unknown sync table");
      sql.run(`INSERT INTO ${table}(retailer, at, ok, kind, count, details) VALUES (?, ?, ?, ?, ?, ?)`, [
        a.retailer, a.at, a.ok, a.kind, a.count, a.details,
      ]);
    },
  };
}
