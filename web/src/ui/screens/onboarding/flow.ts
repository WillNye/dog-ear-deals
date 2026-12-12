/** Step order, routes and the store model for first-run setup. Pure: no React, no engine calls. */
import { PROVIDER_LABEL, RETAILERS, RETAILER_REGIONS } from "../../../core";
import type {
  LibraryExportKind, Memberships, OnboardingStep, ProviderCode, RegionCode, RetailerCode, Settings,
} from "../../../engine/api";
import { READING_APPS } from "../../components/readingApps";

export const TOTAL_STEPS = 6;
export const STEP_NUMBER: Readonly<Record<OnboardingStep, number>> = {
  welcome: 1, sources: 2, import: 3, stores: 4, connect: 5, ready: 6, first_check: 6,
};
/** The desktop step rail. */
export const STEP_RAIL = ["Welcome", "Your list", "Import", "Stores", "Connect", "Ready"] as const;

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
/** Store wishlists offered on the sources step. Kobo's wishlist is read through its eBook store. */
export const WISHLIST_SOURCES: readonly RetailerCode[] = ["audible", "librofm", "chirp", "kobo_ebook"];
export type SourcePick = LibraryExportKind | RetailerCode;

export function isReadingApp(x: string): x is LibraryExportKind {
  return (READING_APP_KINDS as readonly string[]).includes(x);
}
/** Reading apps picked on step 2, in display order: one import screen each. */
export function importQueue(picked: readonly SourcePick[]): LibraryExportKind[] {
  return READING_APP_KINDS.filter((k) => picked.includes(k));
}

// ---- stores -------------------------------------------------------------------------------------------------------
/** One toggle per store on step 4. Kobo eBooks and audiobooks share a sign-in and a toggle. */
export type StoreId = "audible" | "kindle" | "librofm" | "chirp" | "kobo";
export const STORE_ORDER: readonly StoreId[] = ["audible", "kindle", "librofm", "chirp", "kobo"];
export const STORE_LABEL: Readonly<Record<StoreId, string>> = {
  audible: "Audible", kindle: "Kindle", librofm: "Libro.fm", chirp: "Chirp", kobo: "Kobo",
};
export const STORE_RETAILERS: Readonly<Record<StoreId, readonly RetailerCode[]>> = {
  audible: ["audible"], kindle: ["kindle"], librofm: ["librofm"], chirp: ["chirp"], kobo: ["kobo_ebook", "kobo_audiobook"],
};
export const STORE_MEMBERSHIP: Readonly<Partial<Record<StoreId, { key: keyof Memberships; question: string }>>> = {
  audible: { key: "audiblePlus", question: "In Audible Plus?" },
  kindle: { key: "kindleUnlimited", question: "Kindle Unlimited?" },
  kobo: { key: "koboPlus", question: "Kobo Plus?" },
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

/** Step 5 is skipped when nothing tracked needs a sign-in (Chirp alone, without its wishlist). */
export function needsConnectStep(s: Pick<Settings, "trackedRetailers" | "onboarding">): boolean {
  const providers = trackedProviders(s.trackedRetailers);
  return providers.some((p) => p !== "chirp") || (providers.includes("chirp") && s.onboarding.sourcesPicked.includes("chirp"));
}

/** Where Continue goes after the stores step. */
export function afterStores(s: Pick<Settings, "trackedRetailers" | "onboarding">): OnboardingStep {
  return needsConnectStep(s) ? "connect" : "ready";
}
