import { AlertTriangle, Check, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { Run } from "../../../engine/api";
import { Button, cx, dateTime, EmptyState, ErrorCard, formatCount, Skeleton, plural, useNow } from "../../components";
import { useEngine } from "../../engine/provider";
import { PageHeader } from "../../shell/PageHeader";
import { useRunStatus } from "../../shell/RunStatusContext";
import { useEngineRefresh } from "../../engine/events";
import { checkedNoBooks, duration, NO_BOOKS_TO_CHECK } from "./format";
import { useRegion } from "../../engine/region";
import { runErrorText, StatusPill, WarningList } from "./RunParts";
import styles from "./Runs.module.css";

type RunRow = Omit<Run, "resume">;
const PAGE = 20;

/** The run's warnings to list. A paused run's `paused` warning repeats its failed line word for word, so it is left out. */
function warningsOf(run: RunRow) {
  const all = run.summary?.warnings ?? [];
  return run.error === "disabled" ? all.filter((w) => w.code !== "paused") : all;
}

function statusOf(run: RunRow): { tone: "ok" | "warn" | "off" | "fail" | "live"; pill: string; line: string } {
  const warnings = warningsOf(run).length;
  switch (run.status) {
    case "running":
      return { tone: "live", pill: "Running", line: "Checking now" };
    case "failed":
      return { tone: "fail", pill: "Failed", line: runErrorText(run.error) };
    case "cancelled":
      return { tone: "off", pill: "Cancelled", line: run.error === "interrupted" ? "Stopped when the page closed" : "You cancelled it" };
    default:
      if (checkedNoBooks(run)) return { tone: "off", pill: "No books", line: NO_BOOKS_TO_CHECK };
      return warnings
        ? { tone: "warn", pill: plural(warnings, "warning"), line: "Completed with warnings" }
        : { tone: "ok", pill: "Completed", line: "Completed" };
  }
}

function RunCard({ run, latest, now, onOpenPanel }: { run: RunRow; latest: boolean; now: number; onOpenPanel?: () => void }) {
  const region = useRegion();
  const s = statusOf(run);
  const warnings = warningsOf(run);
  const [open, setOpen] = useState(latest && warnings.length > 0);
  const listId = `run-${run.id}-warnings`;
  const end = run.finishedAt ?? (run.status === "running" ? now : run.updatedAt);
  const deals = run.summary?.dealsFound ?? null;
  return (
    <li className={styles.runWrap}>
      <article className={cx(styles.runc, latest && styles.latest)} aria-labelledby={`run-${run.id}-h`}>
        <header className={styles.rh}>
          <h2 id={`run-${run.id}-h`}>
            {dateTime(run.startedAt, now, region)}
            <small>{s.line}</small>
          </h2>
          <StatusPill tone={s.tone}>{s.pill}</StatusPill>
        </header>
        <dl className={styles.kv}>
          <div>
            <dt>Duration</dt>
            <dd>{duration(Math.max(0, (run.summary?.durationMs ?? end - run.startedAt)))}</dd>
          </div>
          <div>
            <dt>Found</dt>
            <dd className={deals ? styles.acc : undefined}>{deals === null ? "–" : plural(deals, "deal")}</dd>
          </div>
          <div>
            <dt>Relay calls</dt>
            <dd>{run.summary ? formatCount(run.summary.proxyCalls) : "–"}</dd>
          </div>
        </dl>
        {run.status === "running" && onOpenPanel && (
          <button type="button" className={styles.openPanel} onClick={onOpenPanel}>
            Watch it run
            <ChevronRight aria-hidden="true" />
          </button>
        )}
        {warnings.length > 0 ? (
          <>
            <button type="button" className={styles.wtog} aria-expanded={open} aria-controls={listId} onClick={() => setOpen((o) => !o)}>
              <AlertTriangle className={styles.wc} aria-hidden="true" />
              {open ? "Hide warnings" : `Show ${plural(warnings.length, "warning")}`}
              <ChevronDown className={styles.chv} aria-hidden="true" />
            </button>
            <div id={listId} hidden={!open}>
              <WarningList warnings={warnings} />
            </div>
          </>
        ) : (
          run.status === "succeeded" && !checkedNoBooks(run) && (
            <div className={styles.none}>
              <Check aria-hidden="true" />
              No warnings
            </div>
          )
        )}
      </article>
    </li>
  );
}

/** Runs history: every check on this device, newest first, with its summary and warnings. */
export function RunsPage() {
  const engine = useEngine();
  const { openPanel } = useRunStatus();
  const [runs, setRuns] = useState<RunRow[] | null>(null);
  // A running check’s duration ticks by the second; otherwise the dates ("Today, 9:02 AM") need only the minute.
  const now = useNow(runs?.some((r) => r.status === "running") ? 1000 : 60_000);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [tick, setTick] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);

  // A run row changes as a check goes (and when it ends), so "runs" plus job ends.
  const revision = useEngineRefresh(["runs"], { jobEnd: true });

  useEffect(() => {
    let gone = false;
    Promise.resolve()
      .then(() => engine.runs({ offset: 0, limit }))
      .then((p) => {
        if (gone) return;
        setRuns(p.items);
        setTotal(p.total);
        setError(false);
      })
      .catch(() => {
        if (!gone) setError(true);
      })
      .finally(() => {
        if (!gone) setLoadingMore(false);
      });
    return () => {
      gone = true;
    };
  }, [engine, limit, tick, revision]);

  let body;
  if (error && !runs) {
    body = (
      <ErrorCard
        title="We couldn’t load your checks."
        actions={
          <Button size="sm" onClick={() => setTick((n) => n + 1)}>
            Try again
          </Button>
        }
      >
        Your history is still on this device. Try again in a moment.
      </ErrorCard>
    );
  } else if (!runs) {
    body = <Skeleton variant="card" count={3} label="Loading your checks" />;
  } else if (runs.length === 0) {
    body = (
      <EmptyState
        kicker="Runs · this device"
        title="No checks yet"
        actions={
          openPanel && (
            <Button variant="primary" onClick={openPanel}>
              Check for deals
            </Button>
          )
        }
      >
        Each check shows up here, with what it found and anything that went wrong.
      </EmptyState>
    );
  } else {
    body = (
      <>
        <ul className={styles.runs}>
          {runs.map((run, i) => (
            <RunCard key={run.id} run={run} latest={i === 0} now={now} onOpenPanel={openPanel} />
          ))}
        </ul>
        {error && (
          <p className={styles.inlineError} role="alert">
            We couldn’t load older checks. Try again.
          </p>
        )}
        {runs.length < total && (
          <Button
            className={styles.more}
            disabled={loadingMore}
            onClick={() => {
              setLoadingMore(true);
              setLimit((l) => l + PAGE);
            }}
          >
            {loadingMore ? "Loading…" : "Show older checks"}
          </Button>
        )}
      </>
    );
  }

  return (
    <>
      <Link to="/settings" className={styles.crumb}>
        <ChevronLeft aria-hidden="true" />
        Settings
      </Link>
      <PageHeader
        title="Runs"
        lede="Every check on this device, newest first."
      />
      {body}
    </>
  );
}
