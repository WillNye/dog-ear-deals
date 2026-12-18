/**
 * The only snake_case ↔ domain mapping. Booleans are stored as 0/1; JSON columns are parsed here.
 */
import { RETAILERS, matchKey, searchText } from "../core";
import type * as C from "../core";
import type { Window } from "./api";
import type { Row, SqlDb } from "./driver";

const str = (v: unknown): string => v as string;
const num = (v: unknown): number => v as number;
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : (v as string));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : (v as number));
const bool = (v: unknown): boolean => v === 1;

export function toLibraryExport(r: Row): C.LibraryExport {
  return {
    id: num(r.id),
    kind: str(r.kind) as C.LibraryExportKind,
    displayName: str(r.display_name),
    filename: str(r.filename),
    importedAt: num(r.imported_at),
    totalRows: num(r.total_rows),
    toReadRows: num(r.to_read_rows),
  };
}

export function toWishlistItem(r: Row): C.WishlistItem {
  return {
    origin: str(r.origin) as C.WishlistOrigin,
    title: str(r.title),
    authors: str(r.authors),
    format: str(r.format) as C.FormatCode,
    audiobookIsbn: strOrNull(r.audiobook_isbn),
    ebookAsin: strOrNull(r.ebook_asin),
    imageUrl: strOrNull(r.image_url),
    firstSeen: num(r.first_seen),
    lastSeen: num(r.last_seen),
  };
}

/** `audiobookListPrice` comes from the minor + currency pair, else null. */
export function toTbrBook(r: Row): C.TbrBook {
  const minor = numOrNull(r.audiobook_list_price_minor);
  const currency = strOrNull(r.audiobook_list_price_currency);
  return {
    title: str(r.title),
    authors: str(r.authors),
    format: str(r.format) as C.FormatCode,
    isInternal: bool(r.is_internal),
    ebookAsin: strOrNull(r.ebook_asin),
    audiobookIsbn: strOrNull(r.audiobook_isbn),
    imageUrl: strOrNull(r.image_url),
    audiobookListPrice: minor !== null && currency !== null ? { amount: minor, currency: currency as C.CurrencyCode } : null,
    enrichedAt: numOrNull(r.enriched_at),
  };
}

export function toOwnedBook(r: Row): C.OwnedBook {
  return {
    retailer: str(r.retailer) as C.RetailerCode,
    title: str(r.title),
    authors: str(r.authors),
    format: str(r.format) as C.ConcreteFormat,
    ebookAsin: strOrNull(r.ebook_asin),
    audiobookIsbn: strOrNull(r.audiobook_isbn),
    imageUrl: strOrNull(r.image_url),
    firstSeen: num(r.first_seen),
    lastSeen: num(r.last_seen),
  };
}

/** `customDeal` is null iff `custom_deal_type` IS NULL. */
export function toObservation(r: Row): C.PriceObservation {
  const dealType = strOrNull(r.custom_deal_type);
  return {
    id: num(r.id),
    runId: num(r.run_id),
    retailer: str(r.retailer) as C.RetailerCode,
    title: str(r.title),
    authors: str(r.authors),
    format: str(r.format) as C.ConcreteFormat,
    currency: str(r.currency) as C.CurrencyCode,
    listPrice: num(r.list_price),
    currentPrice: num(r.current_price),
    observedAt: num(r.observed_at),
    isInternal: bool(r.is_internal),
    isHeartbeat: bool(r.is_heartbeat),
    productUrl: strOrNull(r.product_url),
    customDeal:
      dealType === null
        ? null
        : { type: dealType, details: strOrNull(r.custom_deal_details), overridePriceEnforcement: bool(r.override_price_enforcement) },
  };
}

/** `summary` is parsed JSON; `resume` is opaque and returned verbatim. */
export function toRun(r: Row): C.Run {
  const summary = strOrNull(r.summary);
  return {
    id: num(r.id),
    startedAt: num(r.started_at),
    updatedAt: num(r.updated_at),
    finishedAt: numOrNull(r.finished_at),
    status: str(r.status) as C.RunStatus,
    error: strOrNull(r.error),
    summary: summary === null ? null : (JSON.parse(summary) as C.RunSummary),
    resume: strOrNull(r.resume),
  };
}

/** The derived columns of a book row. */
export function bookColumns(b: C.BookKey): { match_key: string; search_text: string } {
  return { match_key: matchKey(b), search_text: searchText(b) };
}

/** Every stored rate set, grouped by date, ascending. */
export function readFxHistory(sql: SqlDb): C.FxRateSet[] {
  const out: C.FxRateSet[] = [];
  let current: { date: string; perEur: Partial<Record<C.CurrencyCode, number>> } | null = null;
  for (const r of sql.all<{ date: string; currency: string; per_eur: number }>(
    "SELECT date, currency, per_eur FROM fx_rate ORDER BY date, currency",
  )) {
    if (!current || current.date !== r.date) {
      current = { date: r.date, perEur: {} };
      out.push(current);
    }
    current.perEur[r.currency as C.CurrencyCode] = r.per_eur;
  }
  return out;
}

/** offset → max(0, floor); limit → floor, clamped to 1..500. */
export function clampWindow(w: Window): Window {
  const offset = Number.isFinite(w.offset) ? Math.max(0, Math.floor(w.offset)) : 0;
  const limit = Number.isNaN(w.limit) ? 1 : Math.min(500, Math.max(1, Math.floor(w.limit)));
  return { offset, limit };
}

export type SyncTable = "wishlist_sync" | "library_sync";
const SYNC_TABLES: readonly SyncTable[] = ["wishlist_sync", "library_sync"];
const SYNC_HISTORY = 20;

function syncTable(t: SyncTable): SyncTable {
  if (!SYNC_TABLES.includes(t)) throw new Error("unknown sync table");
  return t;
}

/**
 * Records one attempt and keeps the newest 20 per retailer. The newest successful attempt and the newest successful
 * full attempt are always kept too, whatever their age: `lastOkAt` (OwnedRepo.hasStoredCopy) and `lastFullOkAt` must
 * not vanish after a run of failures while the stored copy they describe still exists.
 */
export function recordSyncAttempt(sql: SqlDb, table: SyncTable, a: C.SyncAttempt): void {
  const t = syncTable(table);
  sql.tx(() => {
    sql.run(`INSERT INTO ${t}(retailer, at, ok, kind, count, details) VALUES (?, ?, ?, ?, ?, ?)`, [
      a.retailer, a.at, a.ok, a.kind, a.count, a.details,
    ]);
    sql.run(
      `DELETE FROM ${t} WHERE retailer = $r
         AND id NOT IN (SELECT id FROM ${t} WHERE retailer = $r ORDER BY at DESC, id DESC LIMIT ${SYNC_HISTORY})
         AND id NOT IN (SELECT id FROM ${t} WHERE retailer = $r AND ok = 1 ORDER BY at DESC, id DESC LIMIT 1)
         AND id NOT IN (SELECT id FROM ${t} WHERE retailer = $r AND ok = 1 AND kind = 'full'
                         ORDER BY at DESC, id DESC LIMIT 1)`,
      { $r: a.retailer },
    );
  });
}

/** One status per RETAILERS entry, in order. The latest attempt gives lastAttemptAt, lastAttemptOk and details. */
export function syncStatusFrom(sql: SqlDb, table: SyncTable): C.SyncStatus[] {
  const t = syncTable(table);
  type Agg = { retailer: string; last_ok: number | null; last_full_ok: number | null };
  type Last = { retailer: string; at: number; ok: number; details: string | null };
  const agg = new Map(
    sql.all<Agg>(
      `SELECT retailer, MAX(CASE WHEN ok = 1 THEN at END) AS last_ok,
              MAX(CASE WHEN ok = 1 AND kind = 'full' THEN at END) AS last_full_ok
         FROM ${t} GROUP BY retailer`,
    ).map((r) => [r.retailer, r]),
  );
  const last = new Map(
    sql.all<Last>(
      `SELECT retailer, at, ok, details FROM
         (SELECT retailer, at, ok, details,
                 ROW_NUMBER() OVER (PARTITION BY retailer ORDER BY at DESC, id DESC) AS rn FROM ${t})
       WHERE rn = 1`,
    ).map((r) => [r.retailer, r]),
  );
  return RETAILERS.map((retailer) => {
    const a = agg.get(retailer);
    const l = last.get(retailer);
    return {
      retailer,
      lastOkAt: a?.last_ok ?? null,
      lastFullOkAt: a?.last_full_ok ?? null,
      lastAttemptAt: l?.at ?? null,
      lastAttemptOk: l ? l.ok === 1 : null,
      details: l?.details ?? null,
    };
  });
}

/** The wishlist origin of an export: `export:<id>`. */
export function originOf(exportId: number): C.WishlistOrigin {
  return `export:${exportId}`;
}
