import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import type { JobSnapshot, RetailerCode, RunGate } from "../../../engine/api";
import { Button, cx, useToast, type ToastOptions } from "../../components";
import { useEngine } from "../../engine/provider";
import { useRunStatus } from "../../shell/RunStatusContext";
import styles from "./DealsScreen.module.css";
import { countdown } from "./format";
import { isJobActive } from "../../engine/events";
import { useLiveJob } from "./liveDeals";

const FINISHED: JobSnapshot["retailers"][number]["phase"][] = ["done", "skipped", "failed"];

export function checkProgress(job: JobSnapshot): { done: number; total: number } {
  return { done: job.retailers.filter((r) => FINISHED.includes(r.phase)).length, total: job.retailers.length };
}

/** Why a check can't start right now, as a toast. */
export function gateMessage(gate: RunGate, now: number, addBooks: () => void): ToastOptions | null {
  switch (gate.state) {
    case "ready":
      return null;
    case "cooldown":
      return {
        message: gate.nextCheckAt ? `Next check available in ${countdown(gate.nextCheckAt - now)}.` : "Next check available soon.",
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

/**
 * Starts a check, or explains (as a toast) why it can't start. Resolves when the engine has answered. `skip` leaves
 * stores out this time (Retry Kobo skips every other store).
 */
export function useStartCheck(): (skip?: RetailerCode[]) => Promise<void> {
  const engine = useEngine();
  const toast = useToast();
  const navigate = useNavigate();
  return async (skip: RetailerCode[] = []) => {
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
      toast.show({ message: "We couldn’t start a check. Try again in a moment.", tone: "warn" });
    }
  };
}

/**
 * "Check for deals": the desktop header button or the phone's floating button. While a check runs it shows the
 * progress and opens the run panel (when the shell provides one).
 */
export function CheckForDeals({ variant }: { variant: "button" | "fab" }) {
  const engine = useEngine();
  const job = useLiveJob(engine);
  const startCheck = useStartCheck();
  const { openPanel } = useRunStatus();
  const [starting, setStarting] = useState(false);
  const checkJob = job && job.kind === "check" && isJobActive(job) ? job : null;
  const checking = checkJob !== null;
  const progress = checkJob ? checkProgress(checkJob) : null;

  const onClick = () => {
    if (starting) return;
    if (checking) {
      openPanel?.();
      return;
    }
    setStarting(true);
    void startCheck([]).finally(() => setStarting(false));
  };

  const label = progress ? `Checking… ${progress.done} of ${progress.total}` : "Check for deals";
  const button = (
    <Button
      variant="primary"
      size="lg"
      className={cx(variant === "fab" ? styles.fab : styles.checkBtn, checking && styles.checking)}
      icon={<RefreshCw aria-hidden="true" className={cx(checking && styles.spin)} />}
      onClick={onClick}
      // Not `disabled`: a faded floating button would let the cards show through it. It just does nothing.
      aria-disabled={starting || (checking && !openPanel) || undefined}
      aria-label={progress ? `Checking for deals, ${progress.done} of ${progress.total} stores done` : undefined}
    >
      <span className="tnum">{label}</span>
    </Button>
  );
  return variant === "fab" ? <div className={styles.fabWrap}>{button}</div> : button;
}
