/**
 * Price observations (spec §6.4). Rows are append-only here: history is never rewritten, and muting a book (a
 * book_pref row) never touches it. Every row keeps the currency it was charged in.
 */
import { CURRENCY_DIGITS, observationKey } from "../../core";
import type * as C from "../../core";
import type { PriceRepo } from "../api";
import type { DbContext } from "../context";
import { toObservation } from "../rows";

const isMinor = (v: unknown): boolean => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isCurrency = (v: unknown): v is C.CurrencyCode => typeof v === "string" && Object.hasOwn(CURRENCY_DIGITS, v);

/** An unparseable amount is never stored as 0, and a price never takes a guessed currency. No row data in the error. */
function assertStorable(o: C.NewObservation): void {
  if (!isMinor(o.listPrice) || !isMinor(o.currentPrice) || !isCurrency(o.currency)) {
    throw new Error("invalid price observation");
  }
}

/**
 * The newest row per key: the distinct keys, then one index seek per key for its newest row (observed_at, then id).
 * Ranking all of history with ROW_NUMBER sorts every row instead, about ten times slower at a year of history.
 * The internal filter runs before choosing (get_active_deals.sql), so internal rows never compete. The two forms are
 * literal SQL, never a bound flag in the WHERE: a bound `OR` keeps the planner off the partial index.
 */
const activeSql = (includeInternal: boolean): string => {
  const internal = includeInternal ? "" : "AND q.is_internal = 0";
  return `SELECT p.* FROM (SELECT DISTINCT title, authors, retailer, format FROM price_observation
                            ${includeInternal ? "" : "WHERE is_internal = 0"}) k
            JOIN price_observation p ON p.id = (
              SELECT q.id FROM price_observation q
               WHERE q.title = k.title AND q.authors = k.authors AND q.retailer = k.retailer AND q.format = k.format
                     ${internal}
               ORDER BY q.observed_at DESC, q.id DESC LIMIT 1)
           ORDER BY p.id`;
};
const ACTIVE_SQL = { internal: activeSql(true), public: activeSql(false) };

export function createPriceRepo(ctx: DbContext): PriceRepo {
  return {
    active({ includeInternal }) {
      const rows = ctx.sql.all(includeInternal ? ACTIVE_SQL.internal : ACTIVE_SQL.public);
      const out = new Map<C.ObservationKey, C.PriceObservation>();
      for (const r of rows) {
        const o = toObservation(r);
        out.set(observationKey(o), o);
      }
      return out;
    },

    /**
     * Inserts every row in one transaction and returns the number inserted. Each row keeps the currency it was
     * charged in. Throws `Error("invalid price observation")`, inserting nothing from the batch, when any row's
     * `listPrice` or `currentPrice` is not a non-negative safe integer (minor units) or its `currency` is not a known
     * CurrencyCode. An unparseable price is never stored as 0. The message carries no row data.
     */
    insert(rows) {
      for (const o of rows) assertStorable(o);
      const { sql } = ctx;
      return sql.tx(() => {
        let n = 0;
        for (const o of rows) {
          n += sql.run(
            `INSERT INTO price_observation(run_id, retailer, title, authors, format, currency, list_price, current_price,
                                           observed_at, is_internal, is_heartbeat, product_url, custom_deal_type,
                                           custom_deal_details, override_price_enforcement)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [o.runId, o.retailer, o.title, o.authors, o.format, o.currency, o.listPrice, o.currentPrice, o.observedAt,
              o.isInternal, o.isHeartbeat, o.productUrl, o.customDeal?.type ?? null, o.customDeal?.details ?? null,
              o.customDeal?.overridePriceEnforcement ?? false],
          ).changes;
        }
        return n;
      });
    },
  };
}
