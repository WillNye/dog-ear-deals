import { Settings } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useAppNavigationType } from "../components/navigationType";
import { Wordmark } from "../components/Brand/Brand";
import { ToastProvider } from "../components/Toast/Toast";
import { RunStatusProvider } from "../screens/runs";
import styles from "./AppShell.module.css";
import { EngineStart } from "./EngineStart";
import { TurnstileSheet } from "./TurnstileSheet";
import { HeaderRunPill } from "./HeaderRunPill";
import { TAB_NAV, TOP_NAV } from "./navItems";

/**
 * New pages start at the top; back/forward (POP) leaves scroll alone (collections restore their own). Keyed on the
 * pathname only, so a same-page search change (filters, view toggle) never jumps. Under an open book sheet the
 * shell sees the background location, so opening a book does not scroll the list.
 */
function ScrollToTop() {
  const { pathname } = useLocation();
  const navType = useAppNavigationType();
  const navTypeRef = useRef(navType);
  useEffect(() => {
    navTypeRef.current = navType;
  });
  useEffect(() => {
    if (navTypeRef.current !== "POP") window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

function TopNav() {
  return (
    <header className={styles.topnav}>
      <div className={styles.topInner}>
        <Link to="/deals" className={styles.brandLink} aria-label="Dog-ear deals home">
          <Wordmark size={22} />
        </Link>
        <nav aria-label="Main" className={styles.links}>
          {TOP_NAV.map((item) => (
            <NavLink key={item.to} to={item.to} className={styles.link}>
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className={styles.side}>
          <HeaderRunPill />
          <NavLink to="/settings" className={styles.gear} aria-label="Settings" title="Settings">
            <Settings aria-hidden="true" />
          </NavLink>
        </div>
      </div>
    </header>
  );
}

function TabBar() {
  return (
    <nav aria-label="Main" className={styles.tabbar}>
      {TAB_NAV.map(({ to, label, icon: Icon }) => (
        <NavLink key={to} to={to} className={styles.tab}>
          <span className={styles.tabIcon}>
            <Icon aria-hidden="true" />
          </span>
          {label}
        </NavLink>
      ))}
    </nav>
  );
}

/** The app's chrome: desktop top nav (≥900px) or phone bottom tab bar, the run pill header slot, safe areas. */
function Frame({ children }: { children: ReactNode }) {
  return (
    <div className={styles.app}>
      <ScrollToTop />
      <a href="#main" className={styles.skip} onClick={(e) => {
        e.preventDefault();
        document.getElementById("main")?.focus();
      }}>
        Skip to content
      </a>
      <TopNav />
      <main id="main" tabIndex={-1} className={styles.main}>
        {children}
      </main>
      <TabBar />
    </div>
  );
}

/**
 * The app frame with toasts and the run status. Screens render into <main> through the router Outlet (or children)
 * once the engine has started; until then <main> shows the start splash (or its error), with navigation already in
 * place. The frame never remounts when the start finishes.
 *
 * RunStatusProvider wraps the whole frame (the header pill reads it), so it mounts before the engine has started:
 * when Lane 6 feeds it from the engine, it must wait for useEngineStart() to report "ready" before calling the engine.
 */
export function AppShell({ children }: { children?: ReactNode }) {
  return (
    <ToastProvider>
      <RunStatusProvider>
        <Frame>
          <EngineStart>{children ?? <Outlet />}</EngineStart>
        </Frame>
        <TurnstileSheet />
      </RunStatusProvider>
    </ToastProvider>
  );
}

/** A frame without navigation, for onboarding. */
export function BareShell({ children }: { children?: ReactNode }) {
  return (
    <ToastProvider>
      <ScrollToTop />
      <main id="main" tabIndex={-1} className={styles.bare}>
        <EngineStart>{children ?? <Outlet />}</EngineStart>
      </main>
      <TurnstileSheet />
    </ToastProvider>
  );
}
