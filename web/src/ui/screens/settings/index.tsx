import { Route, Routes } from "react-router-dom";
import { StubScreen } from "../StubScreen";

/**
 * Mounted at /settings/* and owns its sub-routes (stores, criteria, region, data, about).
 * /settings/lists/* is routed to the lists lane, not here. Lane 5 replaces this stub.
 */
export function SettingsScreen() {
  return (
    <Routes>
      <Route index element={<StubScreen title="Settings" />} />
      <Route path="*" element={<StubScreen title="Settings" />} />
    </Routes>
  );
}
