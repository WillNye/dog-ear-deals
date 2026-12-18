import { CalendarClock, Info, Lightbulb, Lock } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { PROVIDER_LABEL } from "../../../core";
import type { CurrencyCode, DealCard, JobSnapshot, Money, RetailerCode, RunGate, Settings } from "../../../engine/api";
import {
  Button, Cover, ErrorCard, Sheet, Skeleton, cx, formatMoney, fromMajor, majorUnits, formatCount, useNow, listJoin,
} from "../../components";
import { canRetry, needsConnection, skippedForConnection } from "../../engine/checks";
import { useEngine } from "../../engine/provider";
import styles from "./Check.module.css";
import { CriteriaSentence } from "./CriteriaSentence";
import { StatusIcon } from "./StatusIcon";
import { STORE_RETAILERS, storeOf, type StoreId } from "./flow";
import { formatClock, formatDuration, formatNextCheck } from "./format";
import { Frame, Hl } from "./Frame";
import { useAnnounce } from "./announce";
import { useDevice, useEngineQuery, useSetup } from "./hooks";
import { InstallNudgeCard } from "./InstallNudge";
import { NothingToCheck } from "./NothingToCheck";
import { Cta } from "./parts";
import { SKIP_LABEL, storeResults, type StoreResult } from "./progress";
import { SkippedForConnection } from "./SkippedForConnection";

export type CheckEndingProps =
  | { kind: "job"; job: JobSnapshot; settings: Settings; onRetry: (skip?: RetailerCode[]) => void }
  | { kind: "error"; onRetry: () => void }
  | { kind: "needsConnection"; gate: RunGate; onRetry: () => void }
  | { kind: "nothing"; gate: RunGate }
  | { kind: "paused"; settings: Settings }
  | { kind: "cooldown"; settings: Settings; gate: RunGate };

/** Every way the first check can end: deals, none today, a store failing, paused, stopped, or not started. */
export function CheckEnding(props: CheckEndingProps) {
  const { later } = useSetup();
  const now = useNow(30_000);
  const device = useDevice();
  const toApp = () => void later();
  useAnnounce(
    props.kind === "error" || props.kind === "needsConnection"
      ? "That check didn’t start."
      : props.kind === "paused"
        ? "Checks are paused for now."
        : props.kind === "cooldown"
          ? "You checked recently."
          : "",
  );

  if (props.kind === "error") {
    return (
      <Frame
        title={<>That check didn’t <Hl>start</Hl>.</>}
        actions={<Cta onClick={props.onRetry}>Try again</Cta>}
        secondary={<GoToApp onClick={toApp} />}
      >
        <ErrorCard title={`Something went wrong on this ${device}.`}>
          <p>Your list is saved. Try again, or check later from Deals.</p>
        </ErrorCard>
      </Frame>
    );
  }
  if (props.kind === "needsConnection") return <NeedsConnection gate={props.gate} onRetry={props.onRetry} onApp={toApp} />;
  if (props.kind === "nothing") return <NothingToCheck gate={props.gate} />;
  if (props.kind === "paused") return <Paused onApp={toApp} />;
  if (props.kind === "cooldown") {
    const at = props.gate.nextCheckAt;
    return (
      <Frame
        title={<>You checked <Hl>recently</Hl>.</>}
        lede={at ? `Next check ${formatNextCheck(at, now, props.settings.region).toLowerCase()}, in ${formatDuration(at - now)}.` : undefined}
        actions={<Cta arrow onClick={toApp}>Go to the app</Cta>}
      />
    );
  }
  return <JobEnding {...props} />;
}

/**
 * The engine refused to start because a store needs a sign-in. Say which, in the same words as a check that skipped
 * it; Try again starts without it (every start skips the stores that need a connection), or connect it first.
 */
function NeedsConnection({ gate, onRetry, onApp }: { gate: RunGate; onRetry: () => void; onApp: () => void }) {
  const needs = needsConnection(gate);
  const tracked = gate.retailers.filter((r) => r.tracked && r.status !== "unavailable_in_region");
  const nothingLeft = tracked.length > 0 && tracked.every((r) => needs.includes(r));
  if (nothingLeft) return <NothingToCheck gate={{ ...gate, state: "nothing_to_check" }} />;
  const said = skippedForConnection(needs);
  const one = said && said.providers.length === 1 ? said.providers[0] : null;
  return (
    <Frame
      title={<>That check didn’t <Hl>start</Hl>.</>}
      actions={<Cta onClick={onRetry}>Try again</Cta>}
      secondary={<GoToApp onClick={onApp} />}
    >
      <p className={styles.soft}>
        <Info aria-hidden="true" />
        <span>
          {said ? `${said.message} Try again to check your other stores.` : "A store needs a sign-in. Try again to check the others."}
          {said && (
            <>
              {" "}
              <Link
                to={one ? `/setup/connect?connect=${one}` : "/setup/connect"}
                aria-label={one ? `${said.action} ${PROVIDER_LABEL[one]}` : undefined}
              >
                {said.action}
              </Link>
            </>
          )}
        </span>
      </p>
    </Frame>
  );
}

function GoToApp({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="ghost" block onClick={onClick}>
      Go to the app
    </Button>
  );
}

function Paused({ onApp }: { onApp: () => void }) {
  return (
    <Frame
      title={<>Checks are paused <Hl>for now</Hl>.</>}
      lede="Your list is saved."
      actions={<Cta arrow onClick={onApp}>Go to the app</Cta>}
      note="We’ll start checking again as soon as we can."
    />
  );
}

function JobEnding({ job, settings, onRetry }: Extract<CheckEndingProps, { kind: "job" }>) {
  const engine = useEngine();
  const navigate = useNavigate();
  const { later } = useSetup();
  const now = useNow(30_000);
  const toApp = () => void later();
  const succeeded = job.status === "succeeded";
  const paused = job.warnings.some((w) => w.code === "paused");

  const gate = useEngineQuery((e) => e.getRunGate(), ["runs", "settings", "connections"]);
  const deals = useEngineQuery(
    (e) => e.deals({ mode: "all", sort: "discount", dir: "desc", window: { offset: 0, limit: 200 } }),
    ["prices", "settings", "runs"],
  );
  const library = useEngineQuery((e) => e.librarySummary(), ["library"]);

  // The first check counts as finishing setup, even when a store failed.
  const marked = useRef(false);
  useEffect(() => {
    if (!succeeded || marked.current) return;
    marked.current = true;
    void engine.updateSettings({ onboarding: { status: "finished", step: "first_check" } }).catch(() => {});
  }, [engine, succeeded]);

  const results = job.summary ? storeResults(job.summary) : [];
  useAnnounce(endingHeadline(job, paused, deals.data?.total));
  const duration = job.summary ? formatClock(job.summary.durationMs) : null;
  const doneChip = duration ? <span className={cx(styles.donechip, "tnum")}>Check finished · {duration}</span> : <span />;

  if (job.status === "cancelled") {
    // What was saved, never the deals shown while it ran: a stopped check keeps none it hadn't written.
    const n = job.summary?.dealsFound ?? job.dealsFound;
    return (
      <Frame
        topRight={<span />}
        title={<>Check <Hl>stopped</Hl>.</>}
        lede={
          n > 0
            ? `The ${n === 1 ? "deal" : `${n} deals`} found so far ${n === 1 ? "is" : "are"} saved.`
            : "Nothing was found before it stopped. Your list is saved."
        }
        actions={
          n > 0 ? (
            <Cta arrow onClick={toApp}>See my deals</Cta>
          ) : (
            <Cta arrow onClick={toApp}>Go to the app</Cta>
          )
        }
        secondary={
          gate.data?.state === "ready" ? (
            <Button variant="ghost" block onClick={() => onRetry()}>
              Start it again
            </Button>
          ) : undefined
        }
      />
    );
  }
  if (paused) return <Paused onApp={toApp} />;
  if (job.status === "failed") {
    const code = (job.warnings.find((w) => !w.retailer) ?? job.warnings[0])?.code;
    return (
      <Frame
        topRight={<span />}
        title={<>That check didn’t <Hl>finish</Hl>.</>}
        lede="Your list is saved, and nothing was lost."
        actions={<Cta arrow onClick={toApp}>Go to the app</Cta>}
      >
        <ErrorCard
          className={styles.failCard}
          title={failureTitle(code)}
          actions={
            gate.data?.state === "ready" ? (
              <Button size="sm" variant="primary" onClick={() => onRetry()}>
                Try again
              </Button>
            ) : undefined
          }
        >
          {code === "relay_refused" ? (
            <p>The relay is turning requests away right now, usually because it reached its monthly budget or saw too many requests in a short time. Try again later.</p>
          ) : (
            <p>It’s usually a brief connection hiccup. Try again in a minute, or later from Deals.</p>
          )}
        </ErrorCard>
      </Frame>
    );
  }

  if (!deals.data || !gate.data) {
    return (
      <Frame topRight={doneChip} title={<>Check <Hl>finished</Hl>.</>}>
        <Skeleton variant="block" height={220} label="Loading your results" />
      </Frame>
    );
  }

  const failed = results.filter((r) => r.status === "failed");
  const busy = results.filter((r) => r.status === "partial" && r.notChecked > 0);
  const counted = results.filter((r) => !(r.status === "skipped" && r.skipReason === "user_skipped"));
  const checked = counted.filter((r) => r.status === "ok" || r.status === "partial").length;
  const nextAt = gate.data.nextCheckAt;
  const nextIn = nextAt ? `Next check in ${formatDuration(nextAt - now)}` : null;
  const retrySkip = (fails: StoreResult[]): RetailerCode[] => {
    const keep = new Set(fails.flatMap((f) => STORE_RETAILERS[f.store as StoreId]));
    return settings.trackedRetailers.filter((r) => !keep.has(r));
  };
  const failCard = failed.length > 0 && (
    <FailedStores
      failed={failed}
      checked={checked}
      total={counted.length}
      canRetry={canRetry(gate.data)}
      onRetry={() => onRetry(retrySkip(failed))}
    />
  );
  const skippedNote = <SkippedForConnection job={job} needs={needsConnection(gate.data)} connect />;
  const busyNote = busy.map((b) => (
    <p key={b.store} className={styles.soft}>
      <Info aria-hidden="true" />
      <span>
        {b.label} was busy, so {formatCount(b.notChecked)} {b.notChecked === 1 ? "book wasn’t" : "books weren’t"} checked. We’ll try
        again next time.
      </span>
    </p>
  ));

  const page = deals.data;
  if (page.total > 0) {
    const items = page.items;
    const sameCurrency = items.every((d) => d.best.list.display.currency === items[0].best.list.display.currency);
    const saved = items.reduce((n, d) => n + Math.max(0, d.best.list.display.amount - d.best.price.display.amount), 0);
    const ebooks = items.filter((d) => d.format === "ebook").length;
    const audio = items.length - ebooks;
    return (
      <Frame
        topRight={doneChip}
        title={
          <>
            <span className="tnum">{formatCount(page.total)}</span> {page.total === 1 ? "deal" : "deals"} on your <Hl>TBR</Hl>.
          </>
        }
        lede={
          sameCurrency && saved > 0 && items.length === page.total ? (
            <>
              About{" "}
              <b className="tnum">{formatMoney(roundMajor(saved, items[0].best.list.display.currency), settings.region, { whole: true })}</b>{" "}
              below list price.
            </>
          ) : undefined
        }
        actions={
          // Replaces the ending: Back from Deals must not return to setup's last screen.
          <Cta arrow onClick={() => navigate("/deals", { replace: true })}>
            See my {formatCount(page.total)} {page.total === 1 ? "deal" : "deals"}
          </Cta>
        }
        note={nextIn}
      >
        <div className={styles.shelf} aria-hidden="true">
          <div className={styles.shelfRow}>
            {items.slice(0, 7).map((d, i) => (
              <div key={`${d.title}-${d.format}`} className={styles.shelfItem} style={{ zIndex: 7 - i }}>
                <Cover title={d.title} author={d.authors} imageUrl={d.imageUrl ?? undefined} width={44} />
              </div>
            ))}
          </div>
        </div>
        <p className={styles.shelfC}>
          <span>
            <b className="tnum">{ebooks}</b> {ebooks === 1 ? "ebook" : "ebooks"}
          </span>
          <span>
            <b className="tnum">{audio}</b> {audio === 1 ? "audiobook" : "audiobooks"}
          </span>
        </p>
        {failCard}
        {busyNote}
        {skippedNote}
        <Results results={results} bestAt={bestByStore(items)} />
      </Frame>
    );
  }

  const owned = (library.data ?? []).filter((l) => l.tracked).reduce((n, l) => n + l.count, 0);
  return (
    <Frame
      topRight={doneChip}
      title={
        <>
          No deals on your TBR <Hl>today</Hl>.
        </>
      }
      lede="That’s normal — prices move often, and we’ll keep watching. You’ll be first to know."
      actions={
        <Cta arrow onClick={toApp}>
          Go to the app
        </Cta>
      }
      note="Check again any time from Deals"
    >
      <dl className={styles.stats}>
        <div>
          <dt>books checked</dt>
          <dd className="tnum">{formatCount(job.summary?.tbrCount ?? 0)}</dd>
        </div>
        <div>
          <dt>stores checked</dt>
          <dd className="tnum">
            {checked}
            <small>/{counted.length}</small>
          </dd>
        </div>
        <div>
          <dt>owned, hidden</dt>
          <dd className="tnum">{formatCount(owned)}</dd>
        </div>
      </dl>
      {failCard}
      {busyNote}
      {skippedNote}
      {nextAt && (
        <div className={styles.nextWrap}>
          <div className={styles.nextc}>
            <span className={styles.nci} aria-hidden="true">
              <CalendarClock />
            </span>
            <div>
              <span>Next check</span>
              <b>{formatNextCheck(nextAt, now, settings.region)}</b>
            </div>
            <em className="tnum">in {formatDuration(nextAt - now)}</em>
          </div>
        </div>
      )}
      <CriteriaTip settings={settings} />
      <InstallNudgeCard className={styles.nudge} />
    </Frame>
  );
}

function FailedStores({
  failed, checked, total, canRetry, onRetry,
}: { failed: StoreResult[]; checked: number; total: number; canRetry: boolean; onRetry: () => void }) {
  const names = listJoin(failed.map((f) => f.label));
  return (
    <ErrorCard
      className={styles.failCard}
      title={`${names} didn’t answer — ${checked} of ${total} checked.`}
      actions={
        canRetry ? (
          <Button size="sm" variant="primary" onClick={onRetry}>
            Try {failed.length === 1 ? failed[0].label : "them"} again
          </Button>
        ) : undefined
      }
    >
      <p>
        Your other deals are current. We’ll retry {failed.length === 1 ? failed[0].label : "them"} at the next check
        {canRetry ? ", or now." : "."}
      </p>
    </ErrorCard>
  );
}

/**
 * How many of the deals have their best price at each store. Every deal counts once, at its cheapest store, so the
 * rows add up to the headline (a book on sale at two stores would otherwise count twice).
 */
function bestByStore(items: readonly DealCard[]): Map<StoreId, number> {
  const m = new Map<StoreId, number>();
  for (const d of items) {
    const s = storeOf(d.best.observation.retailer);
    m.set(s, (m.get(s) ?? 0) + 1);
  }
  return m;
}

function Results({ results, bestAt }: { results: StoreResult[]; bestAt: Map<StoreId, number> }) {
  return (
    <>
      <p className={styles.resH} id="res-h">
        <span>Best price at</span>
        <span>Deals</span>
      </p>
      <ul className={styles.res} aria-labelledby="res-h">
      {results.map((r) => {
        let right: ReactNode;
        const n = bestAt.get(r.store) ?? 0;
        if (r.status === "failed") right = "Didn’t answer";
        else if (r.status === "skipped") right = r.skipReason ? SKIP_LABEL[r.skipReason] : "Skipped";
        else if (n > 0)
          right = (
            <em className={styles.dl}>
              {n} {n === 1 ? "deal" : "deals"}
            </em>
          );
        else right = "None cheapest here";
        return (
          <li key={r.store} className={cx(styles.rs, r.status === "failed" && styles.rsBad)}>
            <StatusIcon phase={r.status === "ok" ? "ok" : r.status === "failed" ? "failed" : r.status === "partial" ? "ok" : "skipped"} />
            <b>{r.label}</b>
            <span>{right}</span>
          </li>
        );
      })}
      </ul>
    </>
  );
}

/** What the live region reads when the check ends. */
function endingHeadline(job: JobSnapshot, paused: boolean, total: number | undefined): string {
  if (job.status === "cancelled") return "Check stopped.";
  if (paused) return "Checks are paused for now.";
  if (job.status === "failed") return "That check didn’t finish.";
  if (total === undefined) return "";
  return total > 0 ? `Check finished. ${total} ${total === 1 ? "deal" : "deals"} on your TBR.` : "Check finished. No deals on your TBR today.";
}

/** UI-owned copy for why a whole check failed; the engine's own message is never shown. */
function failureTitle(code: string | undefined): string {
  switch (code) {
    case "network":
      return "We couldn’t reach the stores this time.";
    case "relay_refused":
      return "Checks are paused";
    case "disabled":
      return "Checks are switched off for now.";
    default:
      return "We couldn’t check prices this time.";
  }
}

function roundMajor(minor: number, currency: CurrencyCode): Money {
  return fromMajor(Math.max(1, Math.round(majorUnits({ amount: minor, currency }))), currency);
}

function CriteriaTip({ settings: initial }: { settings: Settings }) {
  const engine = useEngine();
  const device = useDevice();
  const [open, setOpen] = useState(false);
  const live = useEngineQuery((e) => e.getSettings(), ["settings"]);
  const settings = live.data ?? initial;
  const pct = settings.criteria.minDiscountPct;
  if (pct <= 10) return null;
  const suggest = Math.max(5, Math.round((pct - 10) / 5) * 5);
  return (
    <>
      <div className={styles.tip}>
        <Lightbulb aria-hidden="true" />
        <div>
          <b>Want more to choose from?</b>
          <span>
            Deals at least <u>{pct}%</u> off. Try {suggest}%.
          </span>
        </div>
        <Button size="sm" variant="line" onClick={() => setOpen(true)}>
          Adjust
        </Button>
      </div>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title="Deals worth showing"
        description="We’ll use this from the next check."
        footer={
          <Button variant="primary" block onClick={() => setOpen(false)}>
            Done
          </Button>
        }
      >
        <CriteriaSentence criteria={settings.criteria} region={settings.region} onSave={(criteria) => engine.updateSettings({ criteria })} />
        <p className={styles.sheetNote}>
          <Lock aria-hidden="true" />
          Saved on this {device}.
        </p>
      </Sheet>
    </>
  );
}
