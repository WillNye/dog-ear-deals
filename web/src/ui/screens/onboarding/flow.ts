/** Step order, routes and the store model for first-run setup. Pure: no React, no engine calls. */
import { PROVIDER_LABEL, RETAILERS, RETAILER_REGIONS } from "../../../core";
import type {
  LibraryExportKind, Memberships, OnboardingStep, ProviderCode, RegionCode, RetailerCode, Settings,
} from "../../../engine/api";
import { READING_APPS } from "../../components/readingApps";

/**
 * Five steps. Importing a list is part of "Your list": the reading-app picker and each app's import guide share
 * step 2, since a reader can go round that loop once per list (or skip it).
 */
export const TOTAL_STEPS = 5;
export const STEP_NUMBER: Readonly<Record<OnboardingStep, number>> = {
  welcome: 1, sources: 2, import: 2, stores: 3, connect: 4, ready: 5, first_check: 5,
};
/** The desktop step rail. */
export const STEP_RAIL = ["Welcome", "Your list", "Stores", "Connect", "Ready"] as const;

const STEP_PATH: Readonly<Record<OnboardingStep, string>> = {
  welcome: "/setup",
  sources: "/setup/sources",
  import: "/setup/import",
  stores: "/setup/stores",
  connect: "/setup/connect",
  ready: "/setup/ready",
  first_check: "/setup/check",
};
export function stepPath(step: OnboardingStep): string {
  return STEP_PATH[step] ?? "/setup";
}

// ---- sources ----------------------------------------------------------------------------------------------------
/** Reading apps, in the shared guide's order (ui/components/readingApps). */
export const READING_APP_KINDS: readonly LibraryExportKind[] = READING_APPS.map((a) => a.kind);

export function isReadingApp(x: string): x is LibraryExportKind {
  return (READING_APP_KINDS as readonly string[]).includes(x);
}
/**
 * The reading apps a reader has opened an import guide for, oldest first (`onboarding.sourcesPicked`). Store codes
 * saved there by older versions (when step 2 offered store wishlists) are ignored: a connected store's wishlist is
 * always synced, whatever was picked.
 */
export function readingAppsPicked(picked: readonly string[]): LibraryExportKind[] {
  return picked.filter(isReadingApp);
}
/** `sourcesPicked` after opening `kind`'s import guide: reading apps only, `kind` last, no repeats. */
export function pickReadingApp(picked: readonly string[], kind: LibraryExportKind): LibraryExportKind[] {
  return [...readingAppsPicked(picked).filter((k) => k !== kind), kind];
}

// ---- stores -------------------------------------------------------------------------------------------------------
/** One toggle per store on the stores step (3). Kobo eBooks and audiobooks share a sign-in and a toggle. */
export type StoreId = "audible" | "kindle" | "librofm" | "chirp" | "kobo";
export const STORE_ORDER: readonly StoreId[] = ["audible", "kindle", "librofm", "chirp", "kobo"];
export const STORE_LABEL: Readonly<Record<StoreId, string>> = {
  audible: "Audible", kindle: "Kindle", librofm: "Libro.fm", chirp: "Chirp", kobo: "Kobo",
};
export const STORE_RETAILERS: Readonly<Record<StoreId, readonly RetailerCode[]>> = {
  audible: ["audible"], kindle: ["kindle"], librofm: ["librofm"], chirp: ["chirp"], kobo: ["kobo_ebook", "kobo_audiobook"],
};
export const STORE_MEMBERSHIP: Readonly<Partial<Record<StoreId, { key: keyof Memberships; question: string }>>> = {
  audible: { key: "audiblePlus", question: "Are you an active Audible Plus member?" },
  kindle: { key: "kindleUnlimited", question: "Are you an active Kindle Unlimited member?" },
  kobo: { key: "koboPlus", question: "Are you an active Kobo Plus member?" },
};

export function storeOf(r: RetailerCode): StoreId {
  return r === "kobo_ebook" || r === "kobo_audiobook" ? "kobo" : r;
}
export function storesOf(tracked: readonly RetailerCode[]): StoreId[] {
  return STORE_ORDER.filter((s) => STORE_RETAILERS[s].some((r) => tracked.includes(r)));
}
export function retailersOf(stores: Iterable<StoreId>): RetailerCode[] {
  const set = new Set([...stores].flatMap((s) => STORE_RETAILERS[s]));
  return RETAILERS.filter((r) => set.has(r));
}
export function storeAvailable(store: StoreId, region: RegionCode): boolean {
  return STORE_RETAILERS[store].some((r) => RETAILER_REGIONS[r].includes(region));
}

const REGION_NAME: Readonly<Record<RegionCode, string>> = {
  us: "the US", ca: "Canada", uk: "the UK", au: "Australia", fr: "France", de: "Germany", it: "Italy", es: "Spain",
  jp: "Japan", in: "India", br: "Brazil",
};
/** Why a store can't be picked in this region, or null. */
export function unavailableReason(store: StoreId, region: RegionCode): string | null {
  if (storeAvailable(store, region)) return null;
  switch (store) {
    case "chirp":
      return "Chirp only sells in the US and Canada";
    case "librofm":
      return "Libro.fm only sells in the US, Canada, the UK and Australia";
    case "audible":
    case "kindle":
      return `${STORE_LABEL[store]} sign-in isn't available in ${REGION_NAME[region]} yet`;
    default:
      return `${STORE_LABEL[store]} doesn't sell in ${REGION_NAME[region]}`;
  }
}

/** The stores in `on` that sell in `region`: what the stores step saves after a region change. */
export function availableStores(on: Iterable<StoreId>, region: RegionCode): Set<StoreId> {
  return new Set([...on].filter((s) => storeAvailable(s, region)));
}

/**
 * The region the stores step starts on. A region already confirmed (setup finished, or the reader got past the stores
 * step, or anything but the database's "us" default) is kept; otherwise it is the app's guess from the browser, which
 * the stores step saves on Continue.
 */
export function setupRegion(s: Pick<Settings, "region" | "onboarding">, guess: RegionCode): RegionCode {
  const o = s.onboarding;
  const confirmed = o.status === "finished" || o.step === "connect" || o.step === "ready" || o.step === "first_check" || s.region !== "us";
  return confirmed ? s.region : guess;
}

/**
 * The Whispersync tip on the stores step. Owning a Kindle ebook lets Audible sell its narration as a cheap add-on, and
 * pricing counts that in only when both Audible and Kindle are tracked (never in Canada, see applyWhispersync).
 * "add_kindle": Audible is on and Kindle is off. "both": both are on. null: nothing to say.
 */
export function whispersyncTip(on: ReadonlySet<StoreId>, region: RegionCode): "add_kindle" | "both" | null {
  if (region === "ca" || !storeAvailable("audible", region) || !storeAvailable("kindle", region)) return null;
  if (!on.has("audible")) return null;
  return on.has("kindle") ? "both" : "add_kindle";
}

/** Unanswered membership questions for the stores that are on. */
export function unansweredQuestions(on: ReadonlySet<StoreId>, answers: Partial<Memberships>): number {
  let n = 0;
  for (const s of on) {
    const m = STORE_MEMBERSHIP[s];
    if (m && (answers[m.key] === null || answers[m.key] === undefined)) n++;
  }
  return n;
}

// ---- connections --------------------------------------------------------------------------------------------------
/** Providers that must be signed in before their stores are checked. Chirp prices without a sign-in. */
export const SIGN_IN_REQUIRED: readonly ProviderCode[] = ["amazon", "librofm", "kobo"];
const PROVIDER_ORDER: readonly ProviderCode[] = ["amazon", "librofm", "chirp", "kobo"];
export const PROVIDER_SUB: Readonly<Record<ProviderCode, string>> = {
  amazon: "Audible + Kindle", librofm: "Audiobooks", chirp: "Audiobooks", kobo: "eBooks + audiobooks",
};
export { PROVIDER_LABEL };

export function trackedProviders(tracked: readonly RetailerCode[]): ProviderCode[] {
  const has = (p: ProviderCode) =>
    p === "amazon" ? tracked.includes("audible") || tracked.includes("kindle")
      : p === "kobo" ? tracked.includes("kobo_ebook") || tracked.includes("kobo_audiobook")
        : tracked.includes(p);
  return PROVIDER_ORDER.filter(has);
}

/**
 * The connect step is skipped only when no store is tracked. Chirp prices without a sign-in, but signing in is what
 * brings in its wishlist and library, so Chirp alone still gets the (optional) connect step.
 */
export function needsConnectStep(s: Pick<Settings, "trackedRetailers">): boolean {
  return trackedProviders(s.trackedRetailers).length > 0;
}

/** Where Continue goes after the stores step. */
export function afterStores(s: Pick<Settings, "trackedRetailers">): OnboardingStep {
  return needsConnectStep(s) ? "connect" : "ready";
}
