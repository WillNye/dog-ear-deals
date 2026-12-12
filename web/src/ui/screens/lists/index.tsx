import { Route, Routes } from "react-router-dom";
import { StubScreen } from "../StubScreen";

/** Mounted at /settings/lists/* ("Your lists"; :id is a sub-route). Lane 6 replaces this stub. */
export function ListsScreen() {
  return (
    <Routes>
      <Route index element={<StubScreen title="Your lists" />} />
      <Route path=":id" element={<StubScreen title="Your lists" />} />
    </Routes>
  );
}
