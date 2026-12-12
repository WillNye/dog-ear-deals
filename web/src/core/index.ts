/* eslint-disable @typescript-eslint/no-unused-vars -- contract stubs; parameters are used by the real implementations */
export * from "./codes";
export * from "./constants";
export type * from "./types";

import type { CurrencyCode, LibraryExportKind, RegionCode, RetailerCode } from "./codes";
import type {
  BookKey, DealCriteria, DisplayPrice, EnrichmentNeeds, ExportDiff, FormattedBookKey,
  FxRateSet, Memberships, Minor, Money, NewObservation, ObservationKey, Offer, OwnedBook, ParseExportResult, ParsedExport,
  PriceCandidate, PriceObservation, PriceSummary, RetailerBookKey, TbrBook, TbrBookDraft, WishlistItem, CustomDeal,
} from "./types";
import type { FxResponse } from "../schema/generated";

// core/text/*.ts
export function transliterate(_s: string): string {
  throw new Error("not implemented (Plan 3)");
}                          // unidecode
export function normalizeTitle(_raw: string): string {
  throw new Error("not implemented (Plan 3)");
}                      // s.split(":")[0].split("(")[0].trim(), case kept
export function normalizeAuthors(_authors: string | readonly string[]): string[] {
  throw new Error("not implemented (Plan 3)");
} // split ",", transliterate, [a-zA-Z0-9] only, lower, sorted
export function canonicalMatchTitle(_title: string): string {
  throw new Error("not implemented (Plan 3)");
}               // core inventory §4.2, numbers to words
export function creditedAuthors(_authors: string): string[] {
  throw new Error("not implemented (Plan 3)");
}               // role and imprint stripping
export function levenshteinRatio(_a: string, _b: string): number {
  throw new Error("not implemented (Plan 3)");
}           // 2*LCS/(|a|+|b|); ("","") → 1
export function isMatchingAuthors(_a: readonly string[], _b: readonly string[]): boolean {
  throw new Error("not implemented (Plan 3)");
} // any pair ratio ≥ 0.8
export function searchText(_b: BookKey): string {
  throw new Error("not implemented (Plan 3)");
}                           // lowercased transliterated tokens of title + authors
export function searchTerms(_query: string): string[] {
  throw new Error("not implemented (Plan 3)");
}
export function matchesSearch(_text: string, _terms: readonly string[]): boolean {
  throw new Error("not implemented (Plan 3)");
} // every term is a substring of text

// core/match.ts
export function matchKey(_b: BookKey): string {
  throw new Error("not implemented (Plan 3)");
}                             // strict dedupe key: title + "\u001f" + normalizeAuthors(authors).join(",")
export function formatKey(_b: FormattedBookKey): string {
  throw new Error("not implemented (Plan 3)");
}                   // matchKey + "\u001f" + format
export function observationKey(_k: RetailerBookKey): ObservationKey {
  throw new Error("not implemented (Plan 3)");
}       // JSON.stringify([title, authors, retailer, format])
export function exactKey(_b: BookKey): string {
  throw new Error("not implemented (Plan 3)");
}                             // JSON.stringify([title, authors]) (book_pref, covers)
export function encodeBookKey(_b: BookKey): string {
  throw new Error("not implemented (Plan 3)");
}                        // base64url(JSON [title, authors]), for /#/book/:key
export function decodeBookKey(_s: string): BookKey | null {
  throw new Error("not implemented (Plan 3)");
}
export class BookMatchIndex<T extends BookKey> {                          // loose matching, core inventory §4.2
  constructor(_items?: Iterable<T>) {
    throw new Error("not implemented (Plan 3)");
  }
  add(_item: T): void {
    throw new Error("not implemented (Plan 3)");
  }
  matches(_q: BookKey): T[] {                                             // exact hits first, then loose; no duplicates
    throw new Error("not implemented (Plan 3)");
  }
  has(_q: BookKey): boolean {
    throw new Error("not implemented (Plan 3)");
  }
}

// core/csv/*.ts
export function parseCsv(_text: string): string[][] {
  throw new Error("not implemented (Plan 3)");
}                       // RFC 4180: quoted multiline, "" escapes, CRLF/LF, BOM
export function detectExportKind(_headers: readonly string[]): LibraryExportKind | null {
  throw new Error("not implemented (Plan 3)");
} // null = no Title + Author(s)
export function parseExport(_text: string): ParseExportResult {
  throw new Error("not implemented (Plan 3)");
}             // §3.1 rules of the core inventory
export function diffExports(_previous: readonly BookKey[], _next: ParsedExport): ExportDiff {
  throw new Error("not implemented (Plan 3)");
}
export function defaultExportName(_kind: LibraryExportKind, _taken: readonly string[]): string {
  throw new Error("not implemented (Plan 3)");
}

// core/money.ts, core/fx.ts
export function toMinor(_major: number | string, _currency: CurrencyCode): Minor {
  throw new Error("not implemented (Plan 3)");
}   // decimal-safe; round half away from zero
export function fromMinor(_m: Money): number {
  throw new Error("not implemented (Plan 3)");
}
export function formatMoney(_m: Money, _region: RegionCode): string {
  throw new Error("not implemented (Plan 3)");
}                // Intl.NumberFormat(REGION_INTL_LOCALE[region])
export function formatDisplayPrice(_p: DisplayPrice, _region: RegionCode): { primary: string; secondary: string | null } {
  throw new Error("not implemented (Plan 3)");
} // "≈ £6.30", "($7.99)"
export function convert(_m: Money, _to: CurrencyCode, _rates: FxRateSet): Money | null {
  throw new Error("not implemented (Plan 3)");
}  // via EUR; null when a rate is missing
export function ratesAt(_history: readonly FxRateSet[], _at: number): FxRateSet | null {
  throw new Error("not implemented (Plan 3)");
}  // latest date ≤ UTC date of `at`, else earliest
export function toDisplayPrice(_charged: Money, _region: RegionCode, _rates: FxRateSet | null): DisplayPrice {
  throw new Error("not implemented (Plan 3)");
}
export function fxFromResponse(_r: FxResponse): FxRateSet {
  throw new Error("not implemented (Plan 3)");
}                         // FxResponse from schema/generated
export function defaultCriteria(_region: RegionCode): DealCriteria {
  throw new Error("not implemented (Plan 3)");
}               // min 30%; maxPrice per currency (USD 8.00)
export function rebaseCriteria(_c: DealCriteria, _region: RegionCode, _rates: FxRateSet | null): DealCriteria {
  throw new Error("not implemented (Plan 3)");
} // region change
export function validateCriteria(_c: DealCriteria): { field: "maxPrice" | "minDiscountPct"; message: string }[] {
  throw new Error("not implemented (Plan 3)");
}

// core/pricing/*.ts
export function discountPct(_listPrice: Minor, _currentPrice: Minor): number {
  throw new Error("not implemented (Plan 3)");
}  // 100 if current==0; list≤0 → 0; floor((l-c)*100/l)
export function isQualifying(_o: { price: DisplayPrice; discountPct: number; overridePriceEnforcement: boolean }, _c: DealCriteria): boolean {
  throw new Error("not implemented (Plan 3)");
}
export function toOffer(_o: PriceObservation, _foundAt: number, _region: RegionCode, _rates: FxRateSet | null, _c: DealCriteria): Offer {
  throw new Error("not implemented (Plan 3)");
}
export interface PostProcessContext {
  region: RegionCode; trackedRetailers: readonly RetailerCode[]; memberships: Memberships; criteria: DealCriteria;
  rates: FxRateSet | null; ownedKindle: readonly OwnedBook[];
}
/** Order: Audible Plus → list prices (converted values) → Whispersync → KU → Kobo Plus. Returns new objects. */
export function postProcess(_cands: readonly PriceCandidate[], _ctx: PostProcessContext): PriceCandidate[] {
  throw new Error("not implemented (Plan 3)");
}
export function applyAudiblePlus(_c: readonly PriceCandidate[], _ctx: PostProcessContext): PriceCandidate[] {
  throw new Error("not implemented (Plan 3)");
}
export function normalizeListPrices(_c: readonly PriceCandidate[], _ctx: PostProcessContext): PriceCandidate[] {
  throw new Error("not implemented (Plan 3)");
}
export function applyWhispersync(_c: readonly PriceCandidate[], _ctx: PostProcessContext): PriceCandidate[] {
  throw new Error("not implemented (Plan 3)");
}
export function applyKindleUnlimited(_c: readonly PriceCandidate[], _ctx: PostProcessContext): PriceCandidate[] {
  throw new Error("not implemented (Plan 3)");
}
export function applyKoboPlus(_c: readonly PriceCandidate[], _ctx: PostProcessContext): PriceCandidate[] {
  throw new Error("not implemented (Plan 3)");
}
export interface ActivePrice { observedAt: number; currency: CurrencyCode; currentPrice: Minor; productUrl: string | null; customDeal: CustomDeal | null }
/** Heartbeat/write rule (core inventory §11.18). Candidates are deduped by observationKey, last wins. */
export function planObservationWrites(
  _active: ReadonlyMap<ObservationKey, ActivePrice>,
  _cands: readonly PriceCandidate[],
  _at: { runId: number; now: number }): NewObservation[] {
  throw new Error("not implemented (Plan 3)");
}
export function priceSummary(_current: readonly Offer[], _history: readonly PriceObservation[], _region: RegionCode, _fx: readonly FxRateSet[]): PriceSummary {
  throw new Error("not implemented (Plan 3)");
}

// core/tbr.ts
export interface BuildTbrInput {
  items: readonly WishlistItem[];          // in precedence order (WishlistRepo.listForTbr)
  owned: readonly OwnedBook[];             // tracked retailers only
  tracked: readonly RetailerCode[];
}
/** Dedupe (export "any" first, ISBN precedence), loose ownership filter and format rewrite, internal Whispersync copies. */
export function buildTbr(_input: BuildTbrInput): TbrBookDraft[] {
  throw new Error("not implemented (Plan 3)");
}
export function enrichmentNeeds(_b: TbrBook, _tracked: readonly RetailerCode[]): EnrichmentNeeds {
  throw new Error("not implemented (Plan 3)");
}
