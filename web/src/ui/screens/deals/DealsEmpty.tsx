import { Plus, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import type { EmptyReason, RunGate } from "../../../engine/api";
import { Button, buttonClass, EmptyState, formatCount } from "../../components";
import { timeAgo } from "./format";
import type { DealMode } from "./params";
import styles from "./DealsScreen.module.css";
import { countdown } from "../../engine/checks";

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

/** "Last checked 2 h ago", in typewriter metadata (when the next check is, the sentence above says). */
function Checked({ gate, now }: { gate: RunGate | null; now: number }) {
  if (!gate?.lastSucceededAt) return null;
  return <p className={`typ ${styles.checked}`}>Last checked {timeAgo(gate.lastSucceededAt, now)}</p>;
}

/** The empty states say why (spec §8.2): no TBR, no check yet, everything filtered out, or nothing on sale. */
export function DealsEmpty({ reason, mode, allCount, tbr, gate, now, onClearFilters, onShowAll, onCheck }: DealsEmptyProps) {
  const books = tbr === null ? "your" : `your ${formatCount(tbr)}`;
  if (reason === "no_tbr") {
    return (
      <EmptyState title="Nothing on your TBR yet." actions={addBooks}>
        <p>Add a reading-app export or connect a store’s wishlist, and we’ll watch those books for deals.</p>
      </EmptyState>
    );
  }
  if (reason === "no_check_yet") {
    return (
      <EmptyState
        title="No deals yet: we haven’t checked."
        actions={
          <Button variant="primary" size="sm" icon={<RefreshCw aria-hidden="true" />} onClick={onCheck}>
            Run your first check
          </Button>
        }
      >
        <p>We’ll look up {tbr === null ? "every book on your TBR" : `all ${formatCount(tbr)} books on your TBR`} at each store you track.</p>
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
  // The board's copy: "None of your 64 books are on sale today. We’ll peek again in 3h 12m." with Add books and,
  // when other deals are still active, See all active.
  const peek = gate?.state === "cooldown" && gate.nextCheckAt ? countdown(gate.nextCheckAt, now) : null;
  const seeAll = mode === "latest" && allCount > 0;
  return (
    <EmptyState
      title="Your TBR is playing hard to get."
      actions={
        <>
          {addBooks}
          {seeAll && (
            <Button variant="ghost" size="sm" onClick={onShowAll}>
              See all active
            </Button>
          )}
        </>
      }
    >
      <p>
        {seeAll
          ? `Nothing new turned up in the last check. ${allCount === 1 ? "1 deal is" : `${formatCount(allCount)} deals are`} still active.`
          : `None of ${books} books are on sale today.`}
        {peek && (
          <>
            {" "}
            We’ll peek again in <span className="typ">{peek}</span>.
          </>
        )}
      </p>
      <Checked gate={gate} now={now} />
    </EmptyState>
  );
}
