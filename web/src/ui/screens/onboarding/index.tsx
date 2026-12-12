import { Navigate, Route, Routes } from "react-router-dom";
import { StubScreen } from "../StubScreen";

/** Mounted at /setup/* (no app navigation). Owns its own sub-routes. Lane 1 replaces this stub. */
export function OnboardingScreen() {
  return (
    <Routes>
      <Route index element={<StubScreen title="Welcome" note="Setup steps arrive with Lane 1." />} />
      <Route path="*" element={<StubScreen title="Setup" />} />
    </Routes>
  );
}

/**
 * Mounted at "/". Sends people to /deals, or to /setup while onboarding is unfinished and never skipped.
 * Lane 1 implements the check (it owns onboarding state); the stub always goes to /deals.
 */
export function HomeRedirect() {
  return <Navigate to="/deals" replace />;
}
