import { BookMarked, Database, Globe, Info, LayoutGrid, Lock, Percent, Store } from "lucide-react";
import type { ReactNode } from "react";
import { Navigate, NavLink, Outlet, Route, Routes } from "react-router-dom";
import { cx, useIsDesktop } from "../../components";
import { AboutPage, PrivacyPage } from "./About";
import { SettingsDataProvider, useSettingsData } from "./context";
import { CriteriaPage } from "./Criteria";
import { DataPage } from "./Data";
import { LeaveGuard } from "./LeaveGuard";
import { SettingsHome } from "./Home";
import { RegionPage } from "./Region";
import { SaveBar, SavePanel, useSaveFlow } from "./SaveChanges";
import s from "./Settings.module.css";
import { StoresPage } from "./Stores";

/**
 * Mounted at /settings/* and owns its sub-routes: index (the grouped list), stores, criteria, region, data, about.
 * /settings/lists/* belongs to the lists lane; Settings only links to it ("Your lists").
 */
export function SettingsScreen() {
  return (
    <SettingsDataProvider>
      <Routes>
        <Route element={<SettingsLayout />}>
          <Route index element={<SettingsHome />} />
          <Route path="stores" element={<StoresPage />} />
          <Route path="criteria" element={<CriteriaPage />} />
          <Route path="region" element={<RegionPage />} />
          <Route path="data" element={<DataPage />} />
          <Route path="about" element={<AboutPage />} />
          <Route path="about/privacy" element={<PrivacyPage />} />
          <Route path="*" element={<Navigate to="/settings" replace />} />
        </Route>
      </Routes>
    </SettingsDataProvider>
  );
}

function SideLink({ to, icon, children, end, aside }: { to: string; icon: ReactNode; children: ReactNode; end?: boolean; aside?: ReactNode }) {
  return (
    <NavLink to={to} end={end} className={s.snavLink}>
      {icon}
      {children}
      {aside}
    </NavLink>
  );
}

/** Phone: one page at a time, with the floating save bar. Desktop: the sidebar (title, sections, save panel) beside the page. */
function SettingsLayout() {
  const desktop = useIsDesktop();
  const { settings, connections, exports } = useSettingsData();
  const flow = useSaveFlow(settings.data);
  const attention = (connections.data ?? []).some((c) => c.state === "expired");
  return (
    <div className={cx(s.layout, flow.dirty && s.withBar)}>
      {desktop && (
        <aside className={s.side} aria-label="Settings sections">
          <h1 className={s.sideTitle}>Settings</h1>
          <p className={s.sideSub}>Everything here lives on this device.</p>
          <nav className={s.snav} aria-label="Settings">
            <SideLink to="/settings" end icon={<LayoutGrid aria-hidden="true" />}>
              Overview
            </SideLink>
            <SideLink
              to="/settings/lists"
              icon={<BookMarked aria-hidden="true" />}
              aside={exports.data && exports.data.length > 0 ? <span className={s.snavCount}>{exports.data.length}</span> : undefined}
            >
              Your lists
            </SideLink>
            <SideLink
              to="/settings/stores"
              icon={<Store aria-hidden="true" />}
              aside={
                attention || flow.dirty ? (
                  <span className={s.snavDot} role="img" aria-label={flow.dirty ? "Unsaved changes" : "Needs attention"} />
                ) : undefined
              }
            >
              Stores &amp; connections
            </SideLink>
            <SideLink to="/settings/criteria" icon={<Percent aria-hidden="true" />}>
              Deal criteria
            </SideLink>
            <SideLink to="/settings/region" icon={<Globe aria-hidden="true" />}>
              Region
            </SideLink>
            <SideLink to="/settings/data" icon={<Database aria-hidden="true" />}>
              Data
            </SideLink>
            <SideLink to="/settings/about" icon={<Info aria-hidden="true" />}>
              About
            </SideLink>
          </nav>
          {flow.dirty && <SavePanel flow={flow} />}
          <p className={s.sfoot}>
            <Lock aria-hidden="true" />
            <span>No account. Your lists, deals and sign-ins stay in this browser.</span>
          </p>
        </aside>
      )}
      <div className={s.main}>
        <Outlet />
      </div>
      {!desktop && flow.dirty && <SaveBar flow={flow} />}
      {flow.sheet}
      <LeaveGuard dirty={flow.dirty} changes={flow.changes} />
    </div>
  );
}
