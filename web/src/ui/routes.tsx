import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router-dom";
import LabPage from "../lab/LabPage";
import { BookScreen } from "./screens/book";
import { LibraryScreen, WishlistScreen } from "./screens/books";
import { DealsScreen } from "./screens/deals";
import { ListsScreen } from "./screens/lists";
import { HomeRedirect, OnboardingScreen } from "./screens/onboarding";
import { RunsScreen } from "./screens/runs";
import { SettingsScreen } from "./screens/settings";
import { AppShell, BareShell } from "./shell/AppShell";

// Dev-only: the constant check lets production builds drop the gallery entirely.
const Gallery = import.meta.env.DEV ? lazy(() => import("./gallery/Gallery")) : null;

/**
 * Every route (hash routing). Shared file: only Lane 0 edits it. Lanes own their screen's index.tsx and nested
 * routes inside the splat paths (/setup/*, /settings/*, /settings/lists/*).
 */
export function AppRoutes() {
  return (
    <Routes>
      <Route path="/lab" element={<LabPage />} />
      {Gallery && (
        <Route
          path="/gallery"
          element={
            <Suspense fallback={null}>
              <Gallery />
            </Suspense>
          }
        />
      )}
      <Route element={<BareShell />}>
        <Route path="/setup/*" element={<OnboardingScreen />} />
      </Route>
      <Route element={<AppShell />}>
        <Route index element={<HomeRedirect />} />
        <Route path="/deals" element={<DealsScreen />} />
        <Route path="/wishlist" element={<WishlistScreen />} />
        <Route path="/library" element={<LibraryScreen />} />
        <Route path="/book/:key" element={<BookScreen />} />
        <Route path="/runs" element={<RunsScreen />} />
        <Route path="/settings/lists/*" element={<ListsScreen />} />
        <Route path="/settings/*" element={<SettingsScreen />} />
        <Route path="*" element={<HomeRedirect />} />
      </Route>
    </Routes>
  );
}
