/** The persisted state of the sample engine, and the two starting points: a fresh device and a fully set-up one. */
import { PROVIDER_RETAILERS, RETAILERS, RETAILER_FORMAT } from "../../../core";
import type {
  BookKey, ConnectionState, LibraryExport, OwnedBook, ProviderCode, RetailerCode, RetailerRunSummary, Run,
  RunWarning, Settings, SyncStatus,
} from "../../../engine/api";
import { defaultCriteria, toDisplayPrice, discountPct, isQualifying } from "./money";
import { fillPrehistory, newSeries, profileFor, type StoredSeries } from "./prices";
import { hash32 } from "./random";
import { exactKey, matchKey, searchText } from "./text";
import { DAY, HOUR, RUN1_AT, RUN2_AT, worldFor, type World } from "./world";

export const STORAGE_KEY = "dogear.sample.v1";
export type Preset = "fresh" | "onboarded";

export interface StoredItem { title: string; authors: string; firstSeen: number }
export interface StoredExport extends LibraryExport { items: StoredItem[] }
export interface StoredConnection { state: ConnectionState; label: string | null; updatedAt: number }
export interface StoredLibrary { count: number; firstSeen: number; lastSeen: number }

export interface SampleState {
  v: 1;
  seed: number;
  epoch: number;                       // series times are seconds relative to this
  settings: Settings;
  proxyDisabled: boolean;
  connections: Record<ProviderCode, StoredConnection>;
  pending: {
    amazon: { createdAt: number; expiresAt: number } | null;
    kobo: { code: string; activationUrl: string; createdAt: number; expiresAt: number } | null;
  };
  exports: StoredExport[];
  nextExportId: number;
  wishlists: Partial<Record<RetailerCode, StoredItem[]>>;
  wishlistSync: Partial<Record<RetailerCode, SyncStatus>>;
  libraries: Partial<Record<RetailerCode, StoredLibrary>>;   // the world's library for that retailer, synced
  librarySync: Partial<Record<RetailerCode, SyncStatus>>;
  muted: string[];                     // exactKey
  series: StoredSeries[];
  runs: Run[];
  nextRunId: number;
  lastBackupAt: number | null;
}

export const PROVIDERS: readonly ProviderCode[] = ["amazon", "chirp", "librofm", "kobo"];

export function freshState(seed: number, now: number): SampleState {
  const disconnected = (): StoredConnection => ({ state: "disconnected", label: null, updatedAt: now });
  return {
    v: 1,
    seed,
    epoch: now,
    settings: {
      region: "us",
      trackedRetailers: [],
      criteria: defaultCriteria("us"),
      memberships: { kindleUnlimited: null, audiblePlus: null, koboPlus: null },
      onboarding: { status: "not_started", step: "welcome", sourcesPicked: [], updatedAt: now },
    },
    proxyDisabled: false,
    connections: { amazon: disconnected(), chirp: disconnected(), librofm: disconnected(), kobo: disconnected() },
    pending: { amazon: null, kobo: null },
    exports: [],
    nextExportId: 1,
    wishlists: {},
    wishlistSync: {},
    libraries: {},
    librarySync: {},
    muted: [],
    series: [],
    runs: [],
    nextRunId: 1,
    lastBackupAt: null,
  };
}

const sync = (retailer: RetailerCode, lastOkAt: number | null, attempt?: { at: number; ok: boolean; details: string | null }): SyncStatus => ({
  retailer,
  lastOkAt,
  lastFullOkAt: lastOkAt === null ? null : lastOkAt - 3 * DAY,
  lastAttemptAt: attempt?.at ?? lastOkAt,
  lastAttemptOk: attempt ? attempt.ok : lastOkAt === null ? null : true,
  details: attempt?.details ?? null,
});

/** A device that finished setup weeks ago: three exports, four connections in mixed states, 90 days of prices. */
export function onboardedState(seed: number, now: number): SampleState {
  const world = worldFor(seed);
  const s = freshState(seed, now);
  s.settings = {
    region: "us",
    trackedRetailers: [...RETAILERS],
    criteria: defaultCriteria("us"),
    memberships: { kindleUnlimited: false, audiblePlus: false, koboPlus: false },
    onboarding: { status: "finished", step: "first_check", sourcesPicked: ["storygraph", "goodreads", "audible", "librofm"], updatedAt: now - 44 * DAY },
  };
  s.connections = {
    amazon: { state: "connected", label: "Amazon account", updatedAt: now - 44 * DAY },
    chirp: { state: "disconnected", label: null, updatedAt: now - 44 * DAY },
    librofm: { state: "connected", label: "reader@example.com", updatedAt: now - 44 * DAY },
    kobo: { state: "expired", label: "Kobo account", updatedAt: now - 3 * HOUR },
  };
  s.exports = world.exports.map((e, i) => {
    const importedAt = now - e.importedDaysAgo * DAY;
    return {
      id: i + 1, kind: e.kind, displayName: e.displayName, filename: e.filename, importedAt,
      totalRows: e.toRead.length + e.other.length, toReadRows: e.toRead.length,
      items: e.toRead.map((b) => ({ ...b, firstSeen: importedAt })),
    };
  });
  s.nextExportId = s.exports.length + 1;
  const wl = (books: BookKey[] | undefined, from: number) =>
    (books ?? []).map((b, i) => ({ ...b, firstSeen: now - (from + i * 3) * DAY }));
  s.wishlists = { audible: wl(world.wishlists.audible, 2), librofm: wl(world.wishlists.librofm, 5) };
  s.wishlistSync = {
    audible: sync("audible", now - 2 * HOUR),
    librofm: sync("librofm", now - DAY - 3 * HOUR),
    kobo_ebook: sync("kobo_ebook", now - 21 * DAY, { at: now + RUN2_AT, ok: false, details: "expired: Sign-in expired" }),
  };
  const lib = (r: RetailerCode, lastSeen: number): StoredLibrary => ({ count: world.libraries[r]?.length ?? 0, firstSeen: now - 400 * DAY, lastSeen });
  s.libraries = {
    audible: lib("audible", now - 2 * HOUR),
    kindle: lib("kindle", now + RUN2_AT),
    librofm: lib("librofm", now - DAY - 3 * HOUR),
    kobo_ebook: lib("kobo_ebook", now - 21 * DAY),
  };
  s.librarySync = {
    audible: sync("audible", now - 2 * HOUR),
    kindle: sync("kindle", now + RUN2_AT),
    librofm: sync("librofm", now - DAY - 3 * HOUR),
    kobo_ebook: sync("kobo_ebook", now - 21 * DAY, { at: now + RUN2_AT, ok: false, details: "expired: Sign-in expired" }),
  };
  s.muted = world.muted.map(exactKey);

  // Prices: every TBR book at every retailer that sells its format, 90 days back.
  const criteria = s.settings.criteria;
  for (const row of buildTbrRows(s, world)) {
    for (const r of RETAILERS) {
      if (row.format !== "any" && row.format !== RETAILER_FORMAT[r]) continue;
      const profile = profileFor(seed, row, r, "USD");
      if (!profile.available) continue;
      const series = newSeries(row, r, profile);
      const qualifies = (price: number) => {
        const shown = toDisplayPrice({ amount: price, currency: series.c }, "us", null);
        return isQualifying({ price: shown, discountPct: discountPct(series.l, price), overridePriceEnforcement: false }, criteria);
      };
      fillPrehistory(seed, series, profile, now, qualifies);
      s.series.push(series);
    }
  }

  const tbrCount = buildTbrRows(s, world).length;
  s.runs = [pastRun(1, now + RUN1_AT, 228_000, 5, tbrCount, []), pastRun(2, now + RUN2_AT, 252_000, 8, tbrCount, [
    { code: "kindle_busy", message: "18 books weren't checked because Kindle was busy. We'll try them next time.", retailer: "kindle", at: now + RUN2_AT + 200_000 },
    { code: "kobo_timeout", message: "Kobo didn't answer this time. We'll retry Kobo on the next run.", retailer: "kobo_ebook", at: now + RUN2_AT + 140_000 },
  ])];
  s.nextRunId = 3;
  s.lastBackupAt = now - 13 * DAY;
  return s;
}

function pastRun(id: number, startedAt: number, durationMs: number, dealsFound: number, tbrCount: number, warnings: RunWarning[]): Run {
  const retailers: Partial<Record<RetailerCode, RetailerRunSummary>> = {};
  let proxyCalls = 0;
  for (const r of RETAILERS) {
    const failed = warnings.some((w) => w.code === "kobo_timeout") && r.startsWith("kobo");
    const busy = warnings.some((w) => w.code === "kindle_busy") && r === "kindle";
    const calls = failed ? 3 : 30 + (hash32(`${id}${r}`) % 40);
    proxyCalls += calls;
    retailers[r] = {
      status: failed ? "failed" : busy ? "partial" : "ok",
      skipReason: null,
      library: r === "chirp" ? null : { count: r === "audible" ? 1240 : r === "kindle" ? 312 : r === "librofm" ? 86 : 37, source: failed ? "stored_copy" : "incremental" },
      wishlist: r === "audible" || r === "librofm" ? { count: r === "audible" ? 12 : 6, reused: false } : null,
      priced: failed ? 0 : Math.round(tbrCount * 0.7) - (busy ? 18 : 0),
      unknown: failed ? 0 : Math.round(tbrCount * 0.1),
      skipped: busy ? 18 : 0,
      deals: failed ? 0 : r === "kobo_audiobook" ? 0 : Math.max(0, Math.round(dealsFound / 4)),
      proxyCalls: calls,
      error: failed ? { code: "timeout", message: "Kobo didn't answer this time." } : null,
    };
  }
  return {
    id, startedAt, updatedAt: startedAt + durationMs, finishedAt: startedAt + durationMs, status: "succeeded", error: null,
    summary: { retailers, warnings, durationMs, proxyCalls, dealsFound, tbrCount }, resume: null,
  };
}

// ---- TBR ----------------------------------------------------------------------------------------------------------------
export interface TbrRow {
  title: string; authors: string; format: "any" | "audiobook" | "ebook";
  mk: string; ek: string; origins: (`export:${number}` | `retailer:${RetailerCode}`)[]; addedAt: number; search: string;
}

/** Owned books of one retailer: the first `count` books of the world's library. */
export function ownedBooks(state: SampleState, retailer: RetailerCode, world: World = worldFor(state.seed)): OwnedBook[] {
  const lib = state.libraries[retailer];
  if (!lib) return [];
  return (world.libraries[retailer] ?? []).slice(0, lib.count).map((o) => ({
    title: o.book.title, authors: o.book.authors, retailer, format: o.format,
    ebookAsin: o.format === "ebook" && retailer === "kindle" ? `B0${(hash32(o.book.title) % 36 ** 8).toString(36).toUpperCase().padStart(8, "0")}` : null,
    audiobookIsbn: o.format === "audiobook" ? `979${String(hash32(`${o.book.title}${retailer}`)).padStart(10, "0").slice(0, 10)}` : null,
    imageUrl: null,
    firstSeen: Math.min(lib.lastSeen, state.epoch - o.boughtDaysAgo * DAY),
    lastSeen: lib.lastSeen,
  }));
}

/**
 * A small buildTbr: exports first (format "any"), then tracked retailer wishlists in tracked order, deduped on
 * matchKey; books owned at a tracked retailer drop that format (or leave, when owned in both).
 */
export function buildTbrRows(state: SampleState, world: World = worldFor(state.seed)): TbrRow[] {
  const tracked = state.settings.trackedRetailers;
  interface Acc { book: BookKey; formats: Set<string>; origins: TbrRow["origins"]; addedAt: number }
  const acc = new Map<string, Acc>();
  const add = (b: StoredItem, origin: TbrRow["origins"][number], format: string) => {
    const mk = matchKey(b);
    let a = acc.get(mk);
    if (!a) acc.set(mk, (a = { book: { title: b.title, authors: b.authors }, formats: new Set(), origins: [], addedAt: b.firstSeen }));
    a.formats.add(format);
    if (!a.origins.includes(origin)) a.origins.push(origin);
    a.addedAt = Math.min(a.addedAt, b.firstSeen);
  };
  const exports = state.exports.slice().sort((x, y) => x.importedAt - y.importedAt || x.id - y.id);
  for (const e of exports) for (const item of e.items) add(item, `export:${e.id}`, "any");
  for (const r of tracked) for (const item of state.wishlists[r] ?? []) add(item, `retailer:${r}`, RETAILER_FORMAT[r]);

  const owned = new Map<string, Set<string>>();
  for (const r of tracked) {
    for (const o of ownedBooks(state, r, world)) {
      const mk = matchKey(o);
      if (!owned.has(mk)) owned.set(mk, new Set());
      owned.get(mk)!.add(o.format);
    }
  }
  const rows: TbrRow[] = [];
  for (const [mk, a] of acc) {
    const own = owned.get(mk) ?? new Set<string>();
    const formats: TbrRow["format"][] = [];
    if (a.formats.has("any")) {
      if (own.has("audiobook") && own.has("ebook")) continue;
      formats.push(own.has("audiobook") ? "ebook" : own.has("ebook") ? "audiobook" : "any");
    } else {
      for (const f of ["audiobook", "ebook"] as const) if (a.formats.has(f) && !own.has(f)) formats.push(f);
    }
    for (const format of formats) {
      rows.push({
        ...a.book, format, mk, ek: exactKey(a.book), origins: a.origins, addedAt: a.addedAt,
        search: searchText(a.book),
      });
    }
  }
  return rows;
}

// ---- Persistence --------------------------------------------------------------------------------------------------------
export function loadState(storage: Storage | null): SampleState | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SampleState>;
    if (parsed.v !== 1 || typeof parsed.seed !== "number" || !parsed.settings || !Array.isArray(parsed.series)) return null;
    return parsed as SampleState;
  } catch {
    return null;
  }
}

/** Returns false when the browser refused the write (quota); the state then lives in memory only. */
export function saveState(storage: Storage | null, state: SampleState): boolean {
  if (!storage) return true;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function providerRetailers(p: ProviderCode): RetailerCode[] {
  return [...PROVIDER_RETAILERS[p]];
}
