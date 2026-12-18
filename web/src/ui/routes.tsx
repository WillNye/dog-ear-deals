import { lazy, Suspense, useEffect } from "react";
import { Route, Routes, useLocation, useNavigationType } from "react-router-dom";
import { backgroundOf } from "./components/bookLink";
import { NavTypeContext } from "./components/navigationType";
import { ToastProvider } from "./components/Toast/Toast";
import { BookScreen } from "./screens/book";
import { LibraryScreen, WishlistScreen } from "./screens/books";
import { DealsScreen } from "./screens/deals";
import { HomeRedirect } from "./screens/onboarding/HomeRedirect";
import { AppShell, BareShell } from "./shell/AppShell";
import { BookSheet } from "./shell/BookSheet";
import { listenForStaleChunks, Load } from "./shell/LoadBoundary";
import { ShareLanding } from "./shell/ShareLanding";
import { useEngineStart } from "./engine/start";

/*
 * Code splitting: Deals, Wishlist, Library and book details are in the main bundle (where the app opens and spends
 * its time). Setup, Settings, lists, Runs and the lab load on first visit, behind the start skeleton.
 */
const OnboardingScreen = lazy(() => import("./screens/onboarding").then((m) => ({ default: m.OnboardingScreen })));
const SettingsScreen = lazy(() => import("./screens/settings").then((m) => ({ default: m.SettingsScreen })));
const ListsScreen = lazy(() => import("./screens/lists").then((m) => ({ default: m.ListsScreen })));
const RunsScreen = lazy(() => import("./screens/runs/RunsPage").then((m) => ({ default: m.RunsPage })));
const LabPage = lazy(() => import("../lab/LabPage"));

// Dev-only: the constant check lets production builds drop the gallery entirely.
const Gallery = import.meta.env.DEV ? lazy(() => import("./gallery/Gallery")) : null;

/**
 * Every route (hash routing). Shared file: only Lane 0 edits it. Lanes own their screen's index.tsx and nested
 * routes inside the splat paths (/setup/*, /settings/*, /settings/lists/*).
 *
 * Book details is a modal route: links made with BookLink / useOpenBook carry `state.backgroundLocation`, so the
 * screen underneath stays rendered (and mounted, with its scroll) while /book/:key shows as a sheet on top.
 * A direct load of /book/:key (no background) renders it as a full page in the shell.
 *
 * One ToastProvider holds both, so the book sheet (rendered beside the shell, not inside it) can show toasts too.
 */
export function AppRoutes() {
  const location = useLocation();
  const navType = useNavigationType();
  const background = backgroundOf(location);
  // A deploy while this tab stayed open removes the old version's lazy chunks: reload once to get the new one.
  useEffect(() => listenForStaleChunks(), []);
  return (
    <NavTypeContext.Provider value={navType}>
      <ToastProvider>
        {/* Always pass a location so the tree keeps the same shape (and stays mounted) when a sheet opens. */}
        <Routes location={background ?? location}>
          <Route
            path="/lab"
            element={
              <Load>
                <LabPage />
              </Load>
            }
          />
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
            <Route
              path="/setup/*"
              element={
                <Load>
                  <OnboardingScreen />
                </Load>
              }
            />
            <Route path="/connect/:provider" element={<ShareLanding />} />
          </Route>
          <Route element={<AppShell />}>
            <Route index element={<HomeRedirect />} />
            <Route path="/deals" element={<DealsScreen />} />
            <Route path="/wishlist" element={<WishlistScreen />} />
            <Route path="/library" element={<LibraryScreen />} />
            <Route path="/book/:key" element={<BookScreen presentation="page" />} />
            <Route
              path="/runs"
              element={
                <Load>
                  <RunsScreen />
                </Load>
              }
            />
            <Route
              path="/settings/lists/*"
              element={
                <Load>
                  <ListsScreen />
                </Load>
              }
            />
            <Route
              path="/settings/*"
              element={
                <Load>
                  <SettingsScreen />
                </Load>
              }
            />
            <Route path="*" element={<HomeRedirect />} />
          </Route>
        </Routes>
        {background && <SheetRoutes />}
      </ToastProvider>
    </NavTypeContext.Provider>
  );
}

/**
 * The sheets over a background screen. They render beside the shell, not inside its EngineStart, so they wait for the
 * engine here: after a reload with a sheet open (the background location survives in history.state), the sheet must
 * not ask the engine anything before init has finished. The shell underneath shows the start splash meanwhile.
 */
function SheetRoutes() {
  const started = useEngineStart().status === "ready";
  if (!started) return null;
  return (
    <Routes>
      <Route path="/book/:key" element={<BookSheet />} />
    </Routes>
  );
}
