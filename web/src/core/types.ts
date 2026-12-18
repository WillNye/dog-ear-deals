import type { CurrencyCode, ConcreteFormat, FormatCode, LibraryExportKind, RegionCode, RetailerCode } from "./codes";

/** Integer minor units (cents; yen for JPY). Never a float. */
export type Minor = number;
export interface Money { amount: Minor; currency: CurrencyCode }

/** Strict identity used for every join (spec §6.2): `title` strictly normalized, `authors` the raw source string. */
export interface BookKey { title: string; authors: string }
export interface FormattedBookKey extends BookKey { format: FormatCode }
export interface RetailerBookKey extends BookKey { retailer: RetailerCode; format: ConcreteFormat }

/** `export:<library_export.id>` or `retailer:<code>`. Each export is its own origin. */
export type WishlistOrigin = `export:${number}` | `retailer:${RetailerCode}`;

// ---- Library exports -------------------------------------------------------------------------------------------
export interface LibraryExport {
  id: number;
  kind: LibraryExportKind;
  displayName: string;      // editable. Default: EXPORT_KIND_LABEL[kind], plus " · 2", " · 3"… when that name is taken
  filename: string;         // original file name. The file itself is never kept.
  importedAt: number;       // last import or update of this export
  totalRows: number;        // data rows in the file
  toReadRows: number;       // distinct to-read books (after in-file dedupe)
}
/** A parsed export: pure output of parseExport. Titles are normalized; authors are raw. */
export interface ParsedExport {
  kind: LibraryExportKind;
  headers: string[];
  totalRows: number;
  toRead: BookKey[];        // in file order, first occurrence wins (strict matchKey)
  notToRead: BookKey[];     // rows present but not to-read (read, currently reading, DNF…), deduped
  skippedRows: number;      // rows with an empty title or author
}
export type ParseExportError = "not_csv" | "empty" | "missing_columns" | "unterminated_quote";
export type ParseExportResult =
  | { ok: true; parsed: ParsedExport }
  | { ok: false; error: ParseExportError; missingColumns?: string[] };
/** Updating an export with a newer file, computed by diffExports (Plan 3), on matchKey. */
export interface ExportDiff {
  added: number;            // to-read now, not in the old to-read set
  removedAsRead: number;    // in the old to-read set; present in the new file but not to-read
  removedOther: number;     // in the old to-read set; absent from the new file
  unchanged: number;
}

// ---- Wishlist, TBR, owned ---------------------------------------------------------------------------------------
export interface WishlistItemInput extends FormattedBookKey {
  audiobookIsbn: string | null;   // digits only
  ebookAsin: string | null;
  imageUrl: string | null;
}
export interface WishlistItem extends WishlistItemInput { origin: WishlistOrigin; firstSeen: number; lastSeen: number }

/** buildTbr output. `isInternal` is authoritative: a real ebook entry yields isInternal=false (spec §10 #4). */
export interface TbrBookDraft extends FormattedBookKey {
  isInternal: boolean; ebookAsin: string | null; audiobookIsbn: string | null; imageUrl: string | null;
}
export interface TbrBook extends TbrBookDraft { audiobookListPrice: Money | null; enrichedAt: number | null }
export interface Enrichment {
  ebookAsin?: string | null;
  audiobookIsbn?: string | null;
  audiobookListPrice?: Money | null;
  imageUrl?: string | null;
  enrichedAt: number | null;      // null = retry next time (a throttled lookup)
}
export interface EnrichmentNeeds { ebookAsin: boolean; audiobookIsbn: boolean; audiobookListPrice: boolean }

export interface OwnedBookInput extends RetailerBookKey { ebookAsin: string | null; audiobookIsbn: string | null; imageUrl: string | null }
export interface OwnedBook extends OwnedBookInput { firstSeen: number; lastSeen: number }
export interface UnknownBook extends RetailerBookKey { markedAt: number }

// ---- Prices ------------------------------------------------------------------------------------------------------
export interface CustomDeal { type: string; details: string | null; overridePriceEnforcement: boolean }
/** One per-book price outcome of this run, before and after postProcess. Prices are in `currency` (as charged). */
export interface PriceCandidate extends RetailerBookKey {
  currency: CurrencyCode;
  listPrice: Minor;               // 0 = none reported
  currentPrice: Minor;
  altPrice: Minor | null;         // Audible: Whispersync narration price; Kindle: 0 if KU; Kobo: member price
  audiblePlus: boolean;           // Audible title is in the Plus catalog
  productUrl: string | null;
  imageUrl: string | null;
  isInternal: boolean;
  customDeal: CustomDeal | null;
}
export interface PriceObservation extends RetailerBookKey {
  id: number; runId: number; currency: CurrencyCode; listPrice: Minor; currentPrice: Minor; observedAt: number;
  isInternal: boolean; isHeartbeat: boolean; productUrl: string | null; customDeal: CustomDeal | null;
}
export type NewObservation = Omit<PriceObservation, "id">;
/** observationKey(): exact title + authors + retailer + format. Not normalized, because joins are exact. */
export type ObservationKey = string;

// ---- Currency ----------------------------------------------------------------------------------------------------
/** ECB reference rates for one day. EUR is implicitly 1. */
export interface FxRateSet { date: string /* YYYY-MM-DD */; perEur: Readonly<Partial<Record<CurrencyCode, number>>> }
export interface DisplayPrice {
  charged: Money;
  display: Money;           // in the region's currency; equals `charged` when same currency or unconvertible
  converted: boolean;       // true → show "≈ display (charged)"
  unconvertible: boolean;   // no rate for charged or region currency; display === charged
  ratesDate: string | null;
}
export interface DealCriteria { maxPrice: Money /* region currency */; minDiscountPct: number }

/** A priced offer at one retailer (book detail rows, deal rows). */
export interface Offer {
  observation: PriceObservation;
  price: DisplayPrice;
  list: DisplayPrice;
  discountPct: number;
  qualifies: boolean;
  foundAt: number;          // observedAt of the newest non-heartbeat row for this key
}
/** Deals screen: one card per book and format. `best` has the lowest display price among qualifying offers. */
export interface DealCard extends BookKey {
  format: ConcreteFormat;
  imageUrl: string | null;
  best: Offer;
  others: Offer[];          // other qualifying retailers in the same mode, ascending display price
}
export interface PriceSummary {
  lowestNow: DisplayPrice | null;
  lowestNowRetailer: RetailerCode | null;
  retailerCount: number;
  lowestEver: DisplayPrice | null;   // over all stored history, converted at each observation's date
  highestNow: DisplayPrice | null;
  bestDiscountPct: number | null;
}

// ---- Settings ----------------------------------------------------------------------------------------------------
/** null = not answered yet. Pricing treats null as false. */
export interface Memberships { kindleUnlimited: boolean | null; audiblePlus: boolean | null; koboPlus: boolean | null }
export type OnboardingStep = "welcome" | "sources" | "import" | "stores" | "connect" | "ready" | "first_check";
export interface OnboardingState {
  status: "not_started" | "in_progress" | "deferred" | "finished"; step: OnboardingStep;
  sourcesPicked: (LibraryExportKind | RetailerCode)[]; updatedAt: number;
}
export interface Settings {
  region: RegionCode;
  trackedRetailers: RetailerCode[];  // ordered; wishlist precedence follows this order
  criteria: DealCriteria;
  memberships: Memberships;
  onboarding: OnboardingState;
}

// ---- Runs and syncs -----------------------------------------------------------------------------------------------
export type RunStatus = "running" | "succeeded" | "failed" | "cancelled";
export type SkipReason = "user_skipped" | "not_connected" | "expired" | "unavailable_in_region" | "throttled" | "disabled";
export interface RunWarning { code: string; message: string; retailer: RetailerCode | null; at: number }
export interface RetailerRunSummary {
  status: "ok" | "partial" | "failed" | "skipped"; skipReason: SkipReason | null;
  library: { count: number; source: "full" | "incremental" | "stored_copy" | "none" } | null;
  wishlist: { count: number; reused: boolean } | null; priced: number; unknown: number; skipped: number;
  deals: number; proxyCalls: number; error: { code: string; message: string } | null;
}
export interface RunSummary {
  retailers: Partial<Record<RetailerCode, RetailerRunSummary>>; warnings: RunWarning[]; durationMs: number;
  proxyCalls: number; dealsFound: number; tbrCount: number;
}
export interface Run {
  id: number;
  startedAt: number;
  updatedAt: number;
  finishedAt: number | null;
  status: RunStatus;
  error: string | null;
  summary: RunSummary | null;
  resume: string | null;     // opaque JSON owned by Plan 5; Plan 4 stores it verbatim
}
export interface SyncAttempt {
  retailer: RetailerCode;
  at: number;
  ok: boolean;
  kind: "full" | "incremental";   // wishlists are always "full"
  count: number | null;
  details: string | null;         // error code and message, never item data
}
export interface SyncStatus {
  retailer: RetailerCode; lastOkAt: number | null; lastFullOkAt: number | null; lastAttemptAt: number | null;
  lastAttemptOk: boolean | null; details: string | null;
}
