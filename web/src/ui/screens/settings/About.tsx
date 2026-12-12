import { ArrowUpRight, BadgeCheck, Code, Coins, EyeOff, FileText, KeyRound, Lock, Network, Trash2 } from "lucide-react";
import { fullDate, Wordmark } from "../../components";
import s from "./Settings.module.css";
import { useRegion } from "../../engine/region";
import { Group, GroupLabel, LoadError, LoadingGroups, RowLink, RowStatic, SectionHeader } from "./ui";
import { useEngineQuery } from "./useEngineData";

export const SOURCE_URL = "https://github.com/WillNye/dog-ear-deals";

/** About: version, relay version, exchange-rate date, privacy in plain words, and the source code. */
export function AboutPage() {
  const about = useEngineQuery((e) => e.about(), ["fx"]);
  const region = useRegion();
  const header = <SectionHeader title="About" lede="Deals on your TBR. Nothing else." />;
  if (about.error) {
    return (
      <>
        {header}
        <LoadError what="the version details" onRetry={about.reload} />
      </>
    );
  }
  if (!about.data) {
    return (
      <>
        {header}
        <LoadingGroups groups={2} label="Loading version details" />
      </>
    );
  }
  const a = about.data;
  return (
    <div style={{ maxWidth: 640 }}>
      {header}
      <div style={{ margin: "4px 0 6px" }}>
        <Wordmark size={24} />
      </div>

      <GroupLabel>This version</GroupLabel>
      <Group>
        <RowStatic icon={<BadgeCheck />} title="Dog-Ear Deals" sub="The app on this device" value={a.siteVersion} />
        <RowStatic icon={<Network />} title="Price-check relay" sub="What this version talks to" value={`v${a.proxyApiVersion}`} />
        <RowStatic
          icon={<Coins />}
          title="Exchange rates"
          wrapSub
          sub={a.ratesDate ? "European Central Bank rates" : "Fetched with your first check"}
          value={a.ratesDate ? fullDate(Date.parse(`${a.ratesDate}T12:00:00Z`), region) : "Not yet"}
        />
      </Group>

      <GroupLabel>Privacy</GroupLabel>
      <Group>
        <RowLink to="/settings/about/privacy" icon={<Lock />} title="Privacy" sub="What stays on this device, and what we never keep" />
      </Group>

      <GroupLabel>Source code</GroupLabel>
      <Group>
        <a className={s.row} href={SOURCE_URL} target="_blank" rel="noopener noreferrer">
          <span className={s.ri} aria-hidden="true">
            <Code />
          </span>
          <span className={s.rt}>
            <b>Dog-Ear Deals on GitHub</b>
            <span>Read how it works, or report a problem</span>
          </span>
          <ArrowUpRight className={s.cv} aria-hidden="true" />
          <span className="visually-hidden">(opens in a new tab)</span>
        </a>
      </Group>
    </div>
  );
}

/** Privacy (spec §8.7.6): the short version, in plain words. */
export function PrivacyPage() {
  return (
    <div style={{ maxWidth: 640 }}>
      <SectionHeader
        title="Privacy"
        lede="Dog-Ear Deals has no accounts and no cloud copy. Here's what that means."
        back={{ to: "/settings/about", label: "About" }}
      />
      <GroupLabel>On this device</GroupLabel>
      <Group>
        <RowStatic icon={<Lock />} title="No account" wrapSub sub="Your lists, deals and sign-ins stay in this browser." />
        <RowStatic icon={<FileText />} title="Exports stay here" wrapSub sub="Reading-app files are read on this device, never uploaded or kept." />
        <RowStatic icon={<EyeOff />} title="No cloud copy" wrapSub sub="Backups are files you keep. They leave out your sign-ins." />
      </Group>
      <GroupLabel>When we check prices</GroupLabel>
      <Group>
        <RowStatic
          icon={<KeyRound />}
          title="Sign-ins never logged"
          wrapSub
          sub="They pass through our relay to the store, and are never stored or logged."
        />
        <RowStatic
          icon={<Network />}
          title="The relay keeps nothing"
          wrapSub
          sub="Stores don't answer web pages directly, so requests go through our relay. It passes them on and forgets them."
        />
      </Group>
      <GroupLabel>Removing it all</GroupLabel>
      <Group>
        <RowLink to="/settings/data" icon={<Trash2 />} title="Delete all data" sub="Data · Danger zone" />
      </Group>
    </div>
  );
}
