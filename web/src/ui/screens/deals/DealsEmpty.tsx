import { Plus, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import type { EmptyReason, RunGate } from "../../../engine/api";
import { Button, buttonClass, EmptyState, formatCount } from "../../components";
import { countdown, timeAgo } from "./format";
import type { DealMode } from "./params";
import styles from "./DealsScreen.module.css";

export interface DealsEmptyProps {
  /** Why the list is empty (from the engine), or null while it's unknown. */
  reason: EmptyReason | null;
  mode: DealMode;
  /** Deals in "All active" with the current filters. */
  allCount: number;
  /** Books on the TBR. */
  tbr: number | null;
  gate: RunGate | null;
  now: number;
  onClearFilters: () => void;
  onShowAll: () => void;
  onCheck: () => void;
}

const addBooks = (
  <Link to="/settings/lists" className={buttonClass({ variant: "primary", size: "sm" })}>
    <Plus aria-hidden="true" />
    Add books
  </Link>
);

/** "Last checked 2 h ago · next check in 3h 12m", in typewriter metadata. */
function Checked({ gate, now }: { gate: RunGate | null; now: number }) {
  if (!gate?.lastSucceededAt) return null;
  const next = gate.state === "cooldown" && gate.nextCheckAt ? ` · next check in ${countdown(gate.nextCheckAt - now)}` : "";
  return (
    <p className={`typ ${styles.checked}`}>
      Last checked {timeAgo(gate.lastSucceededAt, now)}
      {next}
    </p>
  );
}

/** The empty states say why (spec §8.2): no TBR, no check yet, everything filtered out, or nothing on sale. */
export function DealsEmpty({ reason, mode, allCount, tbr, gate, now, onClearFilters, onShowAll, onCheck }: DealsEmptyProps) {
  const books = tbr === null ? "your" : `your ${formatCount(tbr)}`;
  if (reason === "no_tbr") {
    return (
      <EmptyState title="Nothing on your TBR yet." actions={addBooks}>
        <p>Add a reading-app export or connect a store's wishlist, and we'll watch those books for deals.</p>
      </EmptyState>
    );
  }
  if (reason === "no_check_yet") {
    return (
      <EmptyState
        title="No deals yet: we haven't checked."
        actions={
          <Button variant="primary" size="sm" icon={<RefreshCw aria-hidden="true" />} onClick={onCheck}>
            Run your first check
          </Button>
        }
      >
        <p>We'll look up {tbr === null ? "every book on your TBR" : `all ${formatCount(tbr)} books on your TBR`} at each store you track.</p>
      </EmptyState>
    );
  }
  if (reason === "filtered_out") {
    return (
      <EmptyState
        title="No deals match."
        actions={
          <Button variant="primary" size="sm" onClick={onClearFilters}>
            Clear filters
          </Button>
        }
      >
        <p>Your search or filters hide every deal{mode === "latest" ? " from the last check" : ""}.</p>
      </EmptyState>
    );
  }
  if (mode === "latest" && allCount > 0) {
    return (
      <EmptyState
        title="Your TBR is playing hard to get."
        actions={
          <Button variant="primary" size="sm" onClick={onShowAll}>
            See all active
          </Button>
        }
      >
        <p>
          Nothing new turned up in the last check. {allCount === 1 ? "1 deal is" : `${formatCount(allCount)} deals are`} still active.
        </p>
        <Checked gate={gate} now={now} />
      </EmptyState>
    );
  }
  return (
    <EmptyState title="Your TBR is playing hard to get." actions={addBooks}>
      <p>None of {books} books are on sale today.</p>
      <Checked gate={gate} now={now} />
    </EmptyState>
  );
}
