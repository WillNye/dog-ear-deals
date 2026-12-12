import { Navigate, Route, Routes } from "react-router-dom";
import { ConnectStep } from "./ConnectStep";
import { FirstCheck } from "./FirstCheck";
import { ImportRoute } from "./ImportStep";
import { ReadyStep } from "./ReadyStep";
import { SourcesStep } from "./SourcesStep";
import { StoresStep } from "./StoresStep";
import { WelcomeStep } from "./WelcomeStep";

export { HomeRedirect } from "./HomeRedirect";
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
