import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { useEngine } from "../../engine/provider";
import { stepPath } from "./flow";

/**
 * Mounted at "/". A first visit goes to /setup; a setup left part-way resumes at its step; anyone who finished or
 * chose "Set up later" goes to /deals (where the setup checklist picks up).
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
        const next = o.status === "not_started" ? "/setup" : o.status === "in_progress" ? stepPath(o.step) : "/deals";
        if (live) setTo(next);
      })
      .catch(() => live && setTo("/deals"));
    return () => {
      live = false;
    };
  }, [engine]);
  return to ? <Navigate to={to} replace /> : null;
}
