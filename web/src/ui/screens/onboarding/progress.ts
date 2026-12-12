/** Folding per-retailer job progress and run summaries into per-store rows (Kobo's two retailers are one store). */
import type { DealCard, JobSnapshot, RetailerProgress, RetailerRunSummary, RunSummary, RunWarning, SkipReason } from "../../../engine/api";
import { STORE_LABEL, STORE_ORDER, storeOf, type StoreId } from "./flow";

export type Phase = RetailerProgress["phase"];
const ORDER: Record<Phase, number> = { waiting: 0, library: 1, wishlist: 2, match: 3, prices: 3, done: 4, skipped: 4, failed: 4 };

export interface StoreProgress {
  store: StoreId;
  label: string;
  phase: Phase;
  done: number;
  total: number | null;
  deals: number;
  note: string | null;
}

/** One row per store, in the usual store order. */
export function storeProgress(job: JobSnapshot): StoreProgress[] {
  const by = new Map<StoreId, RetailerProgress[]>();
  for (const r of job.retailers) {
    const s = storeOf(r.retailer);
    by.set(s, [...(by.get(s) ?? []), r]);
  }
  return STORE_ORDER.filter((s) => by.has(s)).map((store) => {
    const rs = by.get(store)!;
    let phase: Phase;
    if (rs.some((r) => r.phase === "failed")) phase = "failed";
    else if (rs.every((r) => r.phase === "skipped")) phase = "skipped";
    else {
      const live = rs.filter((r) => r.phase !== "skipped");
      phase = live.reduce((a, r) => (ORDER[r.phase] < ORDER[a] ? r.phase : a), live[0].phase);
    }
    const totals = rs.map((r) => r.total);
    return {
      store,
      label: STORE_LABEL[store],
      phase,
      done: rs.reduce((n, r) => n + r.done, 0),
      total: totals.every((t) => t === null) ? null : totals.reduce<number>((n, t) => n + (t ?? 0), 0),
      deals: rs.reduce((n, r) => n + r.deals, 0),
      note: rs.find((r) => r.note)?.note ?? null,
    };
  });
}

export const PHASE_LABEL: Record<Phase, string> = {
  waiting: "Waiting",
  library: "Library",
  wishlist: "Wishlist",
  match: "Matching",
  prices: "Prices",
  done: "Done",
  skipped: "Skipped",
  failed: "Didn’t answer",
};

/** The three bar segments of a store row: Library, Wishlist, Prices. */
export type Segment = { state: "done" | "active" | "todo" | "skipped"; fill?: number };
/**
 * Whether Chirp was checked without a sign-in, so its library step shows hatched: the engine warns
 * `chirp_anonymous` (no sign-in) or `chirp_signin_expired` (the sign-in lapsed). A signed-in Chirp whose library
 * didn't load (`ownership_unknown`) has a sign-in, so it isn't drawn as one without.
 */
export function chirpWithoutSignIn(warnings: readonly RunWarning[]): boolean {
  return warnings.some((w) => w.retailer === "chirp" && (w.code === "chirp_anonymous" || w.code === "chirp_signin_expired"));
}

export function segments(p: StoreProgress, libraryHatched: boolean): Segment[] {
  const at = ORDER[p.phase];
  const finished = p.phase === "done";
  const seg = (i: number): Segment => {
    if (p.phase === "skipped" || (i === 0 && libraryHatched)) return { state: "skipped" };
    if (finished || at > i + 1) return { state: "done" };
    if (at === i + 1) {
      if (i === 2 && p.total) return { state: "active", fill: Math.min(1, p.done / p.total) };
      return { state: "active" };
    }
    return { state: "todo" };
  };
  return [seg(0), seg(1), seg(2)];
}

// ---- endings -------------------------------------------------------------------------------------------------------
export interface StoreResult {
  store: StoreId;
  label: string;
  status: RetailerRunSummary["status"];
  skipReason: SkipReason | null;
  deals: number;
  notChecked: number;
  error: string | null;
}

export function storeResults(summary: RunSummary): StoreResult[] {
  const by = new Map<StoreId, RetailerRunSummary[]>();
  for (const [code, r] of Object.entries(summary.retailers)) {
    if (!r) continue;
    const s = storeOf(code as keyof RunSummary["retailers"]);
    by.set(s, [...(by.get(s) ?? []), r]);
  }
  return STORE_ORDER.filter((s) => by.has(s)).map((store) => {
    const rs = by.get(store)!;
    const status: RetailerRunSummary["status"] = rs.some((r) => r.status === "failed")
      ? "failed"
      : rs.some((r) => r.status === "partial")
        ? "partial"
        : rs.every((r) => r.status === "skipped")
          ? "skipped"
          : "ok";
    return {
      store,
      label: STORE_LABEL[store],
      status,
      skipReason: rs.find((r) => r.skipReason)?.skipReason ?? null,
      deals: rs.reduce((n, r) => n + r.deals, 0),
      notChecked: rs.reduce((n, r) => n + (r.status === "partial" ? r.skipped : 0), 0),
      error: rs.find((r) => r.error)?.error?.message ?? null,
    };
  });
}

export const SKIP_LABEL: Record<SkipReason, string> = {
  user_skipped: "Skipped this time",
  not_connected: "Not connected",
  expired: "Sign-in expired",
  unavailable_in_region: "Not in your region",
  throttled: "Busy",
  disabled: "Paused",
};

/** A stable key for a deal card (title + authors + format). */
export function dealKey(d: Pick<DealCard, "title" | "authors" | "format">): string {
  return `${d.title}\u0000${d.authors}\u0000${d.format}`;
}
