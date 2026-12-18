import { ChevronRight, Clock, History, RefreshCw, RotateCcw, Smartphone, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { PROVIDER_LABEL, RETAILER_LABEL } from "../../../core";
import type { JobSnapshot, ProviderCode, RetailerCode, RunGate } from "../../../engine/api";
import {
  Button, buttonClass, clock, cx, dateTime, firstOfNextMonth, formatCount, Sheet, Skeleton, SleepyPage, useIsDesktop, plural,
  useNow,
} from "../../components";
import { isJobActive } from "../../engine/events";
import { useEngine } from "../../engine/provider";
import { useEngineQuery } from "./engineHooks";
import { checkedNoBooks, duration, NO_BOOKS_TO_CHECK } from "./format";
import { useRegion } from "../../engine/region";
import { RetailerRow, stepsFor, WarningList } from "./RunParts";
import styles from "./Runs.module.css";
import { FINISHED_PHASES, type JobState } from "./runState";
import {
  ADD_LIST_PATH, canRetry, connectPath, countdown, refusalMessage, retailersDone, runWarning, START_FAILED, useStartCheck, withUnconnected,
} from "../../engine/checks";

export interface RunPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  jobs: JobState;
  deals: { total: number; fresh: number };
  gate: RunGate | null;
  paused: boolean;
  /** The latest milestone for screen readers (start, a store finishing, the end, the pause). */
  announcement: { text: string; n: number } | null;
}

function BrandPage() {
  return (
    <svg className={styles.foundIcon} viewBox="0 0 32 32" aria-hidden="true">
      <path d="M7.5 3h13L28 10.5V26a3 3 0 0 1-3 3H7.5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3z" fill="var(--accent)" />
      <path d="M20.5 3v5a2.5 2.5 0 0 0 2.5 2.5h5z" fill="var(--ember)" />
    </svg>
  );
}

type View = { title: string; description?: ReactNode; hideTitle?: boolean; footer?: ReactNode; body: ReactNode };

/**
 * The run panel: live progress, the finished result, the gate before a run, or the paused sign. One Sheet stays
 * mounted while the mode changes (idle → live → finished), so it never re-animates and focus returns to the pill.
 */
export function RunPanel({ open, onOpenChange, jobs, deals, gate, paused, announcement }: RunPanelProps) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const job = jobs.job;
  const active = isJobActive(job);
  // A finished job stays on show until the panel is closed once after it finished.
  const showFinished = !!job && !active && job.id !== dismissed && job.kind === "check";
  const handleOpenChange = (o: boolean) => {
    if (!o && job && !active) setDismissed(job.id);
    onOpenChange(o);
  };
  const close = () => handleOpenChange(false);

  let mode: "paused" | "live" | "finished" | "idle" = "idle";
  if (active) mode = "live";
  else if (paused) mode = "paused";
  else if (showFinished) mode = "finished";

  const jobView = useJobView({
    open: open && (mode === "live" || mode === "finished"),
    job: mode === "live" || mode === "finished" ? job : null,
    deals,
    resumed: !!job && jobs.resumed.includes(job.id),
    canRetry: canRetry(gate),
    onClose: close,
  });
  const idleView = useIdleView({ open: open && mode === "idle", gate, onClose: close });
  const view: View =
    mode === "paused"
      ? { title: "Closed for the month", hideTitle: true, footer: <PausedActions onClose={close} />, body: <ClosedForMonth gate={gate} /> }
      : (jobView ?? idleView);

  return (
    <Sheet open={open} onOpenChange={handleOpenChange} title={view.title} hideTitle={view.hideTitle} description={view.description} footer={view.footer}>
      {view.body}
      {/* Inside the dialog: while it is open, everything outside it is hidden from screen readers. */}
      <LiveRegion announcement={announcement} />
    </Sheet>
  );
}

/** A polite, visually hidden status line. Keyed by count so the same words can be said twice. */
export function LiveRegion({ announcement }: { announcement: { text: string; n: number } | null }) {
  return (
    <div role="status" aria-live="polite" className="visually-hidden">
      {announcement && <span key={announcement.n}>{announcement.text}</span>}
    </div>
  );
}

// ---- live and finished ---------------------------------------------------------------------------------------------

function jobTitle(job: JobSnapshot): string {
  switch (job.status) {
    case "resuming":
      return "Picking up where we left off";
    case "cancelling":
      return "Cancelling…";
    case "succeeded":
      if (job.kind === "check" && checkedNoBooks(job)) return NO_BOOKS_TO_CHECK;
      return job.warnings.length ? "Check finished, with warnings" : "Check finished";
    case "cancelled":
      return "Check cancelled";
    case "failed":
      return "The check didn’t finish";
    default:
      return job.kind === "sync" ? "Syncing your wishlists" : "Checking for deals";
  }
}

function useJobView({
  open,
  job,
  deals,
  resumed,
  canRetry,
  onClose,
}: {
  open: boolean;
  job: JobSnapshot | null;
  deals: { total: number; fresh: number };
  resumed: boolean;
  /** The engine may take a retry now (canRetry: Retry is offered only then; otherwise the next check retries). */
  canRetry: boolean;
  onClose: () => void;
}): View | null {
  const engine = useEngine();
  const startCheck = useStartCheck();
  const navigate = useNavigate();
  const desktop = useIsDesktop();
  const active = isJobActive(job);
  const now = useNow(1000, open && active);
  const region = useRegion();
  const [cancelError, setCancelError] = useState(false);
  if (!job) return null;
  // The same words and Retry as the Deals banner: "Kobo didn’t answer this time." / Retry Kobo.
  const retry = active ? null : runWarning(job);
  const { done, total, skipped } = retailersDone(job);
  const finishedAt = job.summary ? job.startedAt + job.summary.durationMs : null;

  const description = active
    ? `Started ${clock(job.startedAt, region)} · ${duration(Math.max(0, now - job.startedAt))} so far`
    : finishedAt !== null
      ? `Started ${clock(job.startedAt, region)} · took ${duration(finishedAt - job.startedAt)}`
      : `Started ${clock(job.startedAt, region)}`;

  const footer = active ? (
    <Button
      block
      size="lg"
      icon={<X aria-hidden="true" />}
      disabled={job.status === "cancelling"}
      onClick={() => {
        setCancelError(false);
        engine.cancelJob().catch(() => setCancelError(true));
      }}
    >
      {job.status === "cancelling" ? "Cancelling…" : job.kind === "sync" ? "Cancel sync" : "Cancel check"}
    </Button>
  ) : (
    <div className={styles.actions}>
      <Button size="lg" onClick={onClose}>
        Done
      </Button>
      {job.kind === "check" && checkedNoBooks(job) ? (
        <Button
          size="lg"
          variant="primary"
          onClick={() => {
            onClose();
            navigate(ADD_LIST_PATH);
          }}
        >
          Add a list
        </Button>
      ) : (
        <Button
          size="lg"
          variant="primary"
          onClick={() => {
            onClose();
            navigate("/deals");
          }}
        >
          See my deals
        </Button>
      )}
    </div>
  );

  const body = (
    <>
      {resumed && (
        <div className={cx(styles.note, styles.noteOk)} style={{ marginTop: 0, marginBottom: 12 }}>
          <RotateCcw aria-hidden="true" />
          <span>
            <b>Resumed.</b> The page closed during this check, so we carried on from where it stopped. Nothing was lost.
          </span>
        </div>
      )}
      {job.kind === "check" && (
        <div className={styles.found}>
          <BrandPage />
          <div className={styles.foundText}>
            <b>
              {active ? `${plural(deals.total, "deal")} so far` : deals.total > 0 ? `${plural(deals.total, "deal")} found` : "No deals this time"}
            </b>
            <span>
              {formatCount(done)} of {formatCount(total)} retailers done
              {skipped > 0 ? ` · ${formatCount(skipped)}\u00a0skipped` : ""}
              {deals.fresh > 0 ? ` · ${formatCount(deals.fresh)}\u00a0new` : ""}
            </span>
          </div>
          <div className={styles.segs} aria-hidden="true">
            {job.retailers.map((r) => (
              <i
                key={r.retailer}
                data-s={r.phase === "done" ? "done" : r.phase === "waiting" ? undefined : FINISHED_PHASES.has(r.phase) ? "off" : "live"}
              />
            ))}
          </div>
        </div>
      )}
      <div className={styles.legend}>
        <span>Retailers</span>
        <em>{stepsFor(job.kind).map((s) => s[0].toUpperCase() + s.slice(1)).join(" → ")}</em>
      </div>
      <ul className={styles.rlist} aria-label="Retailers">
        {job.retailers.map((p) => (
          <RetailerRow key={p.retailer} p={p} job={job} />
        ))}
      </ul>
      {retry && (
        <div className={styles.retry}>
          <p>
            <b>{retry.title}</b> {retry.retry && canRetry ? "Retry now, or we’ll try again on the next check." : retry.retry ? "We’ll try again on the next check." : "Deals from your last complete check are still here."}
          </p>
          {retry.retry && canRetry && (
            <Button
              size="md"
              variant="tint"
              icon={<RefreshCw aria-hidden="true" />}
              onClick={() => void startCheck(retry.retry ?? [])}
            >
              {retry.retryLabel}
            </Button>
          )}
        </div>
      )}
      {!active && job.warnings.length > 0 && (
        <div className={styles.warnings}>
          <div className={styles.legend} style={{ marginTop: 0 }}>
            <span>{plural(job.warnings.length, "warning")}</span>
          </div>
          <WarningList warnings={job.warnings} className={styles.flushList} onNavigate={onClose} />
        </div>
      )}
      {cancelError && (
        <p className={styles.inlineError} role="alert">
          We couldn’t cancel just now. Try again.
        </p>
      )}
      {active && !desktop && (
        <p className={styles.note}>
          <Smartphone aria-hidden="true" />
          <span>
            <b>Keep this screen open.</b> Locking your phone or switching apps pauses the check.
          </span>
        </p>
      )}
    </>
  );
  return { title: jobTitle(job), description, footer, body };
}

// ---- idle: ready, cooldown, nothing to check ------------------------------------------------------------------------

interface Prompt {
  provider: ProviderCode;
  retailers: RetailerCode[];
  state: "expired" | "not_connected";
}

function promptsFor(gate: RunGate): Prompt[] {
  const by = new Map<ProviderCode, Prompt>();
  for (const r of gate.retailers) {
    if (!r.tracked || (r.status !== "expired" && r.status !== "not_connected")) continue;
    const p = by.get(r.provider) ?? { provider: r.provider, retailers: [], state: r.status };
    p.retailers.push(r.retailer);
    if (r.status === "expired") p.state = "expired";
    by.set(r.provider, p);
  }
  return [...by.values()];
}

function LastRun({ onNavigate }: { onNavigate: () => void }) {
  const now = useNow(60_000);
  const region = useRegion();
  const last = useEngineQuery((e) => e.runs({ offset: 0, limit: 1 }), ["runs"]);
  if (last.loading) return <Skeleton variant="block" height={56} label="Loading the last check" />;
  const run = last.data?.items[0];
  if (!run) return null;
  const warnings = run.summary?.warnings.length ?? 0;
  const bits = [
    run.status === "cancelled" ? "Cancelled" : run.status === "failed" ? "Didn’t finish" : run.status === "running" ? "Running" : null,
    run.summary ? plural(run.summary.dealsFound, "deal") : null,
    warnings ? plural(warnings, "warning") : null,
  ].filter(Boolean);
  return (
    <Link to="/runs" className={styles.lastRun} onClick={onNavigate}>
      <History aria-hidden="true" className={styles.lastRunIcon} />
      <span className={styles.lastRunText}>
        <small>Last check</small>
        <b>{dateTime(run.startedAt, now, region)}</b>
        {bits.length > 0 && <span>{bits.join(" · ")}</span>}
      </span>
      <ChevronRight aria-hidden="true" />
      <span className="visually-hidden">See all checks</span>
    </Link>
  );
}

function useIdleView({ open, gate, onClose }: { open: boolean; gate: RunGate | null; onClose: () => void }): View {
  const engine = useEngine();
  const navigate = useNavigate();
  const now = useNow(30_000, open);
  const region = useRegion();
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const go = (to: string) => {
    onClose();
    navigate(to);
  };

  let title = "Check for deals";
  let description: ReactNode = "We look up today’s price for every book on your TBR at each store you track.";
  let body: ReactNode = null;
  let footer: ReactNode = null;

  if (!gate || gate.state === "busy") {
    body = <Skeleton variant="block" height={120} label="Loading" />;
  } else if (gate.state === "nothing_to_check") {
    // The same reasons as the toast (gateMessage): no books → add a list; no store (or no reason) → choose stores.
    const noBooks = gate.nothingToCheck === "no_books";
    title = "Nothing to check yet";
    description = noBooks
      ? "Add your list first. Then we can look up its books at the stores you track."
      : "Pick a store to check first, then we can look for deals.";
    footer = (
      <div className={styles.actions}>
        <Button size="lg" onClick={onClose}>
          Done
        </Button>
        {noBooks ? (
          <Button size="lg" variant="primary" onClick={() => go(ADD_LIST_PATH)}>
            Add a list
          </Button>
        ) : (
          <Button size="lg" variant="primary" onClick={() => go("/settings/stores")}>
            Choose stores
          </Button>
        )}
      </div>
    );
  } else if (gate.state === "cooldown" && gate.nextCheckAt) {
    // Keep "in 3h 12m" on one line (it wrapped as "3h / 12m" at 375px).
    title = `Next check available in\u00a0${countdown(gate.nextCheckAt, now).replace(/ /g, "\u00a0")}`;
    description = "We wait 8 hours between checks to go easy on the stores.";
    body = (
      <>
        <div className={styles.cool}>
          <Clock aria-hidden="true" />
          <div>
            <b>Ready again at {clock(gate.nextCheckAt, region)}</b>
            <span>Your deals stay up to date until then.</span>
          </div>
        </div>
        <LastRun onNavigate={onClose} />
      </>
    );
    footer = (
      <Button block size="lg" variant="primary" onClick={() => go("/deals")}>
        See my deals
      </Button>
    );
  } else {
    const prompts = promptsFor(gate);
    const anonymous = gate.retailers.filter((r) => r.tracked && r.status === "anonymous");
    body = (
      <>
        {prompts.map((p) => (
            <div key={p.provider} className={styles.pre}>
              <div className={styles.preText}>
                <b>
                  {p.state === "expired" ? `${PROVIDER_LABEL[p.provider]} needs signing in` : `${PROVIDER_LABEL[p.provider]} isn’t connected`}
                </b>
                <span>
                  {p.state === "expired"
                    ? "Its sign-in expired."
                    : `Sign in so we can check ${p.retailers.map((r) => RETAILER_LABEL[r]).join(" and ")}.`}
                </span>
              </div>
              <Button size="sm" variant="primary" onClick={() => go(connectPath([p.provider]))}>
                Connect
              </Button>
            </div>
          ))}
        {prompts.length > 0 && (
          <p className={styles.note} style={{ background: "none", padding: "8px 2px 0", marginTop: 0 }}>
            A store that isn’t connected is skipped this time. Skipping never untracks it.
          </p>
        )}
        {anonymous.some((r) => r.provider === "chirp") && (
          <p className={styles.note}>
            <span>
              <b>Chirp isn’t signed in.</b> We can’t see what you already own on Chirp, so a deal may be a book you have.
            </span>
          </p>
        )}
        <div style={{ marginTop: prompts.length || anonymous.length ? 14 : 0 }}>
          <LastRun onNavigate={onClose} />
        </div>
        {startError && (
          <p className={styles.inlineError} role="alert">
            {startError}
          </p>
        )}
      </>
    );
    footer = (
      <Button
        block
        size="lg"
        variant="primary"
        disabled={starting}
        onClick={() => {
          setStarting(true);
          setStartError(null);
          // A store that still needs a connection is skipped this time, as the note above says: the engine never
          // starts a check while one is left unanswered.
          engine
            .startCheck({ skip: withUnconnected([], gate) })
            .then((r) => {
              // The same words as Deals' toast ("Next check available in 3h 12m.").
              if (!r.ok) setStartError(refusalMessage(r, gate, Date.now(), go).message);
            })
            .catch(() => setStartError(START_FAILED))
            .finally(() => setStarting(false));
        }}
      >
        {starting ? "Starting…" : "Check for deals"}
      </Button>
    );
  }

  return { title, description, footer, body };
}

// ---- paused: closed for the month --------------------------------------------------------------------------------------

function ClosedForMonth({ gate }: { gate: RunGate | null }) {
  const now = useNow(60_000);
  const region = useRegion();
  const desktop = useIsDesktop();
  const active = useEngineQuery((e) => e.deals({ mode: "all", sort: "discount", dir: "desc", window: { offset: 0, limit: 1 } }), ["prices", "settings", "tbr", "prefs"]);
  return (
    <>
      <div className={styles.signRow} aria-hidden="true">
        <div className={styles.sign}>
          <svg className={styles.string} viewBox="0 0 184 40">
            <path d="M92 5L40 35M92 5L136 30" stroke="#767D97" strokeWidth="1.5" fill="none" strokeLinecap="round" />
          </svg>
          <span className={styles.nail} />
          <div className={styles.plateWrap}>
            <div className={styles.plate}>
              <span className={styles.plateKicker}>Library notice</span>
              <span className={styles.plateBig}>Closed</span>
              <span className={styles.plateSub}>for the month</span>
              <span className={styles.plateBack}>Back {firstOfNextMonth(now, region)}</span>
            </div>
          </div>
        </div>
        <SleepyPage className={styles.sleepy} />
      </div>
      <h3 className={styles.pausedTitle}>Checks are paused for the rest of the month to keep this free.</h3>
      <p className={styles.pausedLede}>Your deals are still here.</p>
      <p className={styles.pausedBody}>
        Dog-Ear Deals runs on a tiny monthly budget, and this month’s checks have used it up. Nothing on this{" "}
        {desktop ? "device" : "phone"} was lost, and you can still browse, search and open deals.
      </p>
      <dl className={styles.pinfo}>
        <div>
          <dt>Last check</dt>
          <dd>{gate?.lastSucceededAt ? dateTime(gate.lastSucceededAt, now, region) : "None yet"}</dd>
        </div>
        <div>
          <dt>Deals you can still use</dt>
          <dd>{active.data ? `${formatCount(active.data.total)} active` : "…"}</dd>
        </div>
      </dl>
    </>
  );
}

function PausedActions({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  return (
    <div className={styles.actions}>
      <Button
        size="lg"
        variant="primary"
        onClick={() => {
          onClose();
          navigate("/deals");
        }}
      >
        See my deals
      </Button>
      <Link to="/settings/about" className={buttonClass({ size: "lg" })} onClick={onClose}>
        Why?
      </Link>
    </div>
  );
}
