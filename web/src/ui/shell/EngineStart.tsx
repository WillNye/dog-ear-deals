import { RefreshCw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "../components/Button/Button";
import { ErrorCard } from "../components/ErrorCard/ErrorCard";
import { Skeleton } from "../components/Skeleton/Skeleton";
import { useEngineStart } from "../engine/start";

/** Starting is usually instant: the skeleton shows only if it takes longer than this, so it never flickers. */
const SPLASH_DELAY_MS = 300;

function Splash() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(true), SPLASH_DELAY_MS);
    return () => clearTimeout(t);
  }, []);
  return show ? <Skeleton count={3} label="Opening your books" /> : null;
}

function StartFailed() {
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
  /** Wraps the splash and the error card (e.g. in the app frame, so navigation shows while the engine starts). */
  frame?: (content: ReactNode) => ReactNode;
}

/**
 * Starts the engine once (engine.init) before rendering `children`: a delayed skeleton while it opens, and an error
 * card with Reload if it can't. A reload resumes an interrupted check or a Kobo code still waiting.
 */
export function EngineStart({ children, frame = (c) => c }: EngineStartProps) {
  const start = useEngineStart();
  if (start.status === "ready") return <>{children}</>;
  return <>{frame(start.status === "failed" ? <StartFailed /> : <Splash />)}</>;
}
