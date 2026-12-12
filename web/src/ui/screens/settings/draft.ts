import { useSyncExternalStore } from "react";
import { RETAILERS, RETAILER_LABEL, REGION_LABEL } from "../../../core";
import type { Memberships, RegionCode, RetailerCode, Settings } from "../../../engine/api";
import { MEMBERSHIP_LABEL, missingMemberships, sellsIn, type MembershipKey } from "./storeInfo";

/**
 * Unsaved Stores and Region changes. Stores (tracking, memberships) and region wait for an explicit Save behind the
 * unsaved-changes bar (spec §8.7: they trigger housekeeping). The draft lives at module level, so it survives moving
 * between Settings pages; leaving Settings by a link asks first, and a reload or closing the tab warns.
 */
export interface Draft {
  region?: RegionCode;
  tracked?: RetailerCode[];
  memberships?: Partial<Memberships>;
}

let draft: Draft = {};
const listeners = new Set<() => void>();
/** Set by the save flow: the draft differs from what's saved (a draft can also match the saved values). */
let unsaved = false;

export function markUnsaved(value: boolean): void {
  unsaved = value;
}

// A reload or closing the tab asks first while changes are unsaved, wherever the reader is in the app (the draft
// outlives the Settings pages).
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (e) => {
    if (!unsaved || Object.keys(draft).length === 0) return;
    e.preventDefault();
    e.returnValue = "";
  });
}

function emit() {
  for (const l of listeners) l();
}

export function getDraft(): Draft {
  return draft;
}

export function updateDraft(fn: (d: Draft) => Draft): void {
  draft = fn(draft);
  emit();
}

export function clearDraft(): void {
  unsaved = false;
  if (Object.keys(draft).length === 0) return;
  draft = {};
  emit();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useDraft(): Draft {
  return useSyncExternalStore(subscribe, getDraft, getDraft);
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** What the settings would be after Save: saved values with the draft on top, in display order. */
export interface Effective {
  region: RegionCode;
  tracked: RetailerCode[];
  memberships: Memberships;
}

export function effective(saved: Settings, d: Draft): Effective {
  return {
    region: d.region ?? saved.region,
    tracked: d.tracked ? RETAILERS.filter((r) => d.tracked!.includes(r)) : RETAILERS.filter((r) => saved.trackedRetailers.includes(r)),
    memberships: { ...saved.memberships, ...d.memberships },
  };
}

/** The draft minus anything that already matches the saved settings. */
export function normalize(saved: Settings, d: Draft): Draft {
  const out: Draft = {};
  if (d.region && d.region !== saved.region) out.region = d.region;
  if (d.tracked && !sameSet(d.tracked, saved.trackedRetailers)) out.tracked = d.tracked;
  if (d.memberships) {
    const m: Partial<Memberships> = {};
    for (const [k, v] of Object.entries(d.memberships) as [MembershipKey, boolean | null][]) {
      if (v !== saved.memberships[k]) m[k] = v;
    }
    if (Object.keys(m).length) out.memberships = m;
  }
  return out;
}

export function isDirty(saved: Settings, d: Draft): boolean {
  return Object.keys(normalize(saved, d)).length > 0;
}

/** Plain lines for the unsaved-changes list: "Kobo audiobooks turned off", "Region: Canada", "Kindle Unlimited: Yes". */
export function describeChanges(saved: Settings, d: Draft): string[] {
  const n = normalize(saved, d);
  const lines: string[] = [];
  if (n.region) lines.push(`Region changed to ${REGION_LABEL[n.region]}`);
  if (n.tracked) {
    for (const r of RETAILERS) {
      const was = saved.trackedRetailers.includes(r);
      const now = n.tracked.includes(r);
      if (was !== now) lines.push(`${RETAILER_LABEL[r]} turned ${now ? "on" : "off"}`);
    }
  }
  if (n.memberships) {
    for (const [k, v] of Object.entries(n.memberships) as [MembershipKey, boolean | null][]) {
      lines.push(`${MEMBERSHIP_LABEL[k].replace(/ member\?$|\?$/, "")}: ${v ? "Yes" : "No"}`);
    }
  }
  return lines;
}

/** Stores the draft turns off: Save deletes their price history (spec §6.6), so the reader is told first. */
export function turnedOff(saved: Settings, d: Draft): RetailerCode[] {
  const n = normalize(saved, d);
  if (!n.tracked) return [];
  return RETAILERS.filter((r) => saved.trackedRetailers.includes(r) && !n.tracked!.includes(r));
}

/** Membership questions still open for the stores that would be tracked (only those sold in the region count). */
export function openQuestions(saved: Settings, d: Draft): MembershipKey[] {
  const e = effective(saved, d);
  return missingMemberships(e.tracked.filter((r) => sellsIn(r, e.region)), e.memberships);
}
