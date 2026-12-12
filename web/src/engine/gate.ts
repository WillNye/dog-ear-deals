import { RUN_COOLDOWN_MS } from "../core";
import type { RetailerCode, Run } from "../core";
import type { Database } from "../db";
import type { RunGate } from "./api";
import { pricingRetailers } from "./pipeline/preflight";

const PAGE = 100;

/** What the gate reads: `runs` (those that checked books: checkedBooks) oldest first, and the id of the run made last
 *  of every run read. */
export interface RecentRuns {
  runs: Run[];
  /** The highest id read, the cut run included: the run created last, whatever start time it recorded. */
  latestId: number | null;
}

/**
 * Whether a run counts for the cooldown: a run whose summary says it checked no books (`tbrCount` 0) never anchors the
 * cooldown and is left out of the anchor read-back, whatever status it recorded (ruling, e2e smoke: a check over an
 * empty TBR must not lock out the list imported next). A run with no summary yet counts as before. Every run read still
 * counts for `latestId`, so the once-per-run retry is used up as before.
 */
export function checkedBooks(r: Run): boolean {
  return r.summary === null || r.summary.tbrCount > 0;
}

/** The order runs are read and walked in: start time, then id (the database's own `runs.list` order, reversed). */
const byStart = (a: Run, b: Run) => a.startedAt - b.startedAt || a.id - b.id;

/**
 * The runs the gate reads, oldest first by start time then id (one key for the read-back and the walk, so they agree
 * even after the device clock jumped back): the latest run and every run back to the first one that can't be a
 * retry. A run that started at least one cooldown after the run before it can't be a retry (any anchor before it is no
 * later than that previous run, so its cooldown had ended), so cooldownAnchor can start its walk there with no anchor
 * and classify every later run exactly. It reads back further only while runs keep starting less than a cooldown apart.
 */
export function recentRuns(db: Database): RecentRuns {
  const out: Run[] = [];
  let latestId: number | null = null;
  for (let offset = 0; ; offset += PAGE) {
    const page = db.runs.list({ offset, limit: PAGE });
    for (const r of page.items) {
      latestId = Math.max(latestId ?? r.id, r.id);
      // Leaving a zero-book run out keeps the cut sound: it can never be an anchor, so the run before a cooldown-wide
      // gap is still the latest possible anchor.
      if (!checkedBooks(r)) continue;
      const newer = out.at(-1);
      if (newer && newer.startedAt - r.startedAt >= RUN_COOLDOWN_MS) return { runs: out.sort(byStart), latestId };
      out.push(r);
    }
    if (page.items.length < PAGE || offset + PAGE >= page.total) break;
  }
  return { runs: out.sort(byStart), latestId };
}

/**
 * The run the cooldown counts from: the latest succeeded check that wasn't a retry. A run that started inside an
 * earlier anchor's cooldown can only be a retry of its failed stores (nothing else may start then), so it never
 * starts a cooldown of its own: a retry doesn't push the next full check back. `runs` in recentRuns' order, starting
 * at a run that can't be a retry.
 */
export function cooldownAnchor(runs: readonly Run[]): Run | null {
  let anchor: Run | null = null;
  for (const r of runs) {
    if (anchor && r.startedAt < anchor.startedAt + RUN_COOLDOWN_MS) continue;
    if (r.status === "succeeded") anchor = r;
  }
  return anchor;
}

/**
 * During the cooldown, one check of only the stores that failed in the anchor run may start (UI Lane 6 ruling): no run
 * has been made since the anchor (a retry, whatever its outcome, uses it up), and every store `skip` leaves to price
 * failed in it. "Since" is by creation (id), so a retry whose clock read earlier than the anchor's still counts.
 */
export function retryAllowed(gate: RunGate, skip: readonly RetailerCode[], recent: RecentRuns): boolean {
  if (gate.state !== "cooldown") return false;
  const anchor = cooldownAnchor(recent.runs);
  if (!anchor || (recent.latestId ?? anchor.id) > anchor.id) return false;
  const priced = pricingRetailers(gate.retailers, skip);
  return priced.length > 0 && priced.every((r) => anchor.summary?.retailers[r]?.status === "failed");
}
