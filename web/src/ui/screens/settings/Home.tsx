import { BookMarked, Database, Globe, History, Info, Palette, Percent, Store } from "lucide-react";
import { EXPORT_KIND_LABEL, PROVIDER_LABEL, REGION_CURRENCY, REGION_LABEL } from "../../../core";
import type { ConnectionView, ExportView, RegionCode, Run, Settings } from "../../../engine/api";
import { Cover, dateTime, Segmented, shortDate, useIsDesktop, formatMoney, plural, useNow } from "../../components";
import { PageHeader } from "../../shell/PageHeader";
import { useThemePref, type ThemePref } from "../../theme";
import { useSettingsData } from "./context";
import { isDirty, useDraft } from "./draft";
import { CURRENCY_NAME, CURRENCY_TAG } from "./format";
import s from "./Settings.module.css";
import { usePersistence, useLastBackup } from "./storage";
import { sellsIn } from "./storeInfo";
import { Group, GroupLabel, LoadError, LoadingGroups, RowLink, SectionHeader } from "./ui";
import { useEngineQuery } from "./useEngineData";

/** "StoryGraph · Goodreads ×2" */
function listKinds(exports: ExportView[]): string {
  const counts = new Map<string, number>();
  for (const e of exports) counts.set(EXPORT_KIND_LABEL[e.kind], (counts.get(EXPORT_KIND_LABEL[e.kind]) ?? 0) + 1);
  return [...counts].map(([k, n]) => (n > 1 ? `${k} ×${n}` : k)).join(" · ");
}

function storesLine(settings: Settings, connections: ConnectionView[], dirty: boolean): string {
  if (dirty) return "Unsaved changes";
  const expired = connections.filter((c) => c.state === "expired").map((c) => PROVIDER_LABEL[c.provider]);
  if (expired.length === 1) return `${expired[0]} sign-in expired`;
  if (expired.length > 1) return `${expired.join(" and ")} sign-ins expired`;
  const tracked = settings.trackedRetailers.filter((r) => sellsIn(r, settings.region));
  if (tracked.length === 0) return "Pick the stores to check";
  const connected = connections.filter((c) => c.state === "connected").length;
  const anonChirp = tracked.includes("chirp") && connections.find((c) => c.provider === "chirp")?.state !== "connected";
  return [`${tracked.length} checked`, connected ? `${connected} connected` : "none connected", anonChirp ? "Chirp without sign-in" : null]
    .filter(Boolean)
    .join(" · ");
}

function runLine(run: Omit<Run, "resume"> | undefined, now: number, region: RegionCode): string {
  if (!run) return "No checks yet";
  const when = dateTime(run.startedAt, now, region);
  if (run.status === "running") return `Checking now · started ${when}`;
  if (run.status === "cancelled") return `${when} · cancelled`;
  if (run.status === "failed") return `${when} · didn't finish`;
  const deals = run.summary?.dealsFound ?? 0;
  const warnings = run.summary?.warnings.length ?? 0;
  return [when, plural(deals, "deal"), warnings ? plural(warnings, "warning") : null].filter(Boolean).join(" · ");
}

const THEME_OPTIONS: { value: ThemePref; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** The Settings home: a summary card, then the grouped list (mockup 01), plus Appearance. */
export function SettingsHome() {
  const desktop = useIsDesktop();
  const { settings, connections, exports } = useSettingsData();
  const draft = useDraft();
  const totals = useEngineQuery((e) => e.tbrTotals(), ["tbr", "wishlist", "exports"]);
  const lastRun = useEngineQuery((e) => e.runs({ offset: 0, limit: 1 }), ["runs"]);
  const covers = useEngineQuery((e) => e.wishlist({ sort: "added", dir: "desc", muted: "exclude", window: { offset: 0, limit: 3 } }), ["wishlist", "tbr"]);
  const about = useEngineQuery((e) => e.about(), []);
  const { persisted } = usePersistence();
  const lastBackup = useLastBackup();
  const [theme, setTheme] = useThemePref();
  const now = useNow(60_000);

  const header = desktop ? (
    <SectionHeader title="Overview" lede="What we watch, and how this device keeps it." />
  ) : (
    <PageHeader title="Settings" />
  );

  if (settings.error || connections.error) {
    return (
      <>
        {header}
        <LoadError what="your settings" onRetry={() => {
          settings.reload();
          connections.reload();
        }} />
      </>
    );
  }
  if (!settings.data || !connections.data) {
    return (
      <>
        {header}
        <LoadingGroups groups={3} />
      </>
    );
  }

  const saved = settings.data;
  const conns = connections.data;
  const lists = exports.data ?? [];
  const currency = REGION_CURRENCY[saved.region];
  const tracked = saved.trackedRetailers.filter((r) => sellsIn(r, saved.region));
  const tbr = totals.data?.tbr;
  const expiredCount = conns.filter((c) => c.state === "expired").length;
  const books = covers.data?.items ?? [];
  const backupText = lastBackup ? `backup ${shortDate(lastBackup, saved.region, now)}` : "no backup yet";
  const persistText = persisted === true ? "Protected from clearing" : persisted === false ? "Not protected from clearing" : "Stored in this browser";

  return (
    <div className={s.overview}>
      {header}
      <div className={s.fw}>
        <div className={s.sumc}>
          <div className={s.stack} aria-hidden="true">
            {[0, 1, 2].map((i) => {
              const b = books[i];
              const pose = [
                { left: 0, transform: "rotate(-8deg)" },
                { left: 15, bottom: 2, transform: "rotate(-1deg)" },
                { left: 30, transform: "rotate(7deg)" },
              ][i];
              return (
                <div key={i} style={pose}>
                  {b ? <Cover title={b.title} author={b.authors} imageUrl={b.imageUrl} width={34} /> : <span className={s.blankCover} />}
                </div>
              );
            })}
          </div>
          <div>
            <b className={s.sumTitle}>
              {tbr === undefined ? "Watching your books" : tbr === 0 ? "Nothing to watch yet" : `Watching ${plural(tbr, "book")}`}
            </b>
            <span className={s.sumSub}>
              {plural(lists.length, "list")} · {plural(tracked.length, "store")} · prices in {CURRENCY_TAG[currency]}
            </span>
          </div>
        </div>
      </div>

      <GroupLabel>Your reading</GroupLabel>
      <Group>
        <RowLink
          to="/settings/lists"
          icon={<BookMarked />}
          title="Your lists"
          sub={lists.length ? listKinds(lists) : "Add a StoryGraph, Goodreads or Hardcover export"}
          value={lists.length || undefined}
        />
        <RowLink
          to="/settings/stores"
          icon={<Store />}
          title="Stores & connections"
          sub={storesLine(saved, conns, isDirty(saved, draft))}
          badge={expiredCount || undefined}
          badgeLabel={`${expiredCount} needs attention`}
        />
      </Group>

      <GroupLabel>Deals</GroupLabel>
      <Group>
        <RowLink
          to="/settings/criteria"
          icon={<Percent />}
          title="Deal criteria"
          sub={`At least ${saved.criteria.minDiscountPct}% off, under ${formatMoney(saved.criteria.maxPrice, saved.region)}`}
        />
        <RowLink
          to="/settings/region"
          icon={<Globe />}
          title="Region"
          sub={`Prices in ${CURRENCY_NAME[currency]}`}
          value={REGION_LABEL[saved.region]}
        />
      </Group>

      <GroupLabel>Checks &amp; this device</GroupLabel>
      <Group>
        <RowLink to="/runs" icon={<History />} title="Runs" sub={lastRun.data ? runLine(lastRun.data.items[0], now, saved.region) : "Every check on this device"} />
        <RowLink to="/settings/data" icon={<Database />} title="Data" wrapSub sub={`${persistText} · ${backupText}`} />
        <RowLink to="/settings/about" icon={<Info />} title="About" sub="Version, privacy, source code" value={about.data?.siteVersion} />
      </Group>

      <GroupLabel>Appearance</GroupLabel>
      <Group>
        <div className={s.themeRow}>
          <span className={s.ri} aria-hidden="true">
            <Palette />
          </span>
          <span className={s.rt}>
            <b>Theme</b>
            <span>{theme === "system" ? "Follows your device" : theme === "dark" ? "Always dark" : "Always light"}</span>
          </span>
          <Segmented label="Theme" size="sm" className={s.themeSeg} options={THEME_OPTIONS} value={theme} onValueChange={setTheme} />
        </div>
      </Group>
    </div>
  );
}
