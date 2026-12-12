import { RETAILER_LABEL, RETAILER_PROVIDER } from "../../../core";
import type { RetailerCode, RetailerProgress, RetailerReadiness, SyncStatus } from "../../../engine/api";
import { WISHLIST_OP } from "../../../engine/ops/catalog";
import { ago, formatCount } from "../../components";
import type { SourceStatus } from "./SourceCard";

export type SourceKind = "wishlist" | "library";

/** "Audible wishlist", "Kobo wishlist" (one wishlist covers both Kobo stores), "Kindle library". */
export function sourceLabel(retailer: RetailerCode, kind: SourceKind): string {
  const name = RETAILER_PROVIDER[retailer] === "kobo" && kind === "wishlist" ? "Kobo" : RETAILER_LABEL[retailer];
  return `${name} ${kind}`;
}

/**
 * The wishlist sources to show, from the engine's sync status (one entry per retailer): stores that have a wishlist
 * (Kindle has none), tracked or synced before (an untracked store's stored copy stays until it is cleared), and Kobo
 * once, since one wishlist covers both Kobo stores (its tracked entry, when there is one).
 */
export function wishlistSources(statuses: readonly SyncStatus[], readiness: ReadonlyMap<RetailerCode, RetailerReadiness>): SyncStatus[] {
  const shown = statuses.filter((s) => WISHLIST_OP[s.retailer] && (readiness.get(s.retailer)?.tracked || s.lastAttemptAt !== null));
  const kept = new Map<string, SyncStatus>();
  for (const s of shown) {
    const key = RETAILER_PROVIDER[s.retailer] === "kobo" ? "kobo" : s.retailer;
    const prev = kept.get(key);
    if (!prev || (!readiness.get(prev.retailer)?.tracked && readiness.get(s.retailer)?.tracked)) kept.set(key, s);
  }
  return [...kept.values()]; // a Map keeps each key where it was first set
}

/** What needs the user before this source can sync (shown instead of Sync now). */
export type Blocker = "untracked" | "expired" | "not_connected" | "anonymous" | "region" | null;

/**
 * Why Sync now can't help this source. An untracked store (a stored copy left from when it was tracked) is never
 * synced, whatever its sign-in state. `tracked` overrides the readiness' own flag when the caller knows better
 * (the library summary).
 */
export function blockerOf(readiness: RetailerReadiness | undefined, tracked?: boolean): Blocker {
  if ((tracked ?? readiness?.tracked) === false) return "untracked";
  switch (readiness?.status) {
    case "expired":
      return "expired";
    case "not_connected":
      return "not_connected";
    case "anonymous":
      return "anonymous";
    case "unavailable_in_region":
      return "region";
    default:
      return null;
  }
}

/**
 * One line of sync state for a wishlist or library: live progress while the running job works on this retailer,
 * else what blocks it, else when it last synced.
 */
export function sourceStatus(
  kind: SourceKind,
  sync: SyncStatus | undefined,
  readiness: RetailerReadiness | undefined,
  lane: RetailerProgress | null,
  now: number,
  tracked?: boolean,
): SourceStatus {
  if (lane) {
    if (lane.phase === "waiting") return { tone: "busy", text: "Waiting to sync…" };
    if (kind === "library" && lane.phase === "library") {
      const p = lane.total ? Math.min(1, lane.done / lane.total) : null;
      return { tone: "busy", text: `${formatCount(lane.done)} books so far…`, progress: p };
    }
    if (kind === "wishlist" && lane.phase === "library") return { tone: "busy", text: "Syncing…" };
    if (kind === "wishlist" && lane.phase === "wishlist") {
      return { tone: "busy", text: lane.done > 0 ? `Syncing… ${formatCount(lane.done)} so far` : "Syncing…" };
    }
    // A check, past this store's sync: its prices are being read.
    if (lane.phase === "match" || lane.phase === "prices") return { tone: "busy", text: "Checking prices…" };
  }
  switch (blockerOf(readiness, tracked)) {
    case "untracked":
      return { tone: "idle", text: "Not tracked" };
    case "expired":
      return { tone: "error", text: "Sign-in expired" };
    case "not_connected":
      return { tone: "warn", text: "Not connected" };
    case "anonymous":
      return { tone: "warn", text: kind === "library" ? "Ownership unknown" : "Sign in to sync" };
    case "region":
      return { tone: "idle", text: "Not available in your region" };
    default:
      break;
  }
  if (!sync || sync.lastOkAt === null) {
    return sync?.lastAttemptOk === false ? { tone: "warn", text: "Last sync failed" } : { tone: "idle", text: "Never synced" };
  }
  if (sync.lastAttemptOk === false && sync.lastAttemptAt !== null && sync.lastAttemptAt > sync.lastOkAt) {
    return { tone: "warn", text: `Sync failed ${ago(sync.lastAttemptAt, now)}` };
  }
  return { tone: "ok", text: `Last synced ${ago(sync.lastOkAt, now)}` };
}
