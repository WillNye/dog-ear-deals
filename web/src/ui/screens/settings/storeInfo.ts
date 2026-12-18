import { PROVIDER_LABEL, PROVIDER_RETAILERS, REGION_LABEL, REGIONS, RETAILER_LABEL, RETAILER_REGIONS } from "../../../core";
import type { Memberships, ProviderCode, RegionCode, RetailerCode } from "../../../engine/api";

/** Chirp has no full-wishlist query: its wishlist sync sees only books on sale. Same words as setup. */
export const CHIRP_WISHLIST_NOTE = "Chirp’s wishlist brings in only books on sale right now.";
export const CHIRP_WISHLIST_SIGN_IN = "Sign in to bring in your Chirp wishlist (only books on sale right now).";

/** Card order: the mockup's two desktop columns are [Amazon, Chirp] and [Kobo, Libro.fm]. */
export const PROVIDER_ORDER: readonly ProviderCode[] = ["amazon", "chirp", "kobo", "librofm"];

export type MembershipKey = keyof Memberships;

/** Which membership question sits under a tracked retailer. Kobo Plus covers both Kobo stores, asked once. */
export const RETAILER_MEMBERSHIP: Readonly<Partial<Record<RetailerCode, MembershipKey>>> = {
  audible: "audiblePlus",
  kindle: "kindleUnlimited",
  kobo_ebook: "koboPlus",
  kobo_audiobook: "koboPlus",
};

/** The membership's name, for summaries ("Audible Plus: Yes"). */
export const MEMBERSHIP_NAME: Readonly<Record<MembershipKey, string>> = {
  audiblePlus: "Audible Plus",
  kindleUnlimited: "Kindle Unlimited",
  koboPlus: "Kobo Plus",
};
/** The question asked under a tracked store. */
export const MEMBERSHIP_LABEL: Readonly<Record<MembershipKey, string>> = {
  audiblePlus: "Are you an active Audible Plus member?",
  kindleUnlimited: "Are you an active Kindle Unlimited member?",
  koboPlus: "Are you an active Kobo Plus member?",
};

/** Short names for "Prices in …" lists and "Not in the UK" pills. */
const REGION_SHORT: Readonly<Record<RegionCode, string>> = {
  us: "the US", ca: "Canada", uk: "the UK", au: "Australia", fr: "France", de: "Germany", it: "Italy",
  es: "Spain", jp: "Japan", in: "India", br: "Brazil",
};

export function regionShort(region: RegionCode): string {
  return REGION_SHORT[region];
}

export function sellsIn(retailer: RetailerCode, region: RegionCode): boolean {
  return RETAILER_REGIONS[retailer].includes(region);
}

export function providerSellsIn(provider: ProviderCode, region: RegionCode): boolean {
  return PROVIDER_RETAILERS[provider].some((r) => sellsIn(r, region));
}

function joinAnd(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * Why a store can't be used in a region, in the mockup's words: "Chirp only sells in the US and Canada.",
 * "Amazon sign-in isn't available in Brazil yet." Null when it sells there.
 */
export function unavailableReason(provider: ProviderCode, region: RegionCode): string | null {
  if (providerSellsIn(provider, region)) return null;
  const regions = REGIONS.filter((r) => PROVIDER_RETAILERS[provider].some((x) => sellsIn(x, r)));
  if (regions.length >= REGIONS.length - 2) return `${PROVIDER_LABEL[provider]} sign-in isn't available in ${REGION_LABEL[region]} yet.`;
  return `${PROVIDER_LABEL[provider]} only sells in ${joinAnd(regions.map(regionShort))}.`;
}

/** "Audible and Kindle" */
export function retailerList(retailers: readonly RetailerCode[]): string {
  return joinAnd(retailers.map((r) => RETAILER_LABEL[r]));
}

/** Membership questions that must be answered before Save: one per membership whose store is tracked. */
export function missingMemberships(tracked: readonly RetailerCode[], memberships: Memberships): MembershipKey[] {
  const keys = new Set<MembershipKey>();
  for (const r of tracked) {
    const k = RETAILER_MEMBERSHIP[r];
    if (k && memberships[k] === null) keys.add(k);
  }
  return [...keys];
}
