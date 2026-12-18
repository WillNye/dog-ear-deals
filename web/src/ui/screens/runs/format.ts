// Run durations, for Runs and the run panel. Dates and times are the shared ones (ui/components/time.ts).
import type { RunSummary } from "../../../core";

/** Run duration: "4m 12s", "0m 09s", "1h 02m". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${m}m ${String(sec).padStart(2, "0")}s`;
}

/** What a check over no books says, on Runs and in the run panel. */
export const NO_BOOKS_TO_CHECK = "No books to check yet";

/**
 * A check that had no books to check: it finished as succeeded over an empty TBR (`tbrCount` 0), and no wishlist brought
 * books in. Such a run never starts the cooldown (engine/gate.ts checkedBooks). A run that failed or was cancelled with
 * `tbrCount` 0 stopped before its books were counted, so it says what went wrong instead.
 */
export function checkedNoBooks(run: { status: string; summary: RunSummary | null }): boolean {
  const s = run.summary;
  if (run.status !== "succeeded" || !s || s.tbrCount !== 0) return false;
  return Object.values(s.retailers).every((r) => (r?.wishlist?.count ?? 0) === 0);
}
