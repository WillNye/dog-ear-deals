import type { PrefRepo } from "../api";
import type { DbContext } from "../context";

/** Per-book preferences, keyed on exact (title, authors), so a mute survives a TBR format change. */
export function createPrefRepo(ctx: DbContext): PrefRepo {
  return {
    setMuted(b, muted, now) {
      ctx.sql.run(
        `INSERT INTO book_pref(title, authors, muted, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(title, authors) DO UPDATE SET muted = excluded.muted, updated_at = excluded.updated_at`,
        [b.title, b.authors, muted, now],
      );
    },

    isMuted: (b) =>
      ctx.sql.value("SELECT muted FROM book_pref WHERE title = ? AND authors = ?", [b.title, b.authors]) === 1,
  };
}
