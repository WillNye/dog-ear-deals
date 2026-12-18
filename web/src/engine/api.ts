import type {
  BookKey, ConcreteFormat, DealCard, DealCriteria, ExportDiff, LibraryExportKind, Memberships, OnboardingState,
  OwnedBook, ParseExportError, ProviderCode, RegionCode, RetailerCode, Run, RunSummary, RunWarning, Settings, SyncStatus,
} from "../core";
import type {
  BackupError, BackupPreview, BookDetail, ConnectionState, DealsPage, DealsQuery, ExportRemovalPreview, ExportView,
  HistoryRange, LibraryQuery, LibraryRetailerSummary, Page, TbrTotals, Window, WishlistPage, WishlistQuery,
} from "../db/api";

export type * from "../core";
export type * from "../db/api";

export type DataTopic = "settings" | "exports" | "wishlist" | "tbr" | "library" | "prices" | "runs" | "connections" | "prefs" | "fx";
export type Phase = "library" | "wishlist" | "match" | "prices";

export interface RetailerProgress {
  retailer: RetailerCode;
  phase: Phase | "waiting" | "done" | "skipped" | "failed";
  done: number;              // e.g. "Library: 1,240 books so far…"
  total: number | null;
  deals: number;
  note: string | null;       // e.g. "Kindle was busy; 18 books not checked"
}
export interface JobSnapshot {
  id: string;
  kind: "check" | "sync";
  runId: number | null;      // checks only
  startedAt: number;
  status: "running" | "cancelling" | "resuming" | "succeeded" | "failed" | "cancelled";
  retailers: RetailerProgress[];
  warnings: RunWarning[];
  dealsFound: number;
  summary: RunSummary | null; // set when finished
}
export type SignInState = "waiting" | "connected" | "expired" | "failed" | "cancelled";
export type EngineEvent =
  | { type: "job"; job: JobSnapshot }                          // full snapshot, at most 4 per second
  | { type: "deal"; jobId: string; deal: DealCard }            // a new qualifying deal written during a check
  | { type: "data"; topics: DataTopic[] }                      // invalidate cached queries
  | { type: "signin"; provider: ProviderCode; state: SignInState; message: string | null }
  | { type: "proxy"; disabled: boolean }                       // kill switch (§12.4)
  | { type: "fatal"; message: string };                        // DB failed to open
export type EngineListener = (e: EngineEvent) => void;

export interface EngineStatus {
  ready: boolean; driver: "opfs" | "memory"; schemaVersion: number; proxyDisabled: boolean; job: JobSnapshot | null;
  error: string | null;
}
export interface RetailerReadiness {
  retailer: RetailerCode; provider: ProviderCode; tracked: boolean;
  status: "ready" | "anonymous" | "not_connected" | "expired" | "unavailable_in_region";
}
/** Why there is nothing to check: no tracked store in the region, or an empty TBR with no wishlist that could fill it. */
export type NothingToCheck = "no_store" | "no_books";
export interface RunGate {
  state: "ready" | "cooldown" | "busy" | "paused" | "nothing_to_check";
  nextCheckAt: number | null;      // cooldown end
  lastSucceededAt: number | null;
  retailers: RetailerReadiness[];
  nothingToCheck?: NothingToCheck; // set with state nothing_to_check only
}
export type StartResult =
  | { ok: true; jobId: string }
  | { ok: false; reason: "nothing_to_check"; nothingToCheck: NothingToCheck }
  | { ok: false; reason: Exclude<RunGate["state"], "ready" | "nothing_to_check"> }
  | { ok: false; reason: "needs_connection"; retailers: RetailerCode[] };

export interface ConnectionView {
  provider: ProviderCode;
  retailers: RetailerCode[];       // two for amazon and kobo → labelled "shared"
  state: ConnectionState;
  label: string | null;
  pending: null | { kind: "amazon"; expiresAt: number } | { kind: "kobo"; code: string; activationUrl: string; expiresAt: number };
}
export type SignInError = "bad_credentials" | "wrong_url" | "expired" | "timeout" | "unavailable" | "disabled" | "verification_failed" | "cancelled";
export type SignInResult = { ok: true; connection: ConnectionView } | { ok: false; error: SignInError; message: string };

export type ExportPreview =
  | { ok: true; previewId: string; kind: LibraryExportKind; filename: string; suggestedName: string;
      totalRows: number; toReadRows: number; sample: BookKey[] /* ≤5 */;
      sameKind: ExportView[];      // always [] (decision 14); kept for type stability
    }
  | { ok: false; error: ParseExportError; missingColumns?: string[] };
export type ImportChoice = { mode: "new" } | { mode: "keepBoth" } | { mode: "replace"; exportId: number };
export type ImportResult =
  | { ok: true; export: ExportView; diff: ExportDiff | null /* set for replace */; totals: TbrTotals }
  | { ok: false; error: "needs_choice" | "preview_expired" | "not_found" };
export type ImportFile = File | { name: string; text: string };

export interface StructuralSettingsPatch { region?: RegionCode; trackedRetailers?: RetailerCode[] }
export interface StructuralChangePreview {
  untracked: RetailerCode[];          // not available in the new region; untracked on save
  amazonReconnect: boolean;           // region change while Amazon is connected
  criteria: DealCriteria;             // rebased to the new region's currency
}
export interface AboutInfo { siteVersion: string; proxyApiVersion: number; ratesDate: string | null }
export interface StorageInfo { driver: "opfs" | "memory"; usageBytes: number | null; quotaBytes: number | null }

export interface EngineApi {
  // lifecycle and events
  init(o: { getTurnstileToken: () => Promise<string> }): Promise<EngineStatus>; // opens DB; resumes or cancels an interrupted run
  status(): Promise<EngineStatus>;
  subscribe(listener: EngineListener): Promise<number>;
  unsubscribe(id: number): Promise<void>;
  setVisible(visible: boolean): Promise<void>;          // the UI forwards visibilitychange (§6.4)
  storageInfo(): Promise<StorageInfo>;
  about(): Promise<AboutInfo>;

  // settings and onboarding
  getSettings(): Promise<Settings>;
  /** Criteria, memberships, onboarding: saved immediately, no housekeeping. Throws on validateCriteria errors. */
  updateSettings(patch: { criteria?: DealCriteria; memberships?: Partial<Memberships>; onboarding?: Partial<OnboardingState> }): Promise<Settings>;
  previewStructuralChange(patch: StructuralSettingsPatch): Promise<StructuralChangePreview>;
  /** Explicit Save: untrack unavailable retailers, rebase criteria, maintenance.afterSettingsSaved.
   *  A region change disconnects Amazon (§6.5). */
  saveStructuralSettings(patch: StructuralSettingsPatch): Promise<Settings>;

  // library exports (parsed on the device, never kept)
  listExports(): Promise<ExportView[]>;
  previewExport(file: ImportFile): Promise<ExportPreview>;          // parse only; held in worker memory for 10 min
  /** Always adds a new export; `choice` is accepted for signature stability and ignored. Then rebuildTbr. */
  commitExport(previewId: string, choice?: ImportChoice): Promise<ImportResult>;
  /** "Update with a newer file" for one export: preview and commit in one step, returning the diff. */
  updateExport(exportId: number, file: ImportFile): Promise<ImportResult | { ok: false; error: ParseExportError | "kind_mismatch" }>;
  renameExport(exportId: number, displayName: string): Promise<ExportView>;
  previewRemoveExport(exportId: number): Promise<ExportRemovalPreview>;
  removeExport(exportId: number): Promise<TbrTotals>;               // then rebuildTbr

  // connections and sign-in
  listConnections(): Promise<ConnectionView[]>;
  amazonBegin(): Promise<{ url: string; expiresAt: number }>;        // pending sign-in kept 15 min
  amazonComplete(sharedOrPasted: string): Promise<SignInResult>;     // clipboard text, shared URL or pasted address
  signInChirp(c: { email: string; password: string }): Promise<SignInResult>;
  signInLibro(c: { username: string; password: string }): Promise<SignInResult>;
  koboBegin(): Promise<{ ok: true; code: string; activationUrl: string; expiresAt: number } | { ok: false; error: SignInError; message: string }>;
  cancelSignIn(provider: "amazon" | "kobo"): Promise<void>;          // Kobo polling stops; "signin" event "cancelled"
  disconnect(provider: ProviderCode): Promise<void>;                 // amazon: deregister, best effort

  // network jobs (one at a time)
  getRunGate(): Promise<RunGate>;
  startCheck(o: { skip: RetailerCode[] }): Promise<StartResult>;    // spec §9; "Skip this time"
  syncNow(): Promise<StartResult>;                                   // spec §9.1; not limited by the cooldown
  cancelJob(): Promise<void>;
  getJob(): Promise<JobSnapshot | null>;

  // queries
  deals(q: DealsQuery): Promise<DealsPage>;
  wishlist(q: WishlistQuery): Promise<WishlistPage>;
  tbrTotals(): Promise<TbrTotals>;
  library(q: LibraryQuery): Promise<Page<OwnedBook>>;
  librarySummary(): Promise<LibraryRetailerSummary[]>;
  wishlistSyncStatus(): Promise<SyncStatus[]>;
  book(key: BookKey, o: { format?: ConcreteFormat; range: HistoryRange }): Promise<BookDetail | null>;
  setMuted(key: BookKey, muted: boolean): Promise<void>;
  runs(w: Window): Promise<Page<Omit<Run, "resume">>>;
  run(id: number): Promise<Omit<Run, "resume"> | null>;

  // backup and data
  exportBackup(): Promise<{ filename: string; blob: Blob }>;        // dog-ear-deals-backup-YYYY-MM-DD.json
  previewBackup(file: File): Promise<BackupPreview | BackupError>;
  restoreBackup(file: File): Promise<void>;                          // UI confirms first; amazon deregister best effort
  deleteAllData(): Promise<void>;
}
