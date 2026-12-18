import { Loader2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { DealCard, JobSnapshot, RetailerReadiness, RunGate, Settings } from "../../../engine/api";
import { Button, Skeleton, Stamp, cx, useIsDesktop, formatCount, useNow, useToast } from "../../components";
import { needsConnection, refusalMessage, withUnconnected } from "../../engine/checks";
import { useEngine } from "../../engine/provider";
import { useEngineEvents } from "../../engine/events";
import styles from "./Check.module.css";
import { CheckEnding } from "./CheckEnding";
import { StatusIcon } from "./StatusIcon";
import { DealRow } from "./DealRow";
import { SkippedForConnection } from "./SkippedForConnection";
import { formatClock } from "./format";
import { Frame, Hl } from "./Frame";
import { Announcer, useAnnounce } from "./announce";
import { useEngineQuery } from "./hooks";
import { chirpWithoutSignIn, dealKey, PHASE_LABEL, segments, storeProgress, type StoreProgress } from "./progress";

type View =
  | { kind: "loading" }
  | { kind: "job"; job: JobSnapshot }
  | { kind: "blocked"; gate: RunGate }
  /** The engine refused because a store needs a sign-in (the gate went stale between reading it and starting). */
  | { kind: "needsConnection"; gate: RunGate }
  | { kind: "error" };

const FINISHED: ReadonlySet<JobSnapshot["status"]> = new Set(["succeeded", "failed", "cancelled"]);
/** The refusals FirstCheck has an ending for; any other answer ends on the error card. */
const BLOCKED: ReadonlySet<string> = new Set(["cooldown", "paused", "nothing_to_check"]);
const MOMENT_MS = 5000;

/**
 * /setup/check: starts the first check (when sent from "You're set") or follows the one running, shows deals as they
 * land with the first-deal moment, and ends on one of the endings.
 */
export function FirstCheck() {
  return (
    <Announcer>
      <FirstCheckScreen />
    </Announcer>
  );
}

function FirstCheckScreen() {
  const engine = useEngine();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const [view, setView] = useState<View>({ kind: "loading" });
  /** Tracked stores that need a connection: the check skips them this time (the reader chose Later for them). */
  const [unconnected, setUnconnected] = useState<RetailerReadiness[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [deals, setDeals] = useState<DealCard[]>([]);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const [firstRun, setFirstRun] = useState(true);
  /** When the first deal of the first check landed: the moment holds for MOMENT_MS even if more arrive. */
  const [firstDealAt, setFirstDealAt] = useState<number | null>(null);
  const jobId = useRef<string | null>(null);
  const jobDone = useRef(false);
  const started = useRef(false);

  const attach = useCallback(
    async (start: boolean, skip: Parameters<typeof engine.startCheck>[0]["skip"] = []) => {
      try {
        const [s, gate] = await Promise.all([engine.getSettings(), engine.getRunGate()]);
        setSettings(s);
        setFirstRun(gate.lastSucceededAt === null);
        setUnconnected(needsConnection(gate));
        if (start) {
          // Stores the reader left for later are skipped this time, never refused over (the engine would refuse).
          const r = await engine.startCheck({ skip: withUnconnected(skip, gate) });
          if (r.ok) jobId.current = r.jobId;
          else if (r.reason !== "busy") {
            const last = await engine.getJob();
            // A check that just finished (cooldown) still shows its ending, with the engine's answer on top (a retry
            // it didn't take); otherwise explain why nothing ran.
            if (last && r.reason === "cooldown") {
              setView({ kind: "job", job: last });
              if (skip.length) toast.show(refusalMessage(r, gate, Date.now(), (to) => navigate(to)));
            } else if (r.reason === "needs_connection") {
              // Say which store, from a fresh read of the gate; Try again then skips it like any other start.
              const fresh = await engine.getRunGate();
              setUnconnected(needsConnection(fresh));
              setView({ kind: "needsConnection", gate: fresh });
            } else if (BLOCKED.has(r.reason)) setView({ kind: "blocked", gate: { ...gate, state: r.reason } });
            else setView({ kind: "error" });
            return;
          }
        }
        const job = await engine.getJob();
        if (job) {
          jobId.current = job.id;
          jobDone.current = FINISHED.has(job.status);
          setView((v) => (v.kind === "job" && v.job.id === job.id ? v : { kind: "job", job }));
        } else if (!start) navigate("/setup/ready", { replace: true });
      } catch {
        setView({ kind: "error" });
      }
    },
    [engine, navigate, toast],
  );

  const wantStart = !!(location.state as { start?: boolean } | null)?.start;
  useEffect(() => {
    if (started.current) return; // StrictMode runs effects twice: start once.
    started.current = true;
    void attach(wantStart);
    if (wantStart) navigate(".", { replace: true, state: null });
  }, [attach, wantStart, navigate]);

  useEngineEvents((e) => {
    if (e.type === "job" && e.job.kind === "check") {
      if (jobId.current && e.job.id !== jobId.current) {
        // Another check: follow it only once ours has ended (e.g. one started from elsewhere in the app).
        if (!jobDone.current) return;
        setDeals([]);
        setFresh(new Set());
        setFirstDealAt(null);
      }
      jobId.current = e.job.id;
      jobDone.current = FINISHED.has(e.job.status);
      setView({ kind: "job", job: e.job });
    } else if (e.type === "deal") {
      // The engine may send a deal before the job snapshot that counts it: accept it either way.
      if (jobId.current && e.jobId !== jobId.current) return;
      const key = dealKey(e.deal);
      setDeals((ds) => [e.deal, ...ds.filter((d) => dealKey(d) !== key)]);
      setFresh((f) => new Set(f).add(key));
      setFirstDealAt((t) => t ?? Date.now());
    }
  });

  // One short haptic tick when the first deal of the first check lands.
  const ticked = useRef(false);
  useEffect(() => {
    if (ticked.current || deals.length !== 1 || !firstRun) return;
    ticked.current = true;
    const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduce) navigator.vibrate?.(18);
  }, [deals.length, firstRun]);

  const restart = (skip: Parameters<typeof engine.startCheck>[0]["skip"] = []) => {
    setDeals([]);
    setFresh(new Set());
    setFirstDealAt(null);
    jobId.current = null;
    jobDone.current = false;
    setView({ kind: "loading" });
    void attach(true, skip);
  };

  if (view.kind === "error") {
    return <CheckEnding kind="error" onRetry={() => restart()} />;
  }
  if (view.kind === "loading" || !settings) {
    return (
      <Frame title={<>Checking your <Hl>TBR</Hl>…</>} topRight={<span />}>
        <Skeleton variant="block" height={260} label="Starting your first check" />
      </Frame>
    );
  }
  if (view.kind === "needsConnection") {
    return <CheckEnding kind="needsConnection" gate={view.gate} onRetry={() => restart()} />;
  }
  if (view.kind === "blocked") {
    if (view.gate.state === "nothing_to_check") {
      return <CheckEnding kind="nothing" gate={view.gate} />;
    }
    if (view.gate.state === "paused") return <CheckEnding kind="paused" settings={settings} />;
    return <CheckEnding kind="cooldown" settings={settings} gate={view.gate} />;
  }
  if (FINISHED.has(view.job.status)) {
    return <CheckEnding kind="job" job={view.job} settings={settings} onRetry={restart} />;
  }
  return (
    <Running
      job={view.job}
      settings={settings}
      deals={deals}
      fresh={fresh}
      firstDealAt={firstRun ? firstDealAt : null}
      unconnected={unconnected}
      onCancel={() => void engine.cancelJob()}
    />
  );
}

function Running({
  job, settings, deals, fresh, firstDealAt, unconnected, onCancel,
}: {
  job: JobSnapshot;
  settings: Settings;
  deals: DealCard[];
  fresh: ReadonlySet<string>;
  firstDealAt: number | null;
  unconnected: readonly RetailerReadiness[];
  onCancel: () => void;
}) {
  const now = useNow(1000);
  const tbr = useEngineQuery((e) => e.tbrTotals(), ["tbr"]);
  const moment = firstDealAt !== null && deals.length > 0 && now - firstDealAt < MOMENT_MS;
  const desktop = useIsDesktop();
  const elapsed = formatClock(now - job.startedAt);
  const stores = storeProgress(job);
  const chirpHatched = chirpWithoutSignIn(job.warnings);
  const doneStores = stores.filter((s) => s.phase === "done" || s.phase === "failed" || s.phase === "skipped").length;
  const cancelling = job.status === "cancelling";
  const cancel = (
    <Button variant="ghost" size="sm" onClick={onCancel} disabled={cancelling} icon={<X aria-hidden="true" />}>
      {cancelling ? "Stopping…" : "Cancel"}
    </Button>
  );
  const books = tbr.data?.tbr ?? 0;
  useAnnounce(
    moment
      ? "First deal found! We’re still looking."
      : deals.length
        ? `${deals.length} ${deals.length === 1 ? "deal" : "deals"} found so far`
        : "Checking your TBR. Keep this screen open until the check finishes.",
  );

  if (moment) {
    const d = deals[deals.length - 1]; // newest first: the first deal is last
    const first = stores.find((s) => s.deals > 0 && s.phase === "done");
    return (
      <Frame
        topRight={cancel}
        before={
          <>
            <div className={styles.miniRun}>
              <Loader2 className={styles.spin} aria-hidden="true" />
              <span>
                <b>Checking…</b> {doneStores} of {stores.length} stores done
              </span>
              <span className={styles.mbar} aria-hidden="true">
                <i style={{ width: `${Math.round((doneStores / Math.max(1, stores.length)) * 100)}%` }} />
              </span>
              <em className={cx(styles.tchip, "tnum")}>{elapsed}</em>
            </div>
            <FoundArt />
          </>
        }
        title={
          <>
            First deal <Hl>found!</Hl>
          </>
        }
        lede={
          <>
            A book from your TBR just dropped {d.best.discountPct}%.
            <br />
            We’re still looking — more may land below.
          </>
        }
        center
        focusKey="moment"
      >
        <div className={styles.momentGrid}>
          <div className={styles.hero}>
            <span className={styles.ribbon}>First deal</span>
            <DealRow deal={d} region={settings.region} fresh />
          </div>
          <section className={styles.still} aria-labelledby="still-h">
            <div className={styles.perfline} aria-hidden="true" />
            <div className={styles.slh}>
              <h2 id="still-h">Still checking</h2>
              {first && (
                <em>
                  {first.label} done · {first.deals} {first.deals === 1 ? "deal" : "deals"}
                </em>
              )}
            </div>
            <ul className={styles.slg}>
              {stores
                .filter((s) => s.phase !== "done" && s.phase !== "skipped" && s.phase !== "failed")
                .map((s) => (
                  <li key={s.store}>
                    <StatusIcon phase={s.phase} />
                    <b>{s.label}</b>
                    <em className="tnum">
                      {s.phase === "prices" && s.total ? (
                        <>
                          {s.done}
                          <small>/{s.total}</small>
                        </>
                      ) : (
                        PHASE_LABEL[s.phase]
                      )}
                    </em>
                    <i aria-hidden="true">
                      <u style={{ width: `${s.phase === "prices" && s.total ? Math.round((s.done / s.total) * 100) : 0}%` }} />
                    </i>
                  </li>
                ))}
            </ul>
          </section>
        </div>
      </Frame>
    );
  }

  return (
    <Frame
      topRight={cancel}
      title={
        <>
          Checking your <Hl>TBR</Hl>…
        </>
      }
      focusKey="running"
    >
      <p className={styles.keep}>
        <span>
          <b>Keep this screen open</b> until the check finishes. Progress for each store is below.
        </span>
        <em className={cx(styles.tchip, "tnum")} aria-label={`${elapsed} elapsed`}>
          {elapsed}
        </em>
      </p>
      {/* No Connect link mid-check: leaving this screen would pause it. The ending offers one. */}
      <SkippedForConnection job={job} needs={unconnected} />
      <div className={cx(styles.cols, desktop && styles.colsDesk)}>
        <div className={styles.runWrap}>
          <section className={styles.runc} aria-label="Progress by store">
            <div className={styles.rh}>
              <span>
                {books > 0 && (
                  <>
                    <b className="tnum">{formatCount(books)}</b> books ·{" "}
                  </>
                )}
                {stores.length} {stores.length === 1 ? "store" : "stores"}
              </span>
              <span className={styles.leg} aria-hidden="true">
                <i className={styles.legDone} />
                Library
                <i className={styles.legDone} />
                Wishlist
                <i className={styles.legAcc} />
                Prices
              </span>
            </div>
            <ul>
              {stores.map((s) => (
                <StoreRow key={s.store} p={s} hatched={s.store === "chirp" && chirpHatched} />
              ))}
            </ul>
          </section>
        </div>
        <section className={styles.found} aria-labelledby="found-h">
          <div className={styles.foundH}>
            <h2 id="found-h">Found so far</h2>
            <span className={cx(styles.cnt, "tnum")}>{deals.length}</span>
            <em>Newest first</em>
          </div>
          {deals.length === 0 ? (
            <div className={styles.slot}>
              <Skeleton variant="card" label="Looking for deals" />
              <p>Deals land here as we find them.</p>
            </div>
          ) : (
            <ul className={styles.plist}>
              {deals.map((d) => {
                const k = dealKey(d);
                return (
                  <li key={k}>
                    <DealRow deal={d} region={settings.region} fresh={fresh.has(k)} />
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </Frame>
  );
}

function StoreRow({ p, hatched }: { p: StoreProgress; hatched: boolean }) {
  const segs = segments(p, hatched);
  const sub = PHASE_LABEL[p.phase];
  return (
    <li className={cx(styles.rr, p.phase === "failed" && styles.rrBad)}>
      <StatusIcon phase={p.phase} />
      <div className={styles.rm}>
        <div className={styles.l1}>
          <b>{p.label}</b>
          <span>
            {sub}
            {p.deals > 0 && (
              <>
                {" · "}
                <em className={styles.dl}>
                  {p.deals} {p.deals === 1 ? "deal" : "deals"}
                </em>
              </>
            )}
          </span>
        </div>
        <div className={styles.phs} aria-hidden="true">
          {segs.map((sg, i) => (
            <i key={i} className={cx(sg.state === "done" && styles.segDone, sg.state === "skipped" && styles.segSkip)}>
              {sg.state === "active" && <b style={{ width: `${Math.round((sg.fill ?? 0.35) * 100)}%` }} />}
            </i>
          ))}
        </div>
      </div>
      <div className={cx(styles.rc, "tnum")}>
        {p.total ? (
          <>
            <b>{formatCount(Math.min(p.done, p.total))}</b>
            <small>/{formatCount(p.total)}</small>
          </>
        ) : null}
      </div>
    </li>
  );
}

function FoundArt() {
  return (
    <div className={styles.fart} aria-hidden="true">
      <span className={styles.bk} />
      <div className={styles.pgw}>
        <div className={styles.pg}>
          <i style={{ width: "70%" }} />
          <i style={{ width: "92%" }} />
          <i style={{ width: "56%" }} />
          <i style={{ width: "80%" }} />
        </div>
      </div>
      <Stamp kind="found" className={styles.stamp} />
      <i className={styles.tk} style={{ left: "calc(50% + 58px)", top: 70, transform: "rotate(-30deg)" }} />
      <i className={styles.tk} style={{ left: "calc(50% + 62px)", top: 86, transform: "rotate(4deg)" }} />
      <i className={styles.tk} style={{ left: "calc(50% - 34px)", top: 104, transform: "rotate(-140deg)" }} />
    </div>
  );
}
