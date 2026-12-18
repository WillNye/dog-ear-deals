import { Component, Suspense, type ErrorInfo, type ReactNode } from "react";
import { Splash, StartFailed } from "./EngineStart";

/**
 * Catches a screen whose code didn't load (a lazy route chunk: offline before it was cached, or removed by a deploy
 * while this tab stayed open). Shows the couldn't-start card with Reload instead of unmounting the whole app.
 */
class LoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error("A screen failed to load", error, info.componentStack);
  }

  render() {
    return this.state.failed ? <StartFailed /> : this.props.children;
  }
}

/** A lazily loaded screen: the start skeleton while its code loads, the Reload card if it can't. */
export function Load({ children }: { children: ReactNode }) {
  return (
    <LoadBoundary>
      <Suspense fallback={<Splash />}>{children}</Suspense>
    </LoadBoundary>
  );
}

const LAST_RELOAD_KEY = "dogear.staleChunkReloadAt";
/** A second failure this soon after reloading is not a stale tab: let it reach the Reload card. */
const RELOAD_GUARD_MS = 60_000;

/**
 * Vite fires `vite:preloadError` when a lazy chunk's files are gone, typically because a new version was deployed
 * while this tab stayed open. Reload once to pick up the new version. The time of the reload is kept in
 * sessionStorage, so a page that fails again right after reloading never loops: the error goes on to LoadBoundary.
 * Returns the cleanup.
 */
export function listenForStaleChunks(reload: () => void = () => window.location.reload(), now: () => number = Date.now): () => void {
  const onError = (e: Event) => {
    let last: number;
    try {
      last = Number(sessionStorage.getItem(LAST_RELOAD_KEY)) || 0;
    } catch {
      return; // Storage blocked: never reload blind (it could loop); the Reload card handles it.
    }
    if (now() - last < RELOAD_GUARD_MS) return;
    try {
      sessionStorage.setItem(LAST_RELOAD_KEY, String(now()));
    } catch {
      return;
    }
    e.preventDefault();
    reload();
  };
  window.addEventListener("vite:preloadError", onError);
  return () => window.removeEventListener("vite:preloadError", onError);
}
