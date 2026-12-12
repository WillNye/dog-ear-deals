/**
 * The Deals screen (spec §8.2) and the run panel's "found so far" list. Prices are qualified at read time, so a
 * criteria change shows at once without new rows. Every page is cut from one fully ordered list: each sort ends in a
 * tiebreaker that is unique per card, so paging by offset never repeats or skips a card.
 */
import { RETAILERS, matchesSearch, searchTerms } from "../../core";
import type * as C from "../../core";
import type { DealSort, DealsPage, DealsQuery, EmptyReason, SortDir, Views } from "../api";
import type { DbContext } from "../context";
import { clampWindow } from "../rows";
import {
  CONCRETE_FORMATS, latestSucceededRunId, offerOf, selectVisible, toDealCards, viewContext, type ObservationRow,
} from "./shared";


interface Priced { offer: C.Offer; imageUrl: string | null; searchText: string }

export function dealsViews(ctx: DbContext): Pick<Views, "deals" | "offersForRun"> {
  return {
    deals(q: DealsQuery): DealsPage {
      const vc = viewContext(ctx);
      const latestRunId = latestSucceededRunId(ctx);
      let candidates: ObservationRow[] = [];
      if (q.mode === "all") candidates = selectVisible(ctx, vc, { kind: "active" });
      else if (latestRunId !== null) candidates = selectVisible(ctx, vc, { kind: "run", runId: latestRunId });

      const qualifying: Priced[] = [];
      for (const r of candidates) {
        const offer = offerOf(r, vc);
        if (offer.qualifies) qualifying.push({ offer, imageUrl: r.imageUrl, searchText: r.searchText });
      }

      const filtered = qualifying.filter(filterFor(q));
      const sorted = toDealCards(filtered).sort(comparatorFor(q.sort, q.dir));
      const { offset, limit } = clampWindow(q.window);
      const items = sorted.slice(offset, offset + limit);
      const total = sorted.length;

      let empty: EmptyReason | null = null;
      if (total === 0) {
        if (!hasTbr(ctx)) empty = "no_tbr";
        else if (latestRunId === null) empty = "no_check_yet";
        else if (qualifying.length > 0) empty = "filtered_out";
        else empty = "none_qualifying";
      }

      return {
        items, total, offset,
        facets: facetsOf(qualifying),
        empty, latestRunId, ratesDate: vc.rates?.date ?? null,
      };
    },

    offersForRun(runId: number): C.DealCard[] {
      const vc = viewContext(ctx);
      const offers = selectVisible(ctx, vc, { kind: "run", runId }).map((r) => ({ offer: offerOf(r, vc), imageUrl: r.imageUrl }));
      return toDealCards(offers).sort(comparatorFor("discount", "desc"));
    },
  };
}

function hasTbr(ctx: DbContext): boolean {
  return ctx.sql.value<number>("SELECT EXISTS (SELECT 1 FROM tbr_book WHERE is_internal = 0)") === 1;
}

/** Facets of the qualifying set, before any filter: custom deal types by name, retailers and formats in code order. */
function facetsOf(qualifying: readonly Priced[]): DealsPage["facets"] {
  const types = new Set<string>();
  const retailers = new Set<C.RetailerCode>();
  const formats = new Set<C.ConcreteFormat>();
  for (const { offer } of qualifying) {
    const o = offer.observation;
    if (o.customDeal) types.add(o.customDeal.type);
    retailers.add(o.retailer);
    formats.add(o.format);
  }
  return {
    customDealTypes: [...types].sort(compareCode),
    retailers: RETAILERS.filter((r) => retailers.has(r)),
    formats: CONCRETE_FORMATS.filter((f) => formats.has(f)),
  };
}

/** Search, formats, retailers, deal type, then max price. An absent or empty list does not filter. */
function filterFor(q: DealsQuery): (p: Priced) => boolean {
  const terms = q.search ? searchTerms(q.search) : [];
  const formats = q.formats?.length ? new Set(q.formats) : null;
  const retailers = q.retailers?.length ? new Set(q.retailers) : null;
  const dealType = q.dealType;
  const maxPrice = q.maxPrice;
  return ({ offer, searchText }) => {
    const o = offer.observation;
    if (terms.length && !matchesSearch(searchText, terms)) return false;
    if (formats && !formats.has(o.format)) return false;
    if (retailers && !retailers.has(o.retailer)) return false;
    if (dealType) {
      if ("exclude" in dealType ? o.customDeal !== null : o.customDeal?.type !== dealType.only) return false;
    }
    if (maxPrice !== undefined && !o.customDeal?.overridePriceEnforcement && !offer.price.unconvertible) {
      if (offer.price.display.amount > maxPrice) return false;
    }
    return true;
  };
}

const collator = new Intl.Collator("en", { sensitivity: "accent" });

/** Code-unit order: total and locale-independent. */
function compareCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Case-insensitive, with code-unit order deciding between strings that differ only in case. */
function compareText(a: string, b: string): number {
  return collator.compare(a, b) || compareCode(a, b);
}

function compareTitleAuthors(a: C.DealCard, b: C.DealCard): number {
  return collator.compare(a.title, b.title) || collator.compare(a.authors, b.authors);
}

/** Title, authors and format, ascending. Unique per card, so the whole order is total. */
function tieBreak(a: C.DealCard, b: C.DealCard): number {
  return (
    compareTitleAuthors(a, b) ||
    CONCRETE_FORMATS.indexOf(a.format) - CONCRETE_FORMATS.indexOf(b.format) ||
    compareText(a.title, b.title) ||
    compareText(a.authors, b.authors)
  );
}

function comparatorFor(sort: DealSort, dir: SortDir): (a: C.DealCard, b: C.DealCard) => number {
  const sign = dir === "asc" ? 1 : -1;
  const primary = (a: C.DealCard, b: C.DealCard): number => {
    switch (sort) {
      case "discount":
        return sign * (a.best.discountPct - b.best.discountPct);
      case "price": {
        const pa = a.best.price;
        const pb = b.best.price;
        // Unconvertible prices go last in both directions, grouped by their charged currency.
        if (pa.unconvertible !== pb.unconvertible) return pa.unconvertible ? 1 : -1;
        if (pa.display.currency !== pb.display.currency) return compareCode(pa.display.currency, pb.display.currency);
        return sign * (pa.display.amount - pb.display.amount);
      }
      case "title":
        return sign * compareTitleAuthors(a, b);
      case "found":
        return sign * (a.best.foundAt - b.best.foundAt);
      case "retailer":
        return sign * (RETAILERS.indexOf(a.best.observation.retailer) - RETAILERS.indexOf(b.best.observation.retailer));
    }
  };
  return (a, b) => primary(a, b) || tieBreak(a, b);
}
