import { useEffect, useState } from "react";
import type { JobSnapshot } from "../../engine/api";
import { ask, isJobActive, useEngineEvents } from "../engine/events";
import { useEngine } from "../engine/provider";

type WakeLock = { request(t: "screen"): Promise<{ release(): Promise<void> }> };

/** Holds a Screen Wake Lock while `on` and the page is visible (phones suspend a locked page and pause the check). */
function useWakeLock(on: boolean) {
  useEffect(() => {
    const wl = (navigator as Navigator & { wakeLock?: WakeLock }).wakeLock;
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
 * What the page owes the engine while it runs, in every frame (the app and setup alike): it forwards page visibility
 * (once at start, then on every change; the engine stops starting work while hidden), keeps the screen awake during a
 * check, and warns before the tab closes while a sync or check runs. Rendered by EngineStart once the engine has
 * started. Renders nothing.
 */
export function EngineLifecycle() {
  const engine = useEngine();
  const [job, setJob] = useState<JobSnapshot | null>(null);

  useEffect(() => {
    let gone = false;
    ask(() => engine.status()).then(
      (s) => {
        if (!gone) setJob((j) => j ?? s.job);
      },
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [engine]);
  useEngineEvents((e) => {
    if (e.type === "job") setJob(e.job);
  });

  useEffect(() => {
    const send = () => void ask(() => engine.setVisible(document.visibilityState === "visible")).catch(() => {});
    send();
    document.addEventListener("visibilitychange", send);
    return () => document.removeEventListener("visibilitychange", send);
  }, [engine]);

  const running = isJobActive(job);
  useWakeLock(running && job?.kind === "check");
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  return null;
}
