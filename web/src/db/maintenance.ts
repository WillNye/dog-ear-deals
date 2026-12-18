/**
 * The local TBR rebuild, housekeeping, the settings-save steps and "Delete all data" (spec §6.6, §8.7; contract
 * §3.5). None of it touches the network.
 */
import { RETENTION_MS, RETENTION_ON_SALE_ONLY_MS, UNKNOWN_TTL_MS, buildTbr, ratesAt } from "../core";
import type { HousekeepingReport, Maintenance } from "./api";
import type { DbContext } from "./context";
import type { SqlDb } from "./driver";
import { readFxHistory } from "./rows";

const DAY_MS = 86_400_000;

/**
 * Deletes every row of every table except `connection`, and resets AUTOINCREMENT counters. Only `replaceAllData` calls
 * it, so `connection` is never left behind.
 */
function wipeAllTables(sql: SqlDb): void {
  const tables = sql
    .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'")
    .map((r) => r.name)
    .filter((name) => name !== "connection");
  for (const t of tables) sql.run(`DELETE FROM "${t.replaceAll('"', '""')}"`);
  sql.run("DELETE FROM sqlite_sequence");
}

/**
 * "Delete all data" and backup restore, in one place so no step can be skipped:
 *  1. in one tx: wipe every table but `connection`, run `fill` (restore's inserts), then `connections.removeAll()`,
 *     which deletes every connection row and cancels token and pending writes queued or in flight. It comes last, so
 *     a failure before it rolls the tx back, cancels no write and leaves the key alone;
 *     Once it commits, the data epoch moves on, so a sync or run that started before cannot write rows back
 *     through `forEpoch` (epoch.ts);
 *  2. destroy the token key. If that fails, the data is still replaced: the call rejects with
 *     Error("key_destroy_failed") (cause attached), never the bare error, so a caller can tell it from a failure
 *     that replaced nothing;
 *  3. `removeAll()` again, even if destroying failed. A write started while the key was being destroyed captured the
 *     post-wipe generation and may already have landed, label included, under the old key: this cancels or deletes it;
 *  4. VACUUM, outside the tx, so the file keeps no free pages from the old data. `secure_delete` has already zeroed
 *     the deleted content; this also drops the pages. It is best effort: the data is replaced by then, so a failed
 *     VACUUM (the SAH pool has no spare slot for its temp file, say) must not report the operation as failed.
 */
export async function replaceAllData(ctx: DbContext, fill: () => void = () => {}): Promise<void> {
  ctx.sql.tx(() => {
    wipeAllTables(ctx.sql);
    fill();
    ctx.db.connections.removeAll();
  });
  ctx.epoch++;
  try {
    await ctx.vault.destroy();
  } catch (e) {
    throw new KeyDestroyFailed(e);
  } finally {
    ctx.db.connections.removeAll();
    compact(ctx.sql);
  }
}

/** The data was replaced, but the token key could not be destroyed. */
export class KeyDestroyFailed extends Error {
  constructor(cause: unknown) {
    super("key_destroy_failed", { cause });
    this.name = "KeyDestroyFailed";
  }
}

function compact(sql: SqlDb): void {
  try {
    sql.exec("VACUUM");
  } catch {
    // secure_delete has zeroed the old content already; only the free pages stay
  }
}

/** Keeps the newest rate set and the one `ratesAt` picks for each UTC day with an observation. Returns rows deleted. */
function pruneFx(sql: SqlDb): number {
  const history = readFxHistory(sql);
  if (history.length === 0) return 0;
  const keep = new Set([history[history.length - 1].date]);
  for (const { at } of sql.all<{ at: number }>(
    `SELECT MIN(observed_at) AS at FROM price_observation GROUP BY observed_at / ${DAY_MS}`,
  )) {
    const set = ratesAt(history, at);
    if (set) keep.add(set.date);
  }
  return sql.run("DELETE FROM fx_rate WHERE date NOT IN (SELECT value FROM json_each(?))", [JSON.stringify([...keep])])
    .changes;
}

export function createMaintenance(ctx: DbContext): Maintenance {
  /** An empty build empties the TBR too: removing the last export must leave nothing behind. */
  const rebuildTbr = (now: number): ReturnType<Maintenance["rebuildTbr"]> =>
    ctx.sql.tx(() => {
      const db = ctx.db;
      const tracked = db.settings.get().trackedRetailers;
      const drafts = buildTbr({ items: db.wishlist.listForTbr(tracked), owned: db.owned.listFor(tracked), tracked });
      const { added, removed } = db.tbr.replaceAll(drafts, now);
      const tbrCount = ctx.sql.value<number>("SELECT count(*) FROM tbr_book WHERE is_internal = 0") ?? 0;
      return { added, removed, tbrCount };
    });

  const housekeeping = (now: number): HousekeepingReport =>
    ctx.sql.tx(() => {
      const sql = ctx.sql;
      const tracked = JSON.stringify(ctx.db.settings.get().trackedRetailers);
      // Retention counts successful syncs, not the clock (spec §10 #6): a retailer's row goes only once that
      // retailer's successful wishlist syncs have missed it for the whole window, measured back from the newest one.
      // With no successful sync since, nothing expires, so an idle week or a failing token loses nothing.
      // recordSyncAttempt always keeps the newest successful row. Export rows never expire here.
      // A source that lists only on-sale books (Chirp) drops a book whenever its sale ends, so its rows wait longer.
      const wishlistExpired = sql.run(
        `DELETE FROM wishlist_item AS w
          WHERE w.origin LIKE 'retailer:%'
            AND w.last_seen < (SELECT MAX(s.at) FROM wishlist_sync s WHERE s.ok = 1 AND 'retailer:' || s.retailer = w.origin)
                              - CASE WHEN w.partial_source = 1 THEN $onSaleOnly ELSE $full END`,
        { $onSaleOnly: RETENTION_ON_SALE_ONLY_MS, $full: RETENTION_MS },
      ).changes;
      // Tracked retailers' owned rows expire only after a full sync (contract decision 9).
      const ownedExpired = sql.run(
        "DELETE FROM owned_book WHERE retailer NOT IN (SELECT value FROM json_each(?)) AND last_seen < ?",
        [tracked, now - RETENTION_MS],
      ).changes;
      // Before the price prune, so prices of books that left with the expired items go too.
      if (wishlistExpired > 0) rebuildTbr(now);
      // Internal TBR rows count, so internal prices survive; mutes are ignored, so muted books keep their history.
      const observationsDeleted = sql.run(
        `DELETE FROM price_observation AS o
          WHERE NOT (o.retailer IN (SELECT value FROM json_each($tracked))
                     AND EXISTS (SELECT 1 FROM tbr_book t
                                  WHERE t.title = o.title AND t.authors = o.authors
                                    AND (t.format = 'any' OR t.format = o.format)))`,
        { $tracked: tracked },
      ).changes;
      const unknownsExpired = sql.run("DELETE FROM unknown_book WHERE marked_at <= ?", [now - UNKNOWN_TTL_MS]).changes;
      const fxDeleted = pruneFx(sql);
      return { observationsDeleted, unknownsExpired, wishlistExpired, ownedExpired, fxDeleted };
    });

  return {
    rebuildTbr,
    housekeeping,
    // `prev` is unused: Plan 5 handles a region change before saving. The rebuild runs first so the prune sees the
    // TBR the new settings give.
    afterSettingsSaved: (_prev, next, now) =>
      ctx.sql.tx(() => {
        rebuildTbr(now);
        housekeeping(now);
        ctx.db.unknowns.clear();
        ctx.db.tbr.clearIncompleteEnrichment(next.trackedRetailers);
      }),
    deleteAll: () => replaceAllData(ctx),
  };
}
