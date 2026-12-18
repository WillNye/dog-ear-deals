import { useCallback, useState } from "react";
import type { JobSnapshot, RetailerCode, RetailerProgress, StartResult } from "../../../engine/api";
import { useToast } from "../../components";
import { useEngine } from "../../engine/provider";
import { ask } from "../../engine/events";

const REFUSED: Record<Exclude<StartResult, { ok: true }>["reason"], string> = {
  busy: "A check is already running. Your lists refresh when it's done.",
  paused: "Checks are paused for now. Your list is saved.",
  nothing_to_check: "Connect a store first, then sync.",
  cooldown: "Syncing isn't available right now. Try again in a moment.",
  // Only a check refuses over a store that needs a sign-in; Sync now syncs the connected ones.
  needs_connection: "Connect a store first, then sync.",
};

/**
 * Sync now: refreshes wishlists and libraries (no price check; the check cooldown doesn't apply). One network job at
 * a time, so every source's button starts the same sync.
 */
export function useSync(job: JobSnapshot | null) {
  const engine = useEngine();
  const toast = useToast();
  const [starting, setStarting] = useState(false);

  const start = useCallback(() => {
    setStarting(true);
    ask(() => engine.syncNow()).then(
      (r) => {
        setStarting(false);
        if (!r.ok) toast.show({ message: REFUSED[r.reason], tone: "warn" });
      },
      () => {
        setStarting(false);
        toast.show({ message: "We couldn't start a sync. Try again in a moment.", tone: "warn" });
      },
    );
  }, [engine, toast]);

  const cancel = useCallback(() => {
    void ask(() => engine.cancelJob()).catch(() => {});
  }, [engine]);

  let reason: string | null = null;
  if (job?.kind === "check") reason = "A price check is running. You can sync when it ends.";
  else if (job) reason = "A sync is running now.";
  else if (starting) reason = "Starting a sync…";

  return {
    start,
    cancel,
    /** A job is running (or about to): Sync now is unavailable. */
    busy: starting || job !== null,
    /** Why Sync now is disabled, for its description; null while it can run. */
    reason,
    /** Only a sync can be cancelled from here; a check is cancelled from the run panel. */
    canCancel: job?.kind === "sync" && job.status !== "cancelling",
  };
}

/** This retailer's line in the running job, if it is still working on it. */
export function laneOf(job: JobSnapshot | null, retailer: RetailerCode): RetailerProgress | null {
  const lane = job?.retailers.find((r) => r.retailer === retailer);
  if (!lane || lane.phase === "done" || lane.phase === "skipped" || lane.phase === "failed") return null;
  return lane;
}
