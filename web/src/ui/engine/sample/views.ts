/** Read-side queries of the sample engine: Deals, Wishlist, Library, Book details, exports. */
import { RETAILERS, RETAILER_LABEL } from "../../../core";
import type {
  BookDetail, BookKey, ConcreteFormat, DealCard, DealsPage, DealsQuery, DisplayPrice, ExportRemovalPreview, ExportView,
  HistoryPoint, HistoryRange, LibraryQuery, LibraryRetailerSummary, Offer, OriginView, OwnedBook, Page, PriceObservation,
  RetailerCode, Run, SyncStatus, TbrTotals, Window, WishlistOrigin, WishlistPage, WishlistQuery, WishlistRow,
} from "../../../engine/api";
import { discountPct, isQualifying, toDisplayPrice } from "./money";
import { lastChange, lastPoint, pointAt, pointCount, type StoredSeries } from "./prices";
import { buildTbrRows, ownedBooks, type SampleState, type TbrRow } from "./state";
import { exactKey, matchKey, matchesSearch, searchText } from "./text";
import { DAY, worldFor } from "./world";

export interface VisibleOffer { row: TbrRow; series: StoredSeries; offer: Offer; newInLatest: boolean }
export interface Derived {
  rows: TbrRow[];
  rowsByMk: Map<string, TbrRow[]>;
  origins: Map<WishlistOrigin, OriginView>;
  originsByMk: Map<string, Set<WishlistOrigin>>;
  offers: VisibleOffer[];               // active offers of visible series, qualifying or not
  owned: OwnedBook[];
  lastSucceeded: Run | null;
  ratesDate: string;
}

export function ratesDateOf(state: SampleState): string {
  return new Date(state.epoch - DAY).toISOString().slice(0, 10);
}

export function lastSucceeded(state: SampleState): Run | null {
  let best: Run | null = null;
  for (const r of state.runs) if (r.status === "succeeded" && (!best || r.startedAt > best.startedAt)) best = r;
  return best;
}

export function originLabel(state: SampleState, origin: WishlistOrigin): string {
  if (origin.startsWith("export:")) {
    const id = Number(origin.slice(7));
    return state.exports.find((e) => e.id === id)?.displayName ?? "Removed list";
  }
  return `${RETAILER_LABEL[origin.slice(9) as RetailerCode]} wishlist`;
}

export function derive(state: SampleState): Derived {
  const world = worldFor(state.seed);
  const rows = buildTbrRows(state, world);
  const rowsByMk = new Map<string, TbrRow[]>();
  for (const r of rows) rowsByMk.set(r.mk, [...(rowsByMk.get(r.mk) ?? []), r]);

  const origins = new Map<WishlistOrigin, OriginView>();
  for (const e of state.exports.slice().sort((x, y) => x.importedAt - y.importedAt || x.id - y.id)) {
    origins.set(`export:${e.id}`, { origin: `export:${e.id}`, kind: "export", label: e.displayName });
  }
  const originsByMk = new Map<string, Set<WishlistOrigin>>();
  const note = (b: BookKey, o: WishlistOrigin) => {
    const mk = matchKey(b);
    if (!originsByMk.has(mk)) originsByMk.set(mk, new Set());
    originsByMk.get(mk)!.add(o);
  };
  for (const e of state.exports) for (const item of e.items) note(item, `export:${e.id}`);
  for (const r of state.settings.trackedRetailers) {
    const items = state.wishlists[r];
    if (!items) continue;
    origins.set(`retailer:${r}`, { origin: `retailer:${r}`, kind: "retailer", label: originLabel(state, `retailer:${r}`) });
    for (const item of items) note(item, `retailer:${r}`);
  }

  const last = lastSucceeded(state);
  const muted = new Set(state.muted);
  const tracked = new Set(state.settings.trackedRetailers);
  const rowsByEk = new Map<string, TbrRow[]>();
  for (const r of rows) rowsByEk.set(r.ek, [...(rowsByEk.get(r.ek) ?? []), r]);
  const ratesDate = ratesDateOf(state);
  const offers: VisibleOffer[] = [];
  state.series.forEach((s, i) => {
    if (!tracked.has(s.r)) return;
    const ek = exactKey({ title: s.t, authors: s.a });
    if (muted.has(ek)) return;
    const row = rowsByEk.get(ek)?.find((r) => r.format === "any" || r.format === s.f);
    if (!row) return;
    const offer = offerOf(state, s, i, ratesDate);
    if (!offer) return;
    const change = lastChange(s, state.epoch);
    offers.push({ row, series: s, offer, newInLatest: !!last && !!change && change.runId === last.id });
  });

  const owned: OwnedBook[] = [];
  for (const r of RETAILERS) owned.push(...ownedBooks(state, r, world));
  return { rows, rowsByMk, origins, originsByMk, offers, owned, lastSucceeded: last, ratesDate };
}

export function offerOf(state: SampleState, s: StoredSeries, index: number, ratesDate: string): Offer | null {
  const last = lastPoint(s, state.epoch);
  if (!last) return null;
  const change = lastChange(s, state.epoch) ?? last;
  const observation: PriceObservation = {
    id: index * 100_000 + pointCount(s) - 1, runId: last.runId, title: s.t, authors: s.a, retailer: s.r, format: s.f,
    currency: s.c, listPrice: s.l, currentPrice: last.price, observedAt: last.at, isInternal: false, isHeartbeat: last.hb,
    productUrl: s.u, customDeal: last.price < s.l ? s.d : null,
  };
  const region = state.settings.region;
  const price = toDisplayPrice({ amount: last.price, currency: s.c }, region, ratesDate);
  const list = toDisplayPrice({ amount: s.l, currency: s.c }, region, ratesDate);
  const pct = discountPct(s.l, last.price);
  const qualifies = isQualifying(
    { price, discountPct: pct, overridePriceEnforcement: observation.customDeal?.overridePriceEnforcement ?? false },
    state.settings.criteria,
  );
  return { observation, price, list, discountPct: pct, qualifies, foundAt: change.at };
}

export function comparePrice(a: DisplayPrice, b: DisplayPrice): number {
  if (a.unconvertible !== b.unconvertible) return a.unconvertible ? 1 : -1;
  return a.display.amount - b.display.amount;
}

const page = <T>(items: T[], w: Window): Page<T> => ({
  items: items.slice(w.offset, w.offset + Math.min(500, w.limit)), total: items.length, offset: w.offset,
});

// ---- Deals ------------------------------------------------------------------------------------------------------------
const cardKey = (ek: string, format: ConcreteFormat) => `${ek}\u001f${format}`;

function toCards(offers: VisibleOffer[]): DealCard[] {
  const groups = new Map<string, VisibleOffer[]>();
  for (const o of offers) {
    const k = cardKey(o.row.ek, o.series.f);
    groups.set(k, [...(groups.get(k) ?? []), o]);
  }
  return [...groups.values()].map((g) => {
    const sorted = g.map((x) => x.offer).sort((a, b) => comparePrice(a.price, b.price));
    return { title: g[0].row.title, authors: g[0].row.authors, format: g[0].series.f, imageUrl: null, best: sorted[0], others: sorted.slice(1) };
  });
}

/** The card for one book and format from every active qualifying offer, or null. */
export function cardFor(d: Derived, ek: string, format: ConcreteFormat): DealCard | null {
  const offers = d.offers.filter((o) => o.offer.qualifies && o.row.ek === ek && o.series.f === format);
  return toCards(offers)[0] ?? null;
}

export function deals(d: Derived, q: DealsQuery): DealsPage {
  const qualifying = d.offers.filter((o) => o.offer.qualifies);
  let base = qualifying;
  if (q.mode === "latest") {
    const fresh = new Set(qualifying.filter((o) => o.newInLatest).map((o) => cardKey(o.row.ek, o.series.f)));
    base = qualifying.filter((o) => fresh.has(cardKey(o.row.ek, o.series.f)));
  }
  const facets = {
    customDealTypes: [...new Set(base.map((o) => o.offer.observation.customDeal?.type).filter((t): t is string => !!t))].sort(),
    retailers: RETAILERS.filter((r) => base.some((o) => o.series.r === r)),
    formats: (["audiobook", "ebook"] as const).filter((f) => base.some((o) => o.series.f === f)),
  };
  const filtered = base.filter((o) => {
    if (!matchesSearch(o.row.search, q.search)) return false;
    if (q.formats?.length && !q.formats.includes(o.series.f)) return false;
    if (q.retailers?.length && !q.retailers.includes(o.series.r)) return false;
    const deal = o.offer.observation.customDeal;
    if (q.dealType && "exclude" in q.dealType && deal) return false;
    if (q.dealType && "only" in q.dealType && deal?.type !== q.dealType.only) return false;
    if (q.maxPrice !== undefined && !o.offer.price.unconvertible && o.offer.price.display.amount > q.maxPrice) return false;
    return true;
  });
  const cards = toCards(filtered);
  const dir = q.dir === "asc" ? 1 : -1;
  const cmp: Record<DealsQuery["sort"], (a: DealCard, b: DealCard) => number> = {
    discount: (a, b) => a.best.discountPct - b.best.discountPct,
    price: (a, b) => comparePrice(a.best.price, b.best.price),
    title: (a, b) => a.title.localeCompare(b.title),
    found: (a, b) => a.best.foundAt - b.best.foundAt,
    retailer: (a, b) => RETAILERS.indexOf(a.best.observation.retailer) - RETAILERS.indexOf(b.best.observation.retailer),
  };
  cards.sort((a, b) => cmp[q.sort](a, b) * dir || a.title.localeCompare(b.title));
  let empty: DealsPage["empty"] = null;
  if (d.rows.length === 0) empty = "no_tbr";
  else if (!d.lastSucceeded && qualifying.length === 0) empty = "no_check_yet";
  else if (base.length === 0) empty = "none_qualifying";
  else if (cards.length === 0) empty = "filtered_out";
  return { ...page(cards, q.window), facets, empty, latestRunId: d.lastSucceeded?.id ?? null, ratesDate: d.ratesDate };
}

// ---- Wishlist and TBR --------------------------------------------------------------------------------------------------
export function tbrTotals(state: SampleState, d: Derived): TbrTotals {
  const muted = new Set(state.muted);
  const multi = new Set(d.rows.filter((r) => (d.originsByMk.get(r.mk)?.size ?? 0) >= 2).map((r) => r.mk));
  return { tbr: d.rows.length, multiList: multi.size, muted: d.rows.filter((r) => muted.has(r.ek)).length };
}

export function wishlist(state: SampleState, d: Derived, q: WishlistQuery): WishlistPage {
  const muted = new Set(state.muted);
  const qualifying = d.offers.filter((o) => o.offer.qualifies);
  const rows: WishlistRow[] = d.rows.map((r) => {
    const best = qualifying
      .filter((o) => o.row === r)
      .sort((a, b) => comparePrice(a.offer.price, b.offer.price))[0];
    const origins = [...(d.originsByMk.get(r.mk) ?? [])]
      .map((o) => d.origins.get(o))
      .filter((o): o is OriginView => !!o);
    return {
      title: r.title, authors: r.authors, format: r.format, imageUrl: null, origins, muted: muted.has(r.ek),
      bestDeal: best ? { retailer: best.series.r, price: best.offer.price, discountPct: best.offer.discountPct } : null,
      addedAt: r.addedAt,
    };
  });
  const search = new Map(d.rows.map((r, i) => [rows[i], r.search]));
  const mutedMode = q.muted ?? "include";
  const filtered = rows.filter((r) => {
    if (!matchesSearch(search.get(r)!, q.search)) return false;
    if (q.formats?.length && !q.formats.includes(r.format)) return false;
    if (q.origin && !r.origins.some((o) => o.origin === q.origin)) return false;
    if (mutedMode === "only" && !r.muted) return false;
    if (mutedMode === "exclude" && r.muted) return false;
    if (q.multiList && r.origins.length < 2) return false;
    if (q.withDeal && !r.bestDeal) return false;
    return true;
  });
  const dir = q.dir === "asc" ? 1 : -1;
  const cmp: Record<WishlistQuery["sort"], (a: WishlistRow, b: WishlistRow) => number> = {
    title: (a, b) => a.title.localeCompare(b.title),
    author: (a, b) => a.authors.localeCompare(b.authors),
    added: (a, b) => a.addedAt - b.addedAt,
    discount: (a, b) => (a.bestDeal?.discountPct ?? -1) - (b.bestDeal?.discountPct ?? -1),
  };
  filtered.sort((a, b) => cmp[q.sort](a, b) * dir || a.title.localeCompare(b.title));
  const empty = d.rows.length === 0 ? "no_tbr" : filtered.length === 0 ? "filtered_out" : null;
  return { ...page(filtered, q.window), totals: tbrTotals(state, d), origins: [...d.origins.values()], empty };
}

// ---- Exports ------------------------------------------------------------------------------------------------------------
export function exportViews(state: SampleState, d: Derived): ExportView[] {
  return state.exports
    .slice()
    .sort((x, y) => x.importedAt - y.importedAt || x.id - y.id)
    .map((e) => {
      const { items: _items, ...meta } = e;
      void _items;
      const p = removalPreview(d, e.id, e.items);
      const overlap = e.items.filter((i) => (d.originsByMk.get(matchKey(i))?.size ?? 0) >= 2).length;
      return { ...meta, overlap, onTbr: p.leaveTbr + p.stayViaOtherList };
    });
}

export function removalPreview(d: Derived, exportId: number, items: readonly BookKey[]): ExportRemovalPreview {
  let leaveTbr = 0;
  let stayViaOtherList = 0;
  const seen = new Set<string>();
  for (const item of items) {
    const mk = matchKey(item);
    if (seen.has(mk) || !d.rowsByMk.has(mk)) continue;
    seen.add(mk);
    if ((d.originsByMk.get(mk)?.size ?? 0) >= 2) stayViaOtherList++;
    else leaveTbr++;
  }
  return { exportId, leaveTbr, stayViaOtherList };
}

// ---- Library ------------------------------------------------------------------------------------------------------------
export function library(d: Derived, q: LibraryQuery): Page<OwnedBook> {
  const items = d.owned.filter((o) => {
    if (q.retailers?.length && !q.retailers.includes(o.retailer)) return false;
    if (q.formats?.length && !q.formats.includes(o.format)) return false;
    if (q.search && !matchesSearch(searchText(o), q.search)) return false;
    return true;
  });
  const dir = q.dir === "asc" ? 1 : -1;
  const cmp: Record<LibraryQuery["sort"], (a: OwnedBook, b: OwnedBook) => number> = {
    title: (a, b) => a.title.localeCompare(b.title),
    author: (a, b) => a.authors.localeCompare(b.authors),
    retailer: (a, b) => RETAILERS.indexOf(a.retailer) - RETAILERS.indexOf(b.retailer),
    lastSeen: (a, b) => a.lastSeen - b.lastSeen || a.firstSeen - b.firstSeen,
  };
  items.sort((a, b) => cmp[q.sort](a, b) * dir || a.title.localeCompare(b.title));
  return page(items, q.window);
}

export function emptySync(retailer: RetailerCode): SyncStatus {
  return { retailer, lastOkAt: null, lastFullOkAt: null, lastAttemptAt: null, lastAttemptOk: null, details: null };
}

export function librarySummary(state: SampleState, d: Derived): LibraryRetailerSummary[] {
  return RETAILERS.map((retailer) => ({
    retailer,
    tracked: state.settings.trackedRetailers.includes(retailer),
    count: d.owned.filter((o) => o.retailer === retailer).length,
    sync: state.librarySync[retailer] ?? emptySync(retailer),
  }));
}

/** Retailers whose wishlists the sample can sync (Kindle has none; Kobo's covers both formats). */
export const WISHLIST_RETAILERS: readonly RetailerCode[] = ["audible", "chirp", "librofm", "kobo_ebook"];

export function wishlistSyncStatus(state: SampleState): SyncStatus[] {
  return WISHLIST_RETAILERS.filter((r) => state.settings.trackedRetailers.includes(r) || state.wishlistSync[r]).map(
    (r) => state.wishlistSync[r] ?? emptySync(r),
  );
}

// ---- Book details -------------------------------------------------------------------------------------------------------
const RANGE_MS: Record<HistoryRange, number> = { "90d": 90 * DAY, "1y": 365 * DAY, all: Number.POSITIVE_INFINITY };

export function book(state: SampleState, d: Derived, key: BookKey, o: { format?: ConcreteFormat; range: HistoryRange }, now: number): BookDetail | null {
  const ek = exactKey(key);
  const mk = matchKey(key);
  const rows = d.rowsByMk.get(mk) ?? [];
  const tracked = new Set(state.settings.trackedRetailers);
  const series = state.series
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => tracked.has(s.r) && exactKey({ title: s.t, authors: s.a }) === ek);
  const owned = d.owned.filter((x) => matchKey(x) === mk).map((x) => ({ retailer: x.retailer, format: x.format }));
  if (!rows.length && !series.length && !owned.length) return null;

  const formats = new Set<ConcreteFormat>(series.map(({ s }) => s.f));
  for (const r of rows) {
    if (r.format === "any") {
      formats.add("audiobook");
      formats.add("ebook");
    } else formats.add(r.format);
  }
  const offersAll = series
    .map(({ s, i }) => offerOf(state, s, i, d.ratesDate))
    .filter((x): x is Offer => !!x)
    .sort((a, b) => comparePrice(a.price, b.price));
  const concrete = rows.find((r) => r.format !== "any")?.format as ConcreteFormat | undefined;
  const format: ConcreteFormat = o.format ?? concrete ?? offersAll.find((x) => x.qualifies)?.observation.format ?? offersAll[0]?.observation.format ?? "audiobook";
  const offers = offersAll.filter((x) => x.observation.format === format);

  const from = now - RANGE_MS[o.range];
  let lowestEver: DisplayPrice | null = null;
  const history: BookDetail["history"] = [];
  for (const { s } of series) {
    if (s.f !== format) continue;
    const points: HistoryPoint[] = [];
    let before: HistoryPoint | null = null;
    for (let i = 0; i < pointCount(s); i++) {
      const p = pointAt(s, i, state.epoch);
      const current = toDisplayPrice({ amount: p.price, currency: s.c }, state.settings.region, d.ratesDate);
      if (!lowestEver || comparePrice(current, lowestEver) < 0) lowestEver = current;
      const hp: HistoryPoint = { at: p.at, current, list: toDisplayPrice({ amount: s.l, currency: s.c }, state.settings.region, d.ratesDate), isHeartbeat: p.hb };
      if (p.at < from) before = hp;
      else points.push(hp);
    }
    if (before && Number.isFinite(from)) points.unshift({ ...before, at: from });
    history.push({ retailer: s.r, points });
  }
  history.sort((a, b) => RETAILERS.indexOf(a.retailer) - RETAILERS.indexOf(b.retailer));

  const origins = [...(d.originsByMk.get(mk) ?? [])].map((x) => d.origins.get(x)).filter((x): x is OriginView => !!x);
  const display = { title: rows[0]?.title ?? key.title, authors: rows[0]?.authors ?? key.authors };
  return {
    ...display,
    imageUrl: null,
    format,
    formats: (["audiobook", "ebook"] as const).filter((f) => formats.has(f)),
    tbrFormats: rows.map((r) => r.format),
    owned,
    origins,
    muted: state.muted.includes(ek),
    offers,
    summary: {
      lowestNow: offers[0]?.price ?? null,
      lowestNowRetailer: offers[0]?.observation.retailer ?? null,
      retailerCount: offers.length,
      lowestEver,
      highestNow: offers[offers.length - 1]?.price ?? null,
      bestDiscountPct: offers.length ? Math.max(...offers.map((x) => x.discountPct)) : null,
    },
    history,
    range: o.range,
    ratesDate: d.ratesDate,
  };
}
