import { Settings } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigationType } from "react-router-dom";
import { Wordmark } from "../components/Brand/Brand";
import { ToastProvider } from "../components/Toast/Toast";
import { RunStatusProvider } from "../screens/runs";
import styles from "./AppShell.module.css";
import { HeaderRunPill } from "./HeaderRunPill";
import { TAB_NAV, TOP_NAV } from "./navItems";

/** New pages start at the top; back/forward (POP) leaves scroll to the page (collections restore their own). */
function ScrollToTop() {
  const { pathname } = useLocation();
  const navType = useNavigationType();
  useEffect(() => {
    if (navType !== "POP") window.scrollTo(0, 0);
  }, [pathname, navType]);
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

/**
 * The app frame: desktop top nav (≥900px) or phone bottom tab bar, the run pill header slot, safe areas, toasts.
 * Screens render into <main> through the router Outlet (or children).
 */
export function AppShell({ children }: { children?: ReactNode }) {
  return (
    <ToastProvider>
      <RunStatusProvider>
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
            {children ?? <Outlet />}
          </main>
          <TabBar />
        </div>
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
        {children ?? <Outlet />}
      </main>
    </ToastProvider>
  );
}
