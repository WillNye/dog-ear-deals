import { RunPill } from "../components/RunPill/RunPill";
import { useRunStatus } from "./RunStatusContext";

/** The run pill as shown in the header slot: reads RunStatusContext. */
export function HeaderRunPill({ className }: { className?: string }) {
  const { status, openPanel } = useRunStatus();
  return <RunPill status={status} onClick={openPanel} className={className} />;
}
