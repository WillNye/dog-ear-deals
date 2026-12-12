/**
 * The wishlist screen (contract §3.4): every non-internal TBR row with its current origins, mute flag, first-added
 * time and best qualifying deal, plus the TBR totals.
 *
 * One call reads each source once: the current origins, one pass over wishlist_item (origins and addedAt per key),
 * all non-internal TBR rows (the totals come from the same read), and the visible active offers. Filters, the sort and
 * the window then run in TypeScript over the whole result, so the total is exact and every page comes from one total
 * order.
 */
import { exactKey, matchesSearch, searchTerms } from "../../core";
import type * as C from "../../core";
import type { OriginView, TbrTotals, Views, WishlistPage, WishlistQuery, WishlistRow } from "../api";
import type { DbContext } from "../context";
import { clampWindow } from "../rows";
import { compareOffers, currentOrigins, offerOf, selectVisible, toDealCards, type ViewContext, viewContext } from "./shared";

type BestDeal = NonNullable<WishlistRow["bestDeal"]>;

interface TbrRow {
  title: string;
  authors: string;
  format: C.FormatCode;
  image_url: string | null;
  match_key: string;
  search_text: string;
  muted: number;
}

/** A book's current origins (currentOrigins order) and the earliest firstSeen among their rows for it. */
interface OriginEntry {
  origins: OriginView[];
  addedAt: number;
}

/** Case-insensitive first (as `COLLATE NOCASE` for ASCII), then exact, so equal-looking strings still order. */
function compareText(a: string, b: string): number {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la !== lb) return la < lb ? -1 : 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

/** Title, authors, format: the tbr_book primary key, so the order is total. */
function compareBook(a: WishlistRow, b: WishlistRow): number {
  return compareText(a.title, b.title) || compareText(a.authors, b.authors) || compareText(a.format, b.format);
}

/** The sort key, ascending. Under "discount" both rows have a deal (rows without one are placed before this runs). */
function primaryComparator(sort: WishlistQuery["sort"]): (a: WishlistRow, b: WishlistRow) => number {
  switch (sort) {
    case "title":
      return (a, b) => compareText(a.title, b.title) || compareText(a.authors, b.authors);
    case "author":
      return (a, b) => compareText(a.authors, b.authors) || compareText(a.title, b.title);
    case "added":
      return (a, b) => a.addedAt - b.addedAt;
    case "discount":
      return (a, b) => a.bestDeal!.discountPct - b.bestDeal!.discountPct;
  }
}

/** The sort key in `dir`. Under "discount", rows without a deal come last in both directions. Ties break by title,
 *  authors and format, always ascending. */
function comparator(q: WishlistQuery): (a: WishlistRow, b: WishlistRow) => number {
  const primary = primaryComparator(q.sort);
  const sign = q.dir === "desc" ? -1 : 1;
  return (a, b) => {
    if (q.sort === "discount") {
      if (a.bestDeal === null || b.bestDeal === null) {
        if (a.bestDeal === null && b.bestDeal === null) return compareBook(a, b);
        return a.bestDeal === null ? 1 : -1;
      }
    }
    return sign * primary(a, b) || compareBook(a, b);
  };
}

/** exactKey(book) + format → the card's best offer, over the visible active offers (muted books have none). */
function bestOffers(ctx: DbContext, vc: ViewContext): Map<string, C.Offer> {
  const cards = toDealCards(
    selectVisible(ctx, vc, { kind: "active" }).map((r) => ({ offer: offerOf(r, vc), imageUrl: r.imageUrl })),
  );
  return new Map(cards.map((c) => [`${exactKey(c)}\u001f${c.format}`, c.best]));
}

function bestDealFor(row: TbrRow, best: Map<string, C.Offer>): BestDeal | null {
  const key = exactKey(row);
  const formats: C.ConcreteFormat[] = row.format === "any" ? ["audiobook", "ebook"] : [row.format];
  let offer: C.Offer | null = null;
  for (const f of formats) {
    const o = best.get(`${key}\u001f${f}`);
    if (o && (offer === null || compareOffers(o, offer) < 0)) offer = o;
  }
  return offer ? { retailer: offer.observation.retailer, price: offer.price, discountPct: offer.discountPct } : null;
}

/**
 * match_key → its current origins and addedAt, in one pass over wishlist_item. The same rule as `originsByMatchKey`
 * (only current origins, in currentOrigins order), built from the origins the caller already read.
 */
function originIndex(ctx: DbContext, origins: readonly OriginView[]): Map<string, OriginEntry> {
  const rank = new Map(origins.map((o, i) => [o.origin as string, i]));
  const out = new Map<string, OriginEntry>();
  for (const r of ctx.sql.all<{ match_key: string; origin: string; first_seen: number }>(
    "SELECT match_key, origin, MIN(first_seen) AS first_seen FROM wishlist_item GROUP BY match_key, origin",
  )) {
    const i = rank.get(r.origin);
    if (i === undefined) continue;
    const entry = out.get(r.match_key);
    if (entry) {
      entry.origins.push(origins[i]);
      entry.addedAt = Math.min(entry.addedAt, r.first_seen);
    } else {
      out.set(r.match_key, { origins: [origins[i]], addedAt: r.first_seen });
    }
  }
  for (const e of out.values()) e.origins.sort((a, b) => rank.get(a.origin)! - rank.get(b.origin)!);
  return out;
}

/** Every non-internal TBR row with its exact-spelling mute flag. */
function readTbr(ctx: DbContext): TbrRow[] {
  return ctx.sql.all<TbrRow>(
    `SELECT t.title, t.authors, t.format, t.image_url, t.match_key, t.search_text, COALESCE(p.muted, 0) AS muted
       FROM tbr_book t LEFT JOIN book_pref p ON p.title = t.title AND p.authors = t.authors
      WHERE t.is_internal = 0`,
  );
}

/**
 * One pass over the TBR rows. A book is a match_key, the key dedupe, origins and the export counts use, so formats and
 * author spellings of one book count once. A book is muted when every spelling of it is muted (mute is per exact
 * title and authors, so a spelling left unmuted still shows deals).
 */
function totalsOf(rows: readonly TbrRow[], index: Map<string, OriginEntry>): TbrTotals {
  const allMuted = new Map<string, boolean>();
  for (const r of rows) allMuted.set(r.match_key, (allMuted.get(r.match_key) ?? true) && r.muted === 1);
  let multiList = 0;
  let muted = 0;
  for (const [key, m] of allMuted) {
    if ((index.get(key)?.origins.length ?? 0) >= 2) multiList++;
    if (m) muted++;
  }
  return { tbr: allMuted.size, multiList, muted };
}

export function wishlistViews(ctx: DbContext): Pick<Views, "wishlist" | "tbrTotals"> {
  return {
    wishlist(q) {
      const vc = viewContext(ctx);
      const origins = currentOrigins(ctx, vc);
      const index = originIndex(ctx, origins);
      const tbr = readTbr(ctx);

      const terms = q.search ? searchTerms(q.search) : [];
      const formats = q.formats && q.formats.length > 0 ? new Set<C.FormatCode>(q.formats) : null;
      const candidates = tbr.filter(
        (r) =>
          (terms.length === 0 || matchesSearch(r.search_text, terms)) &&
          (formats === null || formats.has(r.format)) &&
          (q.muted === "only" ? r.muted === 1 : q.muted === "exclude" ? r.muted === 0 : true),
      );

      const best = candidates.length > 0 ? bestOffers(ctx, vc) : new Map<string, C.Offer>();
      let rows: WishlistRow[] = candidates.map((r) => {
        const entry = index.get(r.match_key);
        return {
          title: r.title,
          authors: r.authors,
          format: r.format,
          imageUrl: r.image_url,
          origins: entry ? [...entry.origins] : [],
          muted: r.muted === 1,
          bestDeal: bestDealFor(r, best),
          addedAt: entry?.addedAt ?? 0, // 0 when no current origin holds the book
        };
      });
      if (q.origin !== undefined) rows = rows.filter((r) => r.origins.some((o) => o.origin === q.origin));
      if (q.multiList) rows = rows.filter((r) => r.origins.length >= 2);
      if (q.withDeal) rows = rows.filter((r) => r.bestDeal !== null);
      rows.sort(comparator(q));

      const w = clampWindow(q.window);
      let empty: WishlistPage["empty"] = null;
      if (rows.length === 0) empty = tbr.length === 0 ? "no_tbr" : "filtered_out";
      return {
        items: rows.slice(w.offset, w.offset + w.limit),
        total: rows.length,
        offset: w.offset,
        totals: totalsOf(tbr, index),
        origins,
        empty,
      };
    },

    tbrTotals() {
      return totalsOf(readTbr(ctx), originIndex(ctx, currentOrigins(ctx, viewContext(ctx))));
    },
  };
}
