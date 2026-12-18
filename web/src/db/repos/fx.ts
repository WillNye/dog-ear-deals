/** ECB reference rates per day. EUR is implicitly 1 and never stored. */
import { CURRENCY_DIGITS } from "../../core";
import type * as C from "../../core";
import type { FxRepo } from "../api";
import type { DbContext } from "../context";
import { readFxHistory } from "../rows";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isCurrency = (v: string): v is C.CurrencyCode => Object.hasOwn(CURRENCY_DIGITS, v);

/** A zero, negative or non-numeric rate would turn every conversion into garbage, so the set is refused whole. */
function assertStorable(r: C.FxRateSet): void {
  const ok = DATE.test(r.date)
    && Object.entries(r.perEur).every(([c, v]) => isCurrency(c) && typeof v === "number" && Number.isFinite(v) && v > 0);
  if (!ok) throw new Error("invalid exchange rates");
}

export function createFxRepo(ctx: DbContext): FxRepo {
  return {
    /**
     * Replaces every stored rate for `r.date` with `r`'s non-EUR rates, stamped `fetchedAt`.
     * A set with no non-EUR rates is a no-op: it never wipes rates already stored for that date.
     * Throws `Error("invalid exchange rates")`, writing nothing, when the date is not YYYY-MM-DD or any rate has an
     * unknown currency or is not a finite number above 0. The message carries no rate data.
     */
    upsert(r, fetchedAt) {
      assertStorable(r);
      const rates = Object.entries(r.perEur).filter(([currency]) => currency !== "EUR");
      if (rates.length === 0) return;
      const { sql } = ctx;
      sql.tx(() => {
        sql.run("DELETE FROM fx_rate WHERE date = ?", [r.date]);
        for (const [currency, perEur] of rates) {
          sql.run("INSERT INTO fx_rate(date, currency, per_eur, fetched_at) VALUES (?, ?, ?, ?)", [
            r.date, currency, perEur, fetchedAt,
          ]);
        }
      });
    },

    latest() {
      const rows = ctx.sql.all<{ date: string; currency: C.CurrencyCode; per_eur: number }>(
        "SELECT date, currency, per_eur FROM fx_rate WHERE date = (SELECT MAX(date) FROM fx_rate) ORDER BY currency",
      );
      if (rows.length === 0) return null;
      const perEur: Partial<Record<C.CurrencyCode, number>> = {};
      for (const x of rows) perEur[x.currency] = x.per_eur;
      return { date: rows[0]!.date, perEur };
    },

    lastFetchedAt() {
      return ctx.sql.value<number | null>("SELECT MAX(fetched_at) FROM fx_rate") ?? null;
    },

    history() {
      return readFxHistory(ctx.sql);
    },
  };
}
