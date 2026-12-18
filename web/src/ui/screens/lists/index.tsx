import { Route, Routes } from "react-router-dom";
import { ListDetail } from "./ListDetail";
import { ListsPage } from "./ListsPage";

export { wishlistHref } from "./apps";

/** Mounted at /settings/lists/* ("Your lists"); :id is one list's details. */
export function ListsScreen() {
  return (
    <Routes>
      <Route index element={<ListsPage />} />
      <Route path=":id" element={<ListDetail />} />
    </Routes>
  );
}
