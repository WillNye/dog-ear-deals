import { createContext, useContext } from "react";
import type { JobSnapshot } from "../../engine/api";
import type { RunStatus } from "../components/RunPill/runStatus";

export interface RunStatusValue {
  status: RunStatus;
  /** Opens the run panel. When absent the header pill is not clickable. */
  openPanel?: () => void;
  /** No pill at all: the engine couldn't start (open in another tab, a database that won't open), so there is no run
   *  state to show, and "Ready to check" would be untrue. */
  hidden?: boolean;
}

/** Static default until the engine has started (screens/runs exports the provider the shell mounts). */
export const DEFAULT_RUN_STATUS: RunStatusValue = { status: { kind: "ready" } };

export const RunStatusContext = createContext<RunStatusValue>(DEFAULT_RUN_STATUS);

export function useRunStatus(): RunStatusValue {
  return useContext(RunStatusContext);
}

/**
 * The running job, or the last one this session (the same one the pill and the run panel show). A separate context
 * because it changes with every snapshot during a check: read it only in small components.
 */
export const RunJobContext = createContext<JobSnapshot | null>(null);

export function useRunJob(): JobSnapshot | null {
  return useContext(RunJobContext);
}
