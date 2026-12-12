/**
 * Checks for deals, as every screen talks about them: the countdown to the next one, progress through the stores, why
 * one can't start (as a toast), starting one, and the warning after one that left stores out. Deals (its banner and
 * Check for deals button), the run panel and the header pill all use these, so they always say the same thing.
 */
import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { PROVIDER_LABEL } from "../../core";
import type { JobSnapshot, ProviderCode, RetailerCode, RetailerReadiness, RunGate, StartResult } from "../../engine/api";
import { listJoin, storeName, useToast, type ToastOptions } from "../components";
import { ask, isJobActive } from "./events";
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

/**
 * Why a check can't start right now, as a toast; null when it can. `go` follows the nothing-to-check action: no store
 * (the gate's `nothingToCheck`, the default) → choose stores; an empty TBR no wishlist could fill → add a list.
 */
export function gateMessage(gate: RunGate, now: number, go: (to: string) => void): ToastOptions | null {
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
      return gate.nothingToCheck === "no_books"
        ? { message: "Nothing to check yet. Add your list first.", tone: "warn", action: { label: "Add a list", onAction: () => go(ADD_LIST_PATH) } }
        : { message: "Nothing to check yet. Pick a store to check first.", tone: "warn", action: { label: "Choose stores", onAction: () => go("/settings/stores") } };
  }
}

/** Your lists, with the Add a list sheet open. */
export const ADD_LIST_PATH = "/settings/lists?add=1";

/** Said when the engine couldn't be asked to start a check at all. */
export const START_FAILED = "We couldn’t start a check. Try again in a moment.";

/**
 * Whether to offer Retry for stores that didn't answer. The engine has the last word (a retry of only the failed
 * stores is allowed during the cooldown), so Retry shows whenever the gate could take it, and the answer is shown.
 */
export function canRetry(gate: RunGate | null): boolean {
  return gate?.state === "ready" || gate?.state === "cooldown";
}

/** Tracked stores the engine can't price until they're connected (never connected, or the sign-in expired). */
export function needsConnection(gate: RunGate | null): RetailerReadiness[] {
  return (gate?.retailers ?? []).filter((r) => r.tracked && (r.status === "not_connected" || r.status === "expired"));
}

/** `skip` plus every store that needs a connection: a check skips those this time (it never untracks them). */
export function withUnconnected(skip: readonly RetailerCode[], gate: RunGate | null): RetailerCode[] {
  return [...new Set([...skip, ...needsConnection(gate).map((r) => r.retailer)])];
}

/** Where connecting `providers` starts: the store's own sign-in sheet when there is one, else the stores page. */
export function connectPath(providers: readonly ProviderCode[]): string {
  return providers.length === 1 ? `/settings/stores?connect=${providers[0]}` : "/settings/stores";
}

/**
 * Which stores a check left out because they need a connection, in words: "Kobo isn’t connected, so we skipped it."
 * With `nothingLeft`, nothing else could be checked: "…so there’s nothing to check yet."
 */
export function skippedForConnection(needs: readonly RetailerReadiness[], nothingLeft = false): { message: string; action: string; providers: ProviderCode[] } | null {
  const providers = [...new Set(needs.map((r) => r.provider))];
  if (!providers.length) return null;
  const expired = needs.every((r) => r.status === "expired");
  const end = nothingLeft ? "there’s nothing to check yet." : providers.length === 1 ? "we skipped it." : "we skipped them.";
  const names = listJoin(providers.map((p) => PROVIDER_LABEL[p]));
  let message: string;
  if (providers.length === 1) message = expired ? `${names}’s sign-in expired, so ${end}` : `${names} isn’t connected, so ${end}`;
  else message = expired ? `The sign-ins for ${names} expired, so ${end}` : `${names} aren’t connected, so ${end}`;
  return { message, action: expired ? "Reconnect" : "Connect", providers };
}

/**
 * Why the engine refused to start a check, as a toast. The refusal's reason is the engine's answer; the gate only
 * adds the details (when the cooldown ends). Never null: an answer the UI has no words for gets START_FAILED.
 */
export function refusalMessage(
  res: Extract<StartResult, { ok: false }>,
  gate: RunGate | null,
  now: number,
  go: (to: string) => void,
): ToastOptions {
  const reason = res.reason as string;
  const base: RunGate = gate ?? { state: "ready", nextCheckAt: null, lastSucceededAt: null, retailers: [] };
  // An empty TBR leads with Add your list: connecting a store can't help unless its wishlist could add books, and the
  // engine already said none can (no_books). The connection message is for no_store, or no reason given.
  const noBooks = "nothingToCheck" in res && res.nothingToCheck === "no_books";
  if ((reason === "nothing_to_check" && !noBooks) || reason === "needs_connection") {
    const said = skippedForConnection(needsConnection(gate), true);
    if (said) return { message: said.message, tone: "warn", action: { label: said.action, onAction: () => go(connectPath(said.providers)) } };
  }
  if (reason === "cooldown" || reason === "paused" || reason === "busy" || reason === "nothing_to_check") {
    const why = "nothingToCheck" in res ? { nothingToCheck: res.nothingToCheck } : {};
    const msg = gateMessage({ ...base, state: reason, ...why }, now, go);
    if (msg) return msg;
  }
  return { message: START_FAILED, tone: "warn" };
}

/**
 * Starts a check, or shows (as a toast) the engine's answer when it won't start. It never blocks on the gate first:
 * the engine decides. Stores that need a connection are skipped this time, and the toast says which. `skip` leaves
 * more stores out (Retry Kobo skips every other store). Resolves when the engine has answered.
 */
export function useStartCheck(): (skip?: RetailerCode[]) => Promise<void> {
  const engine = useEngine();
  const toast = useToast();
  const navigate = useNavigate();
  return useCallback(
    async (skip: RetailerCode[] = []) => {
      // The gate only says who needs a connection; if it can't be read, the engine still gets asked.
      const gate = await ask(() => engine.getRunGate()).catch(() => null);
      try {
        const res = await ask(() => engine.startCheck({ skip: withUnconnected(skip, gate) }));
        if (!res.ok) {
          toast.show(refusalMessage(res, gate, Date.now(), (to) => navigate(to)));
          return;
        }
        const said = skippedForConnection(needsConnection(gate).filter((r) => !skip.includes(r.retailer)));
        if (said) toast.show({ message: said.message, tone: "warn", action: { label: said.action, onAction: () => navigate(connectPath(said.providers)) } });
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
