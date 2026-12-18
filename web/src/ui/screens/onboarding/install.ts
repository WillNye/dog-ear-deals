/**
 * Add-to-home-screen support. Chrome fires `beforeinstallprompt` once, early, so the listener is registered when this
 * module loads (the router imports it at startup) and the event is kept for the install nudge to use later.
 */
import { useSyncExternalStore } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
let installedNow = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // We show our own nudge instead of the mini-infobar.
    deferred = e as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    installedNow = true;
    notify();
  });
}

export type Platform = "android" | "ios" | "other";
export function platform(): Platform {
  if (typeof navigator === "undefined") return "other";
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "ios";
  return "other";
}

/** True when running as the installed app (home-screen icon). */
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches);
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
const snapshot = () => `${deferred ? 1 : 0}${installedNow ? 1 : 0}`;

export interface InstallState {
  /** The browser can show its own install dialog right now. */
  canPrompt: boolean;
  /** Already running as the installed app (or installed during this visit). */
  installed: boolean;
  platform: Platform;
  /** Shows the browser's install dialog when it can. "manual" means: show the steps instead. */
  install: () => Promise<"accepted" | "dismissed" | "manual">;
}

export function useInstall(): InstallState {
  const snap = useSyncExternalStore(subscribe, snapshot, () => "00");
  return {
    canPrompt: snap[0] === "1",
    installed: snap[1] === "1" || isStandalone(),
    platform: platform(),
    install: async () => {
      const e = deferred;
      if (!e) return "manual";
      await e.prompt();
      const choice = await e.userChoice;
      deferred = null;
      notify();
      return choice.outcome;
    },
  };
}

/** How to add the app by hand, when the browser has no install dialog to show. */
export function manualInstallSteps(p: Platform): string {
  if (p === "ios") return "In Safari, tap Share, then Add to Home Screen.";
  if (p === "android") return "Open Chrome’s menu (⋮), then tap Add to Home screen.";
  return "Use your browser’s Install option, in the address bar or the menu.";
}
