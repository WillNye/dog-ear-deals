import { RunPill } from "../components/RunPill/RunPill";
import { useRunStatus } from "./RunStatusContext";

/** The run pill as shown in the header slot: reads RunStatusContext. Compact, so it fits beside the page title. */
export function HeaderRunPill({ className }: { className?: string }) {
  const { status, openPanel, hidden } = useRunStatus();
  if (hidden) return null;
  return <RunPill status={status} onClick={openPanel} className={className} compact />;
}
