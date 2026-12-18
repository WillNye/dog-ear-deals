import { useContext, useEffect, useState } from "react";
import type { JobSnapshot } from "../../engine/api";
import { ask, isJobActive, useEngineEvents } from "../engine/events";
import { useEngine } from "../engine/provider";
import { ToastContext } from "../components/Toast/toastContext";

/** Shown once per engine when it runs on the in-memory database (the browser's storage couldn't be reached). */
export const MEMORY_NOTICE =
  "Not saved on this device: this browser isn't letting us keep data, so everything clears when you close the tab.";
/** Engines already told about: the shell remounts this between setup and the app. */
const noticed = new WeakSet<object>();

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
 * check, and warns before the tab closes while a sync or check runs. When the engine fell back to the in-memory
 * database it says so once, in a pinned toast that stays until the user dismisses it (later toasts never push it off),
 * so the fallback is never silent. Rendered by EngineStart once the engine has started. Renders nothing.
 */
export function EngineLifecycle() {
  const engine = useEngine();
  const toast = useContext(ToastContext);
  const [job, setJob] = useState<JobSnapshot | null>(null);

  useEffect(() => {
    let gone = false;
    ask(() => engine.status()).then(
      (s) => {
        if (gone) return;
        setJob((j) => j ?? s.job);
        if (s.driver === "memory" && !noticed.has(engine)) {
          noticed.add(engine);
          toast?.show({ message: MEMORY_NOTICE, tone: "warn", duration: 0, pinned: true, action: { label: "Got it", onAction: () => {} } });
        }
      },
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [engine, toast]);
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
