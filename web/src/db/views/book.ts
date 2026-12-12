/**
 * Book details (spec §8.5). Visibility applies except the mute condition: a muted book still shows its prices and kept
 * history, with `muted: true`. History points are converted at the rates of their own date.
 */
import { BookMatchIndex, RETAILERS, matchKey, priceSummary, ratesAt, toDisplayPrice } from "../../core";
import type * as C from "../../core";
import type { BookDetail, HistoryPoint, HistoryRange, Views } from "../api";
import type { DbContext } from "../context";
import { toObservation, toOwnedBook } from "../rows";
import {
  CONCRETE_FORMATS, compareOffers, offerOf, originsByMatchKey, selectVisible, viewContext, type ViewContext,
} from "./shared";

const D = 24 * 3_600_000;
const TBR_FORMATS: readonly C.FormatCode[] = [...CONCRETE_FORMATS, "any"];
const RANGE_DAYS: Readonly<Record<HistoryRange, number>> = { "90d": 90, "1y": 365, all: Infinity };

export function bookViews(ctx: DbContext): Pick<Views, "book"> {
  return {
    book(key: C.BookKey, o: { format?: C.ConcreteFormat; range: HistoryRange }): BookDetail | null {
      const vc = viewContext(ctx);
      const exact = [key.title, key.authors];

      const tbrFormats = ctx.sql
        .all<{ format: C.FormatCode }>(
          "SELECT DISTINCT format FROM tbr_book WHERE title = ? AND authors = ? AND is_internal = 0", exact,
        )
        .map((r) => r.format)
        .sort((a, b) => TBR_FORMATS.indexOf(a) - TBR_FORMATS.indexOf(b));
      const owned = ownedMatches(ctx, vc, key);
      const origins = originsByMatchKey(ctx, vc).get(matchKey(key)) ?? [];
      const observed =
        ctx.sql.value<number>(
          "SELECT EXISTS (SELECT 1 FROM price_observation WHERE title = ? AND authors = ? AND is_internal = 0)", exact,
        ) === 1;
      if (tbrFormats.length === 0 && !observed && owned.formats.length === 0 && origins.length === 0) return null;

      const active = selectVisible(ctx, vc, { kind: "active" }, { book: key, ignoreMute: true }).map((r) => offerOf(r, vc));
      const present = new Set<C.ConcreteFormat>(active.map((a) => a.observation.format));
      for (const f of tbrFormats) {
        if (f === "any") CONCRETE_FORMATS.forEach((c) => present.add(c));
        else present.add(f);
      }
      const formats = CONCRETE_FORMATS.filter((f) => present.has(f));
      const format =
        o.format ??
        tbrFormats.find((f): f is C.ConcreteFormat => f !== "any") ??
        [...active].sort(compareOffers)[0]?.observation.format ??
        "audiobook";

      // A key-level filter: the same rows selectVisible returns with `format` given.
      const offers = active.filter((a) => a.observation.format === format).sort(compareOffers);
      const allHistory =
        tbrFormats.includes("any") || tbrFormats.includes(format) ? visibleHistory(ctx, vc, key, format) : [];
      const since = vc.now - RANGE_DAYS[o.range] * D;

      return {
        title: key.title,
        authors: key.authors,
        imageUrl: coverOf(ctx, key, owned.exact),
        format,
        formats,
        tbrFormats,
        owned: owned.formats,
        origins,
        muted: ctx.sql.value<number>("SELECT muted FROM book_pref WHERE title = ? AND authors = ?", exact) === 1,
        offers,
        summary: priceSummary(offers, allHistory, vc.region, vc.fxHistory),
        history: historyByRetailer(allHistory.filter((h) => h.observedAt >= since), vc),
        range: o.range,
        ratesDate: vc.rates?.date ?? null,
      };
    },
  };
}

/** Every visible row (ignoring mute) of the key and format, oldest first. The caller has checked the TBR row. */
function visibleHistory(ctx: DbContext, vc: ViewContext, key: C.BookKey, format: C.ConcreteFormat): C.PriceObservation[] {
  return ctx.sql
    .all(
      `SELECT * FROM price_observation
        WHERE title = ? AND authors = ? AND format = ? AND is_internal = 0
          AND retailer IN (SELECT value FROM json_each(?))
        ORDER BY observed_at, id`,
      [key.title, key.authors, format, JSON.stringify(vc.tracked)],
    )
    .map(toObservation);
}

function historyByRetailer(rows: readonly C.PriceObservation[], vc: ViewContext): BookDetail["history"] {
  const byRetailer = new Map<C.RetailerCode, HistoryPoint[]>();
  for (const h of rows) {
    const rates = ratesAt(vc.fxHistory, h.observedAt);
    const point: HistoryPoint = {
      at: h.observedAt,
      current: toDisplayPrice({ amount: h.currentPrice, currency: h.currency }, vc.region, rates),
      list: toDisplayPrice({ amount: h.listPrice, currency: h.currency }, vc.region, rates),
      isHeartbeat: h.isHeartbeat,
    };
    const points = byRetailer.get(h.retailer);
    if (points) points.push(point);
    else byRetailer.set(h.retailer, [point]);
  }
  return RETAILERS.filter((r) => byRetailer.has(r)).map((retailer) => ({ retailer, points: byRetailer.get(retailer)! }));
}

/** Tracked retailers' owned rows that match the key (BookMatchIndex): distinct formats, and the exact matches. */
function ownedMatches(
  ctx: DbContext, vc: ViewContext, key: C.BookKey,
): { formats: BookDetail["owned"]; exact: C.OwnedBook[] } {
  const rows = ctx.sql
    .all("SELECT * FROM owned_book WHERE retailer IN (SELECT value FROM json_each(?))", [JSON.stringify(vc.tracked)])
    .map(toOwnedBook);
  const matches = new BookMatchIndex(rows).matches(key);
  const seen = new Set<string>();
  const formats: BookDetail["owned"] = [];
  for (const m of matches) {
    const id = `${m.retailer}\u001f${m.format}`;
    if (seen.has(id)) continue;
    seen.add(id);
    formats.push({ retailer: m.retailer, format: m.format });
  }
  formats.sort(byRetailerThenFormat);
  const exact = matches.filter((m) => m.title === key.title && m.authors === key.authors).sort(byRetailerThenFormat);
  return { formats, exact };
}

function byRetailerThenFormat(
  a: { retailer: C.RetailerCode; format: C.ConcreteFormat }, b: { retailer: C.RetailerCode; format: C.ConcreteFormat },
): number {
  return (
    RETAILERS.indexOf(a.retailer) - RETAILERS.indexOf(b.retailer) ||
    CONCRETE_FORMATS.indexOf(a.format) - CONCRETE_FORMATS.indexOf(b.format)
  );
}

/** The TBR cover, else the first exact-match owned row's cover in retailer order, else null. */
function coverOf(ctx: DbContext, key: C.BookKey, exactOwned: readonly C.OwnedBook[]): string | null {
  const tbr = ctx.sql.value<string | null>(
    "SELECT MAX(image_url) FROM tbr_book WHERE title = ? AND authors = ?", [key.title, key.authors],
  );
  return tbr ?? exactOwned.find((m) => m.imageUrl !== null)?.imageUrl ?? null;
}
