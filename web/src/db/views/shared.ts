/**
 * Helpers shared by every view: the visibility rule (contract §3.4, spec §6.4), offer pricing through core, deal card
 * grouping and the current wishlist origins.
 */
import { RETAILERS, RETAILER_LABEL, exactKey, toOffer } from "../../core";
import type * as C from "../../core";
import type { OriginView } from "../api";
import type { DbContext } from "../context";
import type { SqlBind } from "../driver";
import { originOf, readFxHistory, toObservation } from "../rows";

/** Display order of the concrete formats, shared by every view. */
export const CONCRETE_FORMATS: readonly C.ConcreteFormat[] = ["audiobook", "ebook"];

export interface ViewContext {
  settings: C.Settings;
  region: C.RegionCode;
  tracked: readonly C.RetailerCode[];
  criteria: C.DealCriteria;
  /** The latest stored set ("rates from <date>" when stale; spec §6.7). */
  rates: C.FxRateSet | null;
  fxHistory: C.FxRateSet[];
  now: number;
}

export function viewContext(ctx: DbContext): ViewContext {
  const settings = ctx.db.settings.get();
  const fxHistory = readFxHistory(ctx.sql);
  return {
    settings,
    region: settings.region,
    tracked: settings.trackedRetailers,
    criteria: settings.criteria,
    rates: fxHistory.length ? fxHistory[fxHistory.length - 1] : null,
    fxHistory,
    now: ctx.now(),
  };
}

/** The highest-id succeeded run, as RunRepo.lastSucceeded. */
export function latestSucceededRunId(ctx: DbContext): number | null {
  return ctx.sql.value<number>("SELECT id FROM run WHERE status = 'succeeded' ORDER BY id DESC LIMIT 1") ?? null;
}

export type ObservationSelect = { kind: "active" } | { kind: "run"; runId: number };

export interface ObservationRow {
  observation: C.PriceObservation;
  foundAt: number;
  imageUrl: string | null;
  searchText: string;
}

/**
 * Visible observations (contract §3.4). "active": the newest non-internal row per key, chosen before the visibility
 * filter (an internal row never hides an older real one). "run": that run's non-heartbeat, non-internal rows.
 */
export function selectVisible(
  ctx: DbContext,
  vc: ViewContext,
  sel: ObservationSelect,
  o: { book?: C.BookKey; format?: C.ConcreteFormat; ignoreMute?: boolean } = {},
): ObservationRow[] {
  const params: Record<string, SqlBind> = { $tracked: JSON.stringify(vc.tracked) };
  // Filters applied before the ranking. `is_internal = 0` is deliberate: "active" is the newest non-internal row, so an
  // internal row never hides an older real one. The book and format filters are key-level (every row of one key
  // passes or fails them together), so they don't change which row is newest.
  const keyFilters: string[] = ["is_internal = 0"];
  if (o.book) {
    keyFilters.push("title = $title", "authors = $authors");
    params.$title = o.book.title;
    params.$authors = o.book.authors;
  }
  if (o.format) {
    keyFilters.push("format = $format");
    params.$format = o.format;
  }
  let source: string;
  if (sel.kind === "active") {
    // Only keys that can pass the visibility rule below can show: a non-internal TBR row for the book in a matching
    // format, at a tracked retailer. So the newest row is looked up for those keys alone, one seek each on
    // `price_observation_active`, instead of ranking every stored row (cost grows with the TBR, not with history).
    // The visibility rule below still runs on the result, so the rows are the same as ranking all keys.
    const candidateFilters = ["t.is_internal = 0", "(t.format = 'any' OR t.format = f.format)"];
    if (o.book) candidateFilters.push("t.title = $title", "t.authors = $authors");
    if (o.format) candidateFilters.push("f.format = $format");
    source = `(SELECT * FROM price_observation WHERE id IN (
                 SELECT (SELECT p.id FROM price_observation p
                          WHERE p.title = k.title AND p.authors = k.authors AND p.retailer = k.retailer
                            AND p.format = k.format AND p.is_internal = 0
                          ORDER BY p.observed_at DESC, p.id DESC LIMIT 1)
                   FROM (SELECT DISTINCT t.title, t.authors, r.value AS retailer, f.format
                           FROM tbr_book t, json_each($tracked) r,
                                (SELECT 'audiobook' AS format UNION ALL SELECT 'ebook') f
                          WHERE ${candidateFilters.join(" AND ")}) k))`;
  } else {
    params.$runId = sel.runId;
    source = `(SELECT * FROM price_observation
               WHERE ${keyFilters.join(" AND ")} AND run_id = $runId AND is_heartbeat = 0)`;
  }
  const visibility = [
    "o.is_internal = 0",
    "o.retailer IN (SELECT value FROM json_each($tracked))",
    `EXISTS (SELECT 1 FROM tbr_book t WHERE t.title = o.title AND t.authors = o.authors
             AND t.is_internal = 0 AND (t.format = 'any' OR t.format = o.format))`,
  ];
  if (!o.ignoreMute) {
    visibility.push(
      "NOT EXISTS (SELECT 1 FROM book_pref p WHERE p.title = o.title AND p.authors = o.authors AND p.muted = 1)",
    );
  }
  const rows = ctx.sql.all(
    `SELECT o.*,
            COALESCE((SELECT MAX(h.observed_at) FROM price_observation h
                       WHERE h.title = o.title AND h.authors = o.authors AND h.retailer = o.retailer
                         AND h.format = o.format AND h.is_heartbeat = 0 AND h.is_internal = 0),
                     o.observed_at) AS found_at,
            (SELECT MAX(c.image_url) FROM tbr_book c WHERE c.title = o.title AND c.authors = o.authors) AS cover,
            (SELECT s.search_text FROM tbr_book s WHERE s.title = o.title AND s.authors = o.authors
               AND s.is_internal = 0 LIMIT 1) AS book_search_text
       FROM ${source} o
      WHERE ${visibility.join(" AND ")}
      ORDER BY o.id`,
    params,
  );
  return rows.map((r) => ({
    observation: toObservation(r),
    foundAt: r.found_at as number,
    imageUrl: (r.cover as string | null) ?? null,
    searchText: (r.book_search_text as string | null) ?? "",
  }));
}

/** core.toOffer(observation, foundAt, region, rates, criteria). */
export function offerOf(r: ObservationRow, vc: ViewContext): C.Offer {
  return toOffer(r.observation, r.foundAt, vc.region, vc.rates, vc.criteria);
}

/** Display amount ascending; unconvertible after convertible; then discount desc; then RETAILERS order. */
export function compareOffers(a: C.Offer, b: C.Offer): number {
  if (a.price.unconvertible !== b.price.unconvertible) return a.price.unconvertible ? 1 : -1;
  // Unconvertible prices keep their charged currency: compare amounts only within one currency.
  const ca = a.price.display.currency;
  const cb = b.price.display.currency;
  if (ca !== cb) return ca < cb ? -1 : 1;
  return (
    a.price.display.amount - b.price.display.amount ||
    b.discountPct - a.discountPct ||
    RETAILERS.indexOf(a.observation.retailer) - RETAILERS.indexOf(b.observation.retailer)
  );
}

/**
 * Groups qualifying offers per (title, authors, format): best = first by compareOffers, others = the rest in order.
 * Cards come out in the order their book and format first appear.
 */
export function toDealCards(offers: readonly { offer: C.Offer; imageUrl: string | null }[]): C.DealCard[] {
  const groups = new Map<string, { offers: C.Offer[]; imageUrl: string | null; obs: C.PriceObservation }>();
  for (const { offer, imageUrl } of offers) {
    if (!offer.qualifies) continue;
    const obs = offer.observation;
    const key = `${exactKey(obs)}\u001f${obs.format}`;
    const g = groups.get(key);
    if (g) {
      g.offers.push(offer);
      g.imageUrl ??= imageUrl;
    } else {
      groups.set(key, { offers: [offer], imageUrl, obs });
    }
  }
  return [...groups.values()].map((g) => {
    const [best, ...others] = [...g.offers].sort(compareOffers);
    return { title: g.obs.title, authors: g.obs.authors, format: g.obs.format, imageUrl: g.imageUrl, best, others };
  });
}

/**
 * Current origins: every export (importedAt, id) labelled displayName, then tracked retailers that have ≥1
 * wishlist_item row, in tracked order, labelled `${RETAILER_LABEL[r]} wishlist`. Untracked retailers never appear.
 */
export function currentOrigins(ctx: DbContext, vc: ViewContext): OriginView[] {
  const exports: OriginView[] = ctx.sql
    .all<{ id: number; display_name: string }>("SELECT id, display_name FROM library_export ORDER BY imported_at, id")
    .map((e) => ({ origin: originOf(e.id), kind: "export", label: e.display_name }));
  const withItems = new Set(
    ctx.sql
      .all<{ origin: string }>("SELECT DISTINCT origin FROM wishlist_item WHERE origin LIKE 'retailer:%'")
      .map((r) => r.origin),
  );
  const retailers: OriginView[] = vc.tracked
    .filter((r) => withItems.has(`retailer:${r}`))
    .map((r) => ({ origin: `retailer:${r}`, kind: "retailer", label: `${RETAILER_LABEL[r]} wishlist` }));
  return [...exports, ...retailers];
}

/** match_key → the current origins holding a wishlist_item with that key, in currentOrigins order. */
export function originsByMatchKey(ctx: DbContext, vc: ViewContext): Map<string, OriginView[]> {
  const origins = currentOrigins(ctx, vc);
  const rank = new Map(origins.map((o, i) => [o.origin as string, i]));
  const out = new Map<string, OriginView[]>();
  for (const r of ctx.sql.all<{ match_key: string; origin: string }>(
    "SELECT DISTINCT match_key, origin FROM wishlist_item",
  )) {
    const i = rank.get(r.origin);
    if (i === undefined) continue;
    const list = out.get(r.match_key);
    if (list) list.push(origins[i]);
    else out.set(r.match_key, [origins[i]]);
  }
  for (const list of out.values()) list.sort((a, b) => rank.get(a.origin)! - rank.get(b.origin)!);
  return out;
}
