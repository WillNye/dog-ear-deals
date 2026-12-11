import type { AmazonTokens, ChirpTokens, KoboTokens, LibroTokens } from "../schema/generated";
import type * as C from "../core";

export interface Window { offset: number; limit: number }      // limit ≤ 500
export interface Page<T> { items: T[]; total: number; offset: number }
export type SortDir = "asc" | "desc";

export interface ProviderTokens { amazon: AmazonTokens; chirp: ChirpTokens; librofm: LibroTokens; kobo: KoboTokens }
export type ConnectionState = "connected" | "expired" | "disconnected";
export interface SyncMarkers { koboSyncToken?: string | null; kindleNewestAsin?: string | null; audibleSince?: number | null }
export interface Connection {
  provider: C.ProviderCode; state: ConnectionState; label: string | null; locale: C.RegionCode | null;
  updatedAt: number; markers: SyncMarkers;
}
export type PendingSignIn =
  | { provider: "amazon"; codeVerifier: string; serial: string; locale: C.RegionCode; createdAt: number; expiresAt: number }
  | { provider: "kobo"; code: string; activationUrl: string; pollUrl: string; deviceId: string; serialNumber: string;
      createdAt: number; expiresAt: number };

export interface SettingsRepo { get(): C.Settings; save(next: C.Settings): void }  // defaults on first open: region "us", tracked []

export interface ConnectionRepo {
  list(): Connection[];
  get(p: C.ProviderCode): Connection | null;
  getTokens<P extends C.ProviderCode>(p: P): Promise<ProviderTokens[P] | null>;
  /** Encrypts and stores; state becomes "connected". Must complete before the next op for `p` (spec §9). */
  saveTokens<P extends C.ProviderCode>(p: P, tokens: ProviderTokens[P], meta?: { label?: string | null; locale?: C.RegionCode }): Promise<void>;
  /** Merges a partial `tokens` stream line into the stored bundle. */
  mergeTokens(p: C.ProviderCode, partial: Record<string, unknown>): Promise<void>;
  setState(p: C.ProviderCode, state: ConnectionState): void;
  setMarkers(p: C.ProviderCode, patch: Partial<SyncMarkers>): void;
  getPending(p: "amazon" | "kobo", now: number): Promise<PendingSignIn | null>;  // expired → deleted, null
  setPending(p: "amazon" | "kobo", pending: PendingSignIn | null): Promise<void>; // encrypted like tokens
  remove(p: C.ProviderCode): void;                     // tokens, markers, pending
}

export interface ExportRepo {
  list(): C.LibraryExport[];                            // importedAt ascending (wishlist precedence order)
  get(id: number): C.LibraryExport | null;
  sameKind(kind: C.LibraryExportKind): C.LibraryExport[];
  toRead(id: number): C.BookKey[];                      // this origin's current rows (for diffExports)
  add(parsed: C.ParsedExport, meta: { filename: string; displayName: string }, now: number): C.LibraryExport;
  /** Swaps only `export:<id>` rows for parsed.toRead. Keeps id, displayName and firstSeen of unchanged rows. */
  replace(id: number, parsed: C.ParsedExport, meta: { filename: string }, now: number): C.LibraryExport;
  rename(id: number, displayName: string): C.LibraryExport;  // trimmed, 1–60 chars
  remove(id: number): void;                             // its wishlist_item rows and the export row
}

export interface WishlistRepo {
  /** Upserts retailer:<r> rows, setting lastSeen = now. Rows not seen keep lastSeen (7-day retention in housekeeping). */
  upsertRetailer(retailer: C.RetailerCode, items: C.WishlistItemInput[], now: number): { added: number; updated: number };
  recordSync(a: C.SyncAttempt): void;
  syncStatus(): C.SyncStatus[];
  /** Precedence: exports by importedAt then id, in insertion order; then retailer origins in `tracked` order.
   *  Retailer origins of untracked retailers are excluded. */
  listForTbr(tracked: readonly C.RetailerCode[]): C.WishlistItem[];
}

export interface TbrRepo {
  /** Keyed on (title, authors, format). Kept rows keep enrichment and enrichedAt; asin/isbn/cover are filled from
   *  the draft when null. isInternal is taken from the draft. Rows not in drafts are deleted. */
  replaceAll(drafts: readonly C.TbrBookDraft[], now: number): { added: number; removed: number };
  list(opts?: { includeInternal?: boolean }): C.TbrBook[];
  needingEnrichment(): C.TbrBook[];                     // enrichedAt null, not muted
  setEnrichment(k: C.FormattedBookKey, e: C.Enrichment): void;
  fillCovers(covers: readonly { key: C.BookKey; imageUrl: string }[]): void;  // only where image_url is null, all formats
  clearIncompleteEnrichment(tracked: readonly C.RetailerCode[]): number;  // spec §8.7 save step
}

export interface PrefRepo { setMuted(b: C.BookKey, muted: boolean, now: number): void; isMuted(b: C.BookKey): boolean }

export interface OwnedRepo {
  /** full: upsert, then delete this retailer's rows with lastSeen < now − RETENTION_MS.
   *  incremental: upsert, set lastSeen = now on all of this retailer's rows, delete `removed`; no retention pass. */
  upsert(retailer: C.RetailerCode, items: readonly C.OwnedBookInput[],
         o: { kind: "full" | "incremental"; now: number; removed?: readonly C.RetailerBookKey[] }): { added: number; updated: number; deleted: number };
  recordSync(a: C.SyncAttempt): void;
  syncStatus(): C.SyncStatus[];
  hasStoredCopy(retailer: C.RetailerCode): boolean;
  listFor(retailers: readonly C.RetailerCode[]): C.OwnedBook[];
}

export interface PriceRepo {
  /** Newest observation per ObservationKey (spec §6.4 "active price"). */
  active(o: { includeInternal: boolean }): Map<C.ObservationKey, C.PriceObservation>;
  insert(rows: readonly C.NewObservation[]): number;
}

export interface UnknownRepo {
  activeKeys(now: number): Set<C.ObservationKey>;      // markedAt > now − UNKNOWN_TTL_MS
  add(rows: readonly C.RetailerBookKey[], now: number): void;
  clear(): void;
}

export interface RunRepo {
  start(now: number): C.Run;                            // throws if a run is "running"
  saveProgress(id: number, patch: { summary?: C.RunSummary; resume?: string | null }, now: number): void; // bumps updatedAt
  finish(id: number, r: { status: Exclude<C.RunStatus, "running">; error: string | null; summary: C.RunSummary }, now: number): C.Run;
  get(id: number): C.Run | null;
  running(): C.Run | null;
  lastSucceeded(): C.Run | null;
  list(w: Window): Page<C.Run>;                         // startedAt descending
}

export interface FxRepo {
  upsert(r: C.FxRateSet, fetchedAt: number): void;
  latest(): C.FxRateSet | null;
  lastFetchedAt(): number | null;
  history(): C.FxRateSet[];                             // ascending by date
}

export interface OriginView { origin: C.WishlistOrigin; kind: "export" | "retailer"; label: string } // export displayName, or "Audible wishlist"
export type EmptyReason = "no_tbr" | "no_check_yet" | "filtered_out" | "none_qualifying";

export type DealSort = "discount" | "price" | "title" | "found" | "retailer";
export interface DealsQuery {
  mode: "latest" | "all";
  search?: string;
  formats?: C.ConcreteFormat[];
  retailers?: C.RetailerCode[];
  dealType?: { exclude: true } | { only: string };      // exclude custom deals, or one custom deal type
  maxPrice?: C.Minor;                                    // extra filter in region currency, never above criteria
  sort: DealSort; dir: SortDir;                          // default discount desc
  window: Window;
}
export interface DealsPage extends Page<C.DealCard> {
  facets: { customDealTypes: string[]; retailers: C.RetailerCode[]; formats: C.ConcreteFormat[] };
  empty: EmptyReason | null; latestRunId: number | null; ratesDate: string | null;
}

export interface WishlistQuery {
  search?: string;
  formats?: C.FormatCode[];
  origin?: C.WishlistOrigin;                             // a single export or a retailer wishlist
  muted?: "include" | "only" | "exclude";                // default "include"
  multiList?: boolean;                                   // only books on more than one list
  withDeal?: boolean;
  sort: "title" | "author" | "added" | "discount"; dir: SortDir;
  window: Window;
}
export interface WishlistRow extends C.FormattedBookKey {  // tbr_book rows, internal excluded
  imageUrl: string | null;
  origins: OriginView[];                                 // every origin with this title+authors
  muted: boolean;
  bestDeal: { retailer: C.RetailerCode; price: C.DisplayPrice; discountPct: number } | null; // qualifying active offers only
  addedAt: number;                                       // min firstSeen across origins
}
export interface TbrTotals { tbr: number; multiList: number; muted: number }   // multiList: distinct books with ≥2 origins
export interface WishlistPage extends Page<WishlistRow> { totals: TbrTotals; origins: OriginView[]; empty: EmptyReason | null }

export interface ExportView extends C.LibraryExport {
  overlap: number;          // its to-read books also present in any other origin (on matchKey)
  onTbr: number;            // its books that are still on the TBR after the ownership filter
}
export interface ExportRemovalPreview { exportId: number; leaveTbr: number; stayViaOtherList: number }

export interface LibraryQuery {
  search?: string; retailers?: C.RetailerCode[]; formats?: C.ConcreteFormat[];
  sort: "title" | "author" | "retailer" | "lastSeen"; dir: SortDir; window: Window;
}
export interface LibraryRetailerSummary { retailer: C.RetailerCode; tracked: boolean; count: number; sync: C.SyncStatus }

export type HistoryRange = "90d" | "1y" | "all";
export interface HistoryPoint { at: number; current: C.DisplayPrice; list: C.DisplayPrice; isHeartbeat: boolean }
export interface BookDetail extends C.BookKey {
  imageUrl: string | null;
  format: C.ConcreteFormat;          // requested, else the tbr concrete format, else the format of the best offer, else audiobook
  formats: C.ConcreteFormat[];       // formats with any non-internal observation or on the TBR
  tbrFormats: C.FormatCode[];        // empty = not on the TBR
  owned: { retailer: C.RetailerCode; format: C.ConcreteFormat }[];  // loose match (BookMatchIndex)
  origins: OriginView[];
  muted: boolean;
  offers: C.Offer[];                 // active per retailer for `format`, qualifying or not, display ascending, non-internal
  summary: C.PriceSummary;
  history: { retailer: C.RetailerCode; points: HistoryPoint[] }[];  // each point converted at its own date
  range: HistoryRange;
  ratesDate: string | null;
}

export interface Views {
  deals(q: DealsQuery): DealsPage;
  offersForRun(runId: number): C.DealCard[];             // the "found so far" list during a check
  wishlist(q: WishlistQuery): WishlistPage;
  tbrTotals(): TbrTotals;
  exports(): ExportView[];
  exportRemovalPreview(id: number): ExportRemovalPreview;
  library(q: LibraryQuery): Page<C.OwnedBook>;
  librarySummary(): LibraryRetailerSummary[];
  book(key: C.BookKey, o: { format?: C.ConcreteFormat; range: HistoryRange }): BookDetail | null;
}
export interface HousekeepingReport { observationsDeleted: number; unknownsExpired: number; wishlistExpired: number; ownedExpired: number; fxDeleted: number }
export interface Maintenance {
  /** In one tx: core.buildTbr(listForTbr(tracked), owned.listFor(tracked), tracked) → tbr.replaceAll. No network. */
  rebuildTbr(now: number): { added: number; removed: number; tbrCount: number };
  housekeeping(now: number): HousekeepingReport;          // spec §6.6; muted books keep their history
  /** Spec §8.7 save. The caller has already saved `next` with retailers untracked for the region.
   *  Runs housekeeping, rebuildTbr, unknowns.clear and clearIncompleteEnrichment. */
  afterSettingsSaved(prev: C.Settings, next: C.Settings, now: number): void;
  deleteAll(): Promise<void>;                             // every table, including connection, plus vault.destroy()
}

export type BackupTable = "settings" | "library_export" | "wishlist_item" | "wishlist_sync" | "tbr_book" | "book_pref"
  | "price_observation" | "fx_rate" | "run" | "unknown_book" | "owned_book" | "library_sync";
export interface BackupFileV1 {
  format: "dog-ear-deals-backup";
  version: 1;
  schemaVersion: number;                                  // migration version at export
  exportedAt: number;
  tables: Record<BackupTable, { columns: string[]; rows: unknown[][] }>;   // never "connection"
}
export interface BackupPreview { ok: true; exportedAt: number; counts: Record<BackupTable, number> }
export type BackupError = { ok: false; error: "not_backup" | "newer_version" | "corrupt" };
export interface BackupService {
  create(now: number): BackupFileV1;
  inspect(json: unknown): BackupPreview | BackupError;
  /** Replaces all data, connections included. Older schemaVersion is migrated forward; runs left "running" become "cancelled". */
  restore(file: BackupFileV1): Promise<void>;
}

export interface Database {
  tx<T>(fn: () => T): T; readonly schemaVersion: number; readonly driver: "opfs" | "memory";
  settings: SettingsRepo; connections: ConnectionRepo; exports: ExportRepo; wishlist: WishlistRepo; tbr: TbrRepo;
  prefs: PrefRepo; owned: OwnedRepo; prices: PriceRepo; unknowns: UnknownRepo; runs: RunRepo; fx: FxRepo;
  views: Views; maintenance: Maintenance; backup: BackupService; close(): void;
}