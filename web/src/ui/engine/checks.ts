/**
 * Checks for deals, as every screen talks about them: the countdown to the next one, progress through the stores, why
 * one can't start (as a toast), starting one, and the warning after one that left stores out. Deals (its banner and
 * Check for deals button), the run panel and the header pill all use these, so they always say the same thing.
 */
import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import type { JobSnapshot, RetailerCode, RunGate } from "../../engine/api";
import { listJoin, storeName, useToast, type ToastOptions } from "../components";
import { isJobActive } from "./events";
import { useEngine } from "./provider";

const MINUTE = 60_000;

/** Time left until `until`: "3h 12m", "3h", "42m", "1m". Rounded up, so it never says "0m". */
export function countdown(until: number, now: number): string {
  const mins = Math.max(1, Math.ceil((until - now) / MINUTE));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/**
 * Progress for the pill, the panel and the Check for deals button: stores that have finished (done or failed) out of
 * the stores this check works on. A store skipped before the check started isn't work for it, so it is counted apart.
 */
export function retailersDone(job: JobSnapshot): { done: number; total: number; skipped: number } {
  const skipped = job.retailers.filter((r) => r.phase === "skipped").length;
  const done = job.retailers.filter((r) => r.phase === "done" || r.phase === "failed").length;
  return { done, total: job.retailers.length - skipped, skipped };
}

/** Why a check can't start right now, as a toast; null when it can. `addBooks` is the nothing-to-check action. */
export function gateMessage(gate: RunGate, now: number, addBooks: () => void): ToastOptions | null {
  switch (gate.state) {
    case "ready":
      return null;
    case "cooldown":
      return {
        message: gate.nextCheckAt ? `Next check available in ${countdown(gate.nextCheckAt, now)}.` : "Next check available soon.",
        tone: "warn",
      };
    case "paused":
      return { message: "Checks are paused for now. Your list is saved.", tone: "warn" };
    case "busy":
      return { message: "A check is already running.", tone: "warn" };
    case "nothing_to_check":
      return {
        message: "Nothing to check yet. Add your list or a store to start.",
        tone: "warn",
        action: { label: "Add books", onAction: addBooks },
      };
  }
}

/** Said when the engine couldn't be asked to start a check at all. */
export const START_FAILED = "We couldn’t start a check. Try again in a moment.";

/**
 * Starts a check, or explains (as a toast) why it can't start. Resolves when the engine has answered. `skip` leaves
 * stores out this time (Retry Kobo skips every other store).
 */
export function useStartCheck(): (skip?: RetailerCode[]) => Promise<void> {
  const engine = useEngine();
  const toast = useToast();
  const navigate = useNavigate();
  return useCallback(
    async (skip: RetailerCode[] = []) => {
      const addBooks = () => navigate("/settings/lists");
      try {
        const gate = await engine.getRunGate();
        const why = gateMessage(gate, Date.now(), addBooks);
        if (why) {
          toast.show(why);
          return;
        }
        const res = await engine.startCheck({ skip });
        if (!res.ok) {
          const msg = gateMessage({ ...gate, state: res.reason }, Date.now(), addBooks);
          if (msg) toast.show(msg);
        }
      } catch {
        toast.show({ message: START_FAILED, tone: "warn" });
      }
    },
    [engine, toast, navigate],
  );
}

export interface RunWarning {
  title: string;
  body: string;
  /** Stores to skip for a retry of the ones that didn't answer, or null when there is nothing to retry. */
  retry: RetailerCode[] | null;
  retryLabel: string;
}

/** The warning for a finished check that left stores out ("Kobo didn’t answer this time."), or null. */
export function runWarning(job: JobSnapshot): RunWarning | null {
  if (job.kind !== "check" || isJobActive(job) || job.status === "cancelled") return null;
  if (job.status === "failed") {
    return { title: "This check didn’t finish.", body: "Deals below are from your last complete check.", retry: null, retryLabel: "" };
  }
  const failed = job.retailers.filter((r) => r.phase === "failed");
  if (!failed.length) return null;
  const names = listJoin([...new Set(failed.map((r) => storeName(r.retailer)))]);
  const counted = job.retailers.filter((r) => r.phase !== "skipped");
  const checked = counted.filter((r) => r.phase === "done").length;
  return {
    title: `${names} didn’t answer this time.`,
    body: `${checked} of ${counted.length} retailers checked — deals below are still current. We’ll retry ${names} on the next run.`,
    // Retry only the stores that didn't answer: every other store in this check is skipped.
    retry: job.retailers.filter((r) => r.phase !== "failed").map((r) => r.retailer),
    retryLabel: `Retry ${names}`,
  };
}
