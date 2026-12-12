import { RefreshCw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "../components/Button/Button";
import { ErrorCard } from "../components/ErrorCard/ErrorCard";
import { Skeleton } from "../components/Skeleton/Skeleton";
import { useEngineStart } from "../engine/start";
import { EngineLifecycle } from "./EngineLifecycle";

/** Starting is usually instant: the skeleton shows only if it takes longer than this, so it never flickers. */
const SPLASH_DELAY_MS = 300;

/** The delayed "Opening your books" skeleton: while the engine starts, and while a screen's code loads. */
export function Splash() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(true), SPLASH_DELAY_MS);
    return () => clearTimeout(t);
  }, []);
  return show ? <Skeleton count={3} label="Opening your books" /> : null;
}

/** The couldn't-start card with Reload: a failed or fatal engine start, or a screen whose code didn't load. */
export function StartFailed() {
  return (
    <ErrorCard
      title="Dog-Ear Deals couldn’t start."
      actions={
        <Button variant="primary" size="sm" icon={<RefreshCw aria-hidden="true" />} onClick={() => window.location.reload()}>
          Reload
        </Button>
      }
    >
      Your books are safe. Reload the page to try again.
    </ErrorCard>
  );
}

export interface EngineStartProps {
  /** What needs a started engine: the routes and anything that reads data. */
  children: ReactNode;
}

/**
 * Starts the engine once (engine.init) before rendering `children`: a delayed skeleton while it opens, and an error
 * card with Reload if it can't (or hasn't answered after 20 s; a late start still opens the app). A reload resumes an
 * interrupted check or a Kobo code still waiting. Only what it wraps waits: the frame around it stays mounted.
 * Once started it also keeps the engine told about the page (EngineLifecycle), in every frame; a fatal error from
 * the engine later on brings the same error card back.
 */
export function EngineStart({ children }: EngineStartProps) {
  const start = useEngineStart();
  if (start.status === "ready") {
    return (
      <>
        <EngineLifecycle />
        {children}
      </>
    );
  }
  return start.status === "failed" ? <StartFailed /> : <Splash />;
}
