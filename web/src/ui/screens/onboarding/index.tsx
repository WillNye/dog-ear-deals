import { useEffect, useState } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { useEngine } from "../../engine/provider";
import { ConnectStep } from "./ConnectStep";
import { FirstCheck } from "./FirstCheck";
import { stepPath } from "./flow";
import { ImportRoute } from "./ImportStep";
import { ReadyStep } from "./ReadyStep";
import { SourcesStep } from "./SourcesStep";
import { StoresStep } from "./StoresStep";
import { WelcomeStep } from "./WelcomeStep";

export { InstallNudgeCard } from "./InstallNudge";
export { SetupChecklistCard } from "./SetupChecklist";

/** Mounted at /setup/* (no app navigation). Six steps, then the first check. */
export function OnboardingScreen() {
  return (
    <Routes>
      <Route index element={<WelcomeStep />} />
      <Route path="sources" element={<SourcesStep />} />
      <Route path="import" element={<ImportRoute />} />
      <Route path="import/:kind" element={<ImportRoute />} />
      <Route path="stores" element={<StoresStep />} />
      <Route path="connect" element={<ConnectStep />} />
      <Route path="ready" element={<ReadyStep />} />
      <Route path="check" element={<FirstCheck />} />
      <Route path="*" element={<Navigate to="/setup" replace />} />
    </Routes>
  );
}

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
