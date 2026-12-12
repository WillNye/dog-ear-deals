import type { ReactNode } from "react";
import { DEFAULT_RUN_STATUS, RunStatusContext } from "../../shell/RunStatusContext";
import { StubScreen } from "../StubScreen";

/** Mounted at /runs. Lane 6 replaces this stub. */
export function RunsScreen() {
  return <StubScreen title="Runs" />;
}

/**
 * Wraps the whole app shell. Lane 6 makes it feed RunStatusContext from the engine (and can mount the run panel
 * sheet here, with openPanel). The stub provides the static default.
 */
export function RunStatusProvider({ children }: { children: ReactNode }) {
  return <RunStatusContext.Provider value={DEFAULT_RUN_STATUS}>{children}</RunStatusContext.Provider>;
}
