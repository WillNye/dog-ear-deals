import { AlertTriangle, Check, Minus } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { Link } from "react-router-dom";
import { PROVIDER_LABEL, RETAILER_LABEL, RETAILER_PROVIDER } from "../../../core";
import type { JobSnapshot, RetailerProgress, RunWarning } from "../../../engine/api";
import { cx, formatCount } from "../../components";
import { plural } from "./format";
import styles from "./Runs.module.css";

/** A run status pill: Completed · 2 warnings · Cancelled · Failed · Running. */
export function StatusPill({ tone, children }: { tone: "ok" | "warn" | "off" | "fail" | "live"; children: ReactNode }) {
  return (
    <span className={styles.st} data-s={tone}>
      <i aria-hidden="true" />
      {children}
    </span>
  );
}

const SIGN_IN_CODES = new Set(["expired", "auth_expired", "not_connected"]);

// Engine text is shown only when it reads as plain copy; anything technical gets our own words.
const INTERNAL = /\b(proxy|token|opfs|wasm|libby)\b/i;
const TECHNICAL = /\b[A-Z]\w*Error\b|\berror:|\bexception\b|\bundefined\b|\bnull\b|stack trace|https?:|[{}<>]|\b[45]\d\d\b|status code|failed to fetch/i;
const NETWORK = /\b(relay|network|fetch|offline)\b/i;
export const NETWORK_TEXT = "We couldn’t reach the stores. Check your connection, then try again.";

/** Engine text if it reads as plain copy, else `fallback`. Connection trouble always gets the same sentence. */
export function friendly(message: string | null | undefined, fallback: string): string {
  const m = (message ?? "").trim();
  if (!m) return fallback;
  if (NETWORK.test(m)) return NETWORK_TEXT;
  if (INTERNAL.test(m) || TECHNICAL.test(m) || m.length > 200) return fallback;
  return m;
}

/** Our own words for a warning, by code, when the engine's message isn't usable. */
function warningFallback(w: RunWarning, who: string): string {
  switch (w.code) {
    case "expired":
    case "auth_expired":
      return `Sign-in expired, so ${who} was skipped.`;
    case "not_connected":
      return `${who} isn’t connected, so it was skipped.`;
    case "paused":
      return "Checks are paused for now. Your list is saved.";
    default:
      return w.retailer ? `${who} didn’t answer this time. We’ll try again on the next check.` : "Part of this check didn’t finish. We’ll try again on the next check.";
  }
}

/** A failed run's line on the Runs page. */
export function runErrorText(error: string | null): string {
  return friendly(error, "It stopped before the end. Deals from your last complete check are still here.");
}

/** Warnings and errors of a run, one row each. Sign-in problems link to Stores & connections. */
export function WarningList({ warnings, className, onNavigate }: { warnings: RunWarning[]; className?: string; onNavigate?: () => void }) {
  return (
    <ul className={cx(styles.wlist, className)}>
      {warnings.map((w, i) => {
        const provider = w.retailer ? RETAILER_PROVIDER[w.retailer] : null;
        const who = w.retailer ? (w.code === "expired" && provider ? PROVIDER_LABEL[provider] : RETAILER_LABEL[w.retailer]) : "Check";
        return (
          <li key={`${w.code}-${w.retailer ?? ""}-${i}`} className={styles.wi}>
            <span className={styles.wr}>{who}</span>
            <p>
              {friendly(w.message, warningFallback(w, who))}
              {provider && SIGN_IN_CODES.has(w.code) && (
                <>
                  {" "}
                  <Link to="/settings/stores" onClick={onNavigate}>
                    {w.code === "not_connected" ? `Connect ${PROVIDER_LABEL[provider]}` : `Reconnect ${PROVIDER_LABEL[provider]}`}
                  </Link>
                </>
              )}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

const PHASES = ["library", "wishlist", "match", "prices"] as const;
const PHASE_LABEL: Record<(typeof PHASES)[number], string> = {
  library: "Library",
  wishlist: "Wishlist",
  match: "Match",
  prices: "Prices",
};

/** The phase steps a job runs: checks run all four, Sync now only refreshes libraries and wishlists. */
export const stepsFor = (kind: JobSnapshot["kind"]) => (kind === "sync" ? PHASES.slice(0, 2) : PHASES);

type RowState = "done" | "live" | "wait" | "skipped" | "failed";
const rowState = (p: RetailerProgress): RowState =>
  p.phase === "done" ? "done" : p.phase === "waiting" ? "wait" : p.phase === "skipped" ? "skipped" : p.phase === "failed" ? "failed" : "live";

function phaseLine(p: RetailerProgress, job: JobSnapshot): ReactNode {
  const n = (v: number) => <b>{formatCount(v)}</b>;
  switch (p.phase) {
    case "done":
      if (job.kind === "sync") return p.done > 0 ? <>Done · {n(p.done)} books</> : "Done";
      return <>Done · {n(p.done)} books priced</>;
    case "waiting":
      if (p.retailer === "kobo_audiobook" && job.retailers.some((r) => r.retailer === "kobo_ebook" && r.phase !== "skipped")) {
        return `Starts after ${RETAILER_LABEL.kobo_ebook}`;
      }
      return "Waiting to start";
    case "skipped":
      return friendly(p.note, "Skipped this time");
    case "failed":
      return friendly(p.note, "Didn’t finish");
    default: {
      const label = PHASE_LABEL[p.phase];
      if (p.total !== null && p.total > 0) {
        return (
          <>
            {label} · {n(p.done)} of {formatCount(p.total)} books
          </>
        );
      }
      return p.done > 0 ? (
        <>
          {label} · {n(p.done)} books so far…
        </>
      ) : (
        `${label}…`
      );
    }
  }
}

function dealsLabel(p: RetailerProgress): { text: string; zero: boolean } {
  switch (p.phase) {
    case "done":
      return p.deals > 0 ? { text: plural(p.deals, "deal"), zero: false } : { text: "No deals", zero: true };
    case "prices":
      return p.deals > 0 ? { text: `${plural(p.deals, "deal")} so far`, zero: false } : { text: "0 so far", zero: true };
    case "waiting":
      return { text: "Waiting", zero: true };
    case "skipped":
      return { text: "Skipped", zero: true };
    case "failed":
      return { text: "Failed", zero: true };
    default:
      return p.deals > 0 ? { text: plural(p.deals, "deal"), zero: false } : { text: "–", zero: true };
  }
}

/** One retailer: status icon, deals, the current phase with streaming counts, a four-step track and any note. */
export function RetailerRow({ p, job }: { p: RetailerProgress; job: JobSnapshot }) {
  const s = rowState(p);
  const steps = stepsFor(job.kind);
  const at = steps.indexOf(p.phase as (typeof PHASES)[number]);
  const deals = dealsLabel(p);
  // A note on a finished or live retailer is a warning ("Kindle is busy…"); on a skipped one it is the phase line.
  const warn = p.note && (s === "live" || s === "done") ? friendly(p.note, "") || null : null;
  return (
    <li className={cx(styles.rr, (s === "skipped" || s === "wait") && styles.rrMuted)} data-retailer={p.retailer}>
      <span className={styles.ri} data-s={s} aria-hidden="true">
        {s === "done" && <Check />}
        {s === "skipped" && <Minus />}
        {s === "failed" && <AlertTriangle />}
      </span>
      <div className={styles.rb}>
        <div className={styles.rl}>
          <b>{RETAILER_LABEL[p.retailer]}</b>
          <span className={styles.dn} data-zero={deals.zero || undefined}>
            {deals.text}
          </span>
        </div>
        <div className={styles.ph}>{phaseLine(p, job)}</div>
        <div className={styles.trk} style={{ "--steps": steps.length } as CSSProperties} aria-hidden="true">
          {steps.map((step, i) => {
            let state: string | undefined;
            let style: CSSProperties | undefined;
            if (s === "done" || (s === "live" && i < at)) state = "done";
            else if (s === "live" && i === at) {
              if (p.total) {
                state = "live";
                style = { "--p": `${Math.min(100, Math.round((p.done / p.total) * 100))}%` } as CSSProperties;
              } else state = "busy";
            }
            return <i key={step} data-s={state} style={style} />;
          })}
        </div>
        {warn && (
          <div className={styles.wn}>
            <AlertTriangle aria-hidden="true" />
            <span>{warn}</span>
          </div>
        )}
      </div>
    </li>
  );
}
