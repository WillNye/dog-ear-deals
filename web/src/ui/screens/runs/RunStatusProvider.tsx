import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { RunGate } from "../../../engine/api";
import { useToast, type RunStatus } from "../../components";
import { isJobActive, useEngineEvents } from "../../engine/events";
import { useEngine } from "../../engine/provider";
import { useEngineStart } from "../../engine/start";
import { RunStatusContext, type RunStatusValue } from "../../shell/RunStatusContext";
import { useNow } from "./engineHooks";
import { plural } from "./format";
import { RunPanel } from "./RunPanel";
import { dealsSoFar, INITIAL_JOB_STATE, jobReducer, pillStatus, type JobAction } from "./runState";

/** Holds a Screen Wake Lock while `on` and the page is visible (phones suspend a locked page and pause the check). */
function useWakeLock(on: boolean) {
  useEffect(() => {
    const wl = (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock;
    if (!on || !wl) return;
    let sentinel: { release(): Promise<void> } | null = null;
    let gone = false;
    const request = () => {
      if (document.visibilityState !== "visible") return;
      wl.request("screen")
        .then((s) => {
          if (gone) void s.release().catch(() => {});
          else sentinel = s;
        })
        .catch(() => {});
    };
    request();
    document.addEventListener("visibilitychange", request);
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", request);
      void sentinel?.release().catch(() => {});
    };
  }, [on]);
}

/**
 * Feeds the header run pill from the engine and owns the run panel (a sheet on phone, a dialog on desktop).
 * Mounted by the app shell around the whole frame, so it mounts before the engine has started: nothing here calls
 * the engine until useEngineStart() reports "ready" (the pill shows "Ready to check" and isn't clickable until then).
 * It also forwards page visibility to the engine, keeps the screen awake during a check, and warns before the tab is
 * closed mid-check.
 */
export function RunStatusProvider({ children }: { children: ReactNode }) {
  const started = useEngineStart().status === "ready";
  const [jobs, dispatch] = useReducer(jobReducer, INITIAL_JOB_STATE);
  const [gate, setGate] = useState<RunGate | null>(null);
  const [paused, setPaused] = useState(false);
  const [open, setOpen] = useState(false);
  const [gateTick, setGateTick] = useState(0);
  const refreshGate = useCallback(() => setGateTick((n) => n + 1), []);

  const running = isJobActive(jobs.job);
  useWakeLock(running && jobs.job?.kind === "check");
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  // Tick the cooldown countdown, and refetch the gate once it runs out.
  const cooling = gate?.state === "cooldown" && !!gate.nextCheckAt;
  const now = useNow(30_000, cooling || open);
  const nextCheckAt = cooling ? gate.nextCheckAt : null;
  useEffect(() => {
    if (nextCheckAt === null) return;
    const t = setTimeout(refreshGate, Math.min(2 ** 31 - 1, Math.max(0, nextCheckAt - Date.now()) + 500));
    return () => clearTimeout(t);
  }, [nextCheckAt, refreshGate]);

  const openPanel = useCallback(() => setOpen(true), []);
  const statusKey = JSON.stringify(pillStatus(jobs.job, gate, paused, now));
  const value = useMemo<RunStatusValue>(
    () => ({ status: JSON.parse(statusKey) as RunStatus, openPanel: started ? openPanel : undefined }),
    [statusKey, openPanel, started],
  );

  return (
    <RunStatusContext.Provider value={value}>
      {children}
      {started && (
        <>
          <RunFeed dispatch={dispatch} setGate={setGate} setPaused={setPaused} gateTick={gateTick} refreshGate={refreshGate} open={open} setOpen={setOpen} />
          <RunPanel
            open={open}
            onOpenChange={(o) => {
              setOpen(o);
              if (o) refreshGate();
            }}
            jobs={jobs}
            deals={dealsSoFar(jobs)}
            gate={gate}
            paused={paused || gate?.state === "paused"}
          />
        </>
      )}
    </RunStatusContext.Provider>
  );
}

interface RunFeedProps {
  dispatch: (a: JobAction) => void;
  setGate: (g: RunGate) => void;
  setPaused: (p: boolean) => void;
  gateTick: number;
  refreshGate: () => void;
  open: boolean;
  setOpen: (o: boolean) => void;
}

/** The engine side of the run status: mounted only once the engine has started. Renders nothing. */
function RunFeed({ dispatch, setGate, setPaused, gateTick, refreshGate, open, setOpen }: RunFeedProps) {
  const engine = useEngine();
  const toast = useToast();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const lastJob = useRef<{ id: string; active: boolean } | null>(null);
  const latest = useRef({ open, pathname });
  useEffect(() => {
    latest.current = { open, pathname };
  });

  // Initial job and kill-switch state.
  useEffect(() => {
    let gone = false;
    Promise.resolve()
      .then(() => engine.status())
      .then((s) => {
        if (gone) return;
        setPaused(s.proxyDisabled);
        if (s.job && !lastJob.current) lastJob.current = { id: s.job.id, active: isJobActive(s.job) };
        dispatch({ type: "job", job: s.job });
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [engine, dispatch, setPaused]);

  // The run gate (ready / cooldown / paused / nothing to check), refreshed on relevant changes.
  useEffect(() => {
    let gone = false;
    Promise.resolve()
      .then(() => engine.getRunGate())
      .then((g) => {
        if (!gone) setGate(g);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [engine, gateTick, setGate]);

  useEngineEvents((e) => {
    if (e.type === "job") {
      const was = lastJob.current;
      const active = isJobActive(e.job);
      lastJob.current = { id: e.job.id, active };
      dispatch({ type: "job", job: e.job });
      const sameJob = was?.id === e.job.id;
      if (sameJob && was.active && !active) {
        // Just finished. Say so unless the panel is open, or Deals is on screen (it shows the new deals and its own
        // warning banner).
        refreshGate();
        const { open: panelOpen, pathname: at } = latest.current;
        if (!panelOpen && e.job.kind === "check" && !at.startsWith("/deals")) {
          const n = Math.max(e.job.dealsFound, e.job.summary?.dealsFound ?? 0);
          if (e.job.status === "succeeded") {
            toast.show({
              message: n > 0 ? `Check finished · ${plural(n, "deal")}` : "Check finished · no deals this time",
              action: n > 0 ? { label: "See deals", onAction: () => navigate("/deals") } : undefined,
            });
          } else if (e.job.status === "failed") {
            toast.show({ message: "The check didn’t finish", tone: "warn", action: { label: "Details", onAction: () => setOpen(true) } });
          }
        }
      } else if (!sameJob) {
        refreshGate();
      }
    } else if (e.type === "deal") {
      dispatch({ type: "deal", jobId: e.jobId, deal: e.deal });
    } else if (e.type === "proxy") {
      setPaused(e.disabled);
      refreshGate();
    } else if (e.type === "data" && e.topics.some((t) => t === "runs" || t === "connections" || t === "settings" || t === "exports" || t === "tbr")) {
      refreshGate();
    }
  });

  // Forward page visibility (the engine stops starting new work while hidden).
  useEffect(() => {
    const onVis = () => void Promise.resolve()
      .then(() => engine.setVisible(document.visibilityState === "visible"))
      .catch(() => {});
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [engine]);

  return null;
}
