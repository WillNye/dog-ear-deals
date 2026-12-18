import { diffExports, exactKey } from "../../core";
import type * as C from "../../core";
import type { ExportRepo } from "../api";
import type { DbContext } from "../context";
import { bookColumns, originOf, toLibraryExport } from "../rows";

const NAME_MAX = 60;

/** Trimmed display name; a trimmed length outside 1–60 throws RangeError. Names may repeat. */
function displayNameOf(raw: string): string {
  const name = raw.trim();
  if (name.length < 1 || name.length > NAME_MAX) throw new RangeError(`display name must be 1 to ${NAME_MAX} characters`);
  return name;
}

/**
 * Library exports. Every export is its own wishlist origin, `export:<id>`, with format `any` rows in file order.
 * Ids come from AUTOINCREMENT, so a removed export's id (and origin) is never reused.
 */
export function createExportRepo(ctx: DbContext): ExportRepo {
  const get = (id: number): C.LibraryExport | null => {
    const row = ctx.sql.get("SELECT * FROM library_export WHERE id = ?", [id]);
    return row ? toLibraryExport(row) : null;
  };

  const mustGet = (id: number): C.LibraryExport => {
    const e = get(id);
    if (!e) throw new Error("export not found");
    return e;
  };

  const toRead = (id: number): C.BookKey[] =>
    ctx.sql.all<C.BookKey>("SELECT title, authors FROM wishlist_item WHERE origin = ? ORDER BY id", [originOf(id)]);

  /**
   * Inserts `books` under `origin` in order, skipping exact duplicates. `firstSeen` maps an exact (title, authors)
   * key to the first_seen it keeps; others get `now`. Returns the number of rows inserted.
   */
  const insertRows = (
    origin: C.WishlistOrigin, books: readonly C.BookKey[], now: number, firstSeen: ReadonlyMap<string, number>,
  ): number => {
    let inserted = 0;
    for (const b of books) {
      const d = bookColumns(b);
      inserted += ctx.sql.run(
        `INSERT INTO wishlist_item(origin, title, authors, format, audiobook_isbn, ebook_asin, image_url, first_seen,
                                   last_seen, match_key, search_text)
         VALUES ($origin, $title, $authors, 'any', NULL, NULL, NULL, $firstSeen, $now, $matchKey, $searchText)
         ON CONFLICT(origin, title, authors, format) DO NOTHING`,
        {
          $origin: origin, $title: b.title, $authors: b.authors,
          $firstSeen: firstSeen.get(exactKey(b)) ?? now, $now: now,
          $matchKey: d.match_key, $searchText: d.search_text,
        },
      ).changes;
    }
    return inserted;
  };

  const replace: ExportRepo["replace"] = (id, parsed, meta, now) =>
    ctx.sql.tx(() => {
      mustGet(id);
      const origin = originOf(id);
      const kept = new Map(
        ctx.sql
          .all<{ title: string; authors: string; first_seen: number }>(
            "SELECT title, authors, first_seen FROM wishlist_item WHERE origin = ?", [origin],
          )
          .map((r) => [exactKey(r), r.first_seen]),
      );
      ctx.sql.run("DELETE FROM wishlist_item WHERE origin = ?", [origin]);
      const inserted = insertRows(origin, parsed.toRead, now, kept);
      // imported_at stays: it orders the Exports screen and wishlist precedence, and an update must not move the list.
      ctx.sql.run("UPDATE library_export SET filename = ?, kind = ?, total_rows = ?, to_read_rows = ? WHERE id = ?", [
        meta.filename, parsed.kind, parsed.totalRows, inserted, id,
      ]);
      return mustGet(id);
    });

  return {
    list: () => ctx.sql.all("SELECT * FROM library_export ORDER BY imported_at, id").map(toLibraryExport),

    get,

    sameKind: (kind) =>
      ctx.sql.all("SELECT * FROM library_export WHERE kind = ? ORDER BY imported_at, id", [kind]).map(toLibraryExport),

    toRead,

    add(parsed, meta, now) {
      const displayName = displayNameOf(meta.displayName);
      return ctx.sql.tx(() => {
        const { lastId } = ctx.sql.run(
          `INSERT INTO library_export(kind, display_name, filename, imported_at, total_rows, to_read_rows)
           VALUES (?, ?, ?, ?, ?, 0)`,
          [parsed.kind, displayName, meta.filename, now, parsed.totalRows],
        );
        const inserted = insertRows(originOf(lastId), parsed.toRead, now, new Map());
        ctx.sql.run("UPDATE library_export SET to_read_rows = ? WHERE id = ?", [inserted, lastId]);
        return mustGet(lastId);
      });
    },

    replace,

    update: (id, parsed, meta, now) =>
      ctx.sql.tx(() => {
        mustGet(id);
        const diff = diffExports(toRead(id), parsed);
        return { export: replace(id, parsed, meta, now), diff };
      }),

    rename(id, raw) {
      const displayName = displayNameOf(raw);
      return ctx.sql.tx(() => {
        mustGet(id);
        ctx.sql.run("UPDATE library_export SET display_name = ? WHERE id = ?", [displayName, id]);
        return mustGet(id);
      });
    },

    remove(id) {
      ctx.sql.tx(() => {
        ctx.sql.run("DELETE FROM wishlist_item WHERE origin = ?", [originOf(id)]);
        ctx.sql.run("DELETE FROM library_export WHERE id = ?", [id]);
      });
    },
  };
}
