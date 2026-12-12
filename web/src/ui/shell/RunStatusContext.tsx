import { createContext, useContext } from "react";
import type { RunStatus } from "../components/RunPill/runStatus";

export interface RunStatusValue {
  status: RunStatus;
  /** Opens the run panel. When absent the header pill is not clickable. */
  openPanel?: () => void;
}

/** Static default until Lane 6 wires the engine's run state (screens/runs exports the provider the shell mounts). */
export const DEFAULT_RUN_STATUS: RunStatusValue = { status: { kind: "ready" } };

export const RunStatusContext = createContext<RunStatusValue>(DEFAULT_RUN_STATUS);

export function useRunStatus(): RunStatusValue {
  return useContext(RunStatusContext);
}
