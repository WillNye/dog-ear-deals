import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { useEngine } from "../../engine/provider";
import { stepPath } from "./flow";

/**
 * Mounted at "/". A first visit goes to /setup; a setup left part-way resumes at its step; a finished setup goes to
 * /deals. The app is no use before setup, so there is no skipping it. "deferred" (the old "Set up later", still on
 * devices that chose it) resumes setup like any other unfinished one.
 */
export function HomeRedirect() {
  const engine = useEngine();
  const [to, setTo] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    engine
      .getSettings()
      .then((s) => {
        const o = s.onboarding;
        const next = o.status === "finished" ? "/deals" : o.status === "not_started" ? "/setup" : stepPath(o.step);
        if (live) setTo(next);
      })
      .catch(() => live && setTo("/deals"));
    return () => {
      live = false;
    };
  }, [engine]);
  return to ? <Navigate to={to} replace /> : null;
}
