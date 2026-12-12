import { ChevronLeft, CircleCheck } from "lucide-react";
import { lazy, Suspense, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import type { BookDetail, ConcreteFormat, HistoryRange } from "../../../engine/api";
import { cx, decodeBookKey } from "../../components";
import { useEngine } from "../../engine/provider";
import { BookHeader } from "./BookHeader";
import { BookError, BookNotFound, BookSkeleton, ChartSkeleton } from "./BookStates";
import { CurrentPrices } from "./CurrentPrices";
import { checkedLabel } from "./history";
import { PriceSummary } from "./PriceSummary";
import { formatNoun, lastChecked, priceRows } from "./prices";
import styles from "./BookScreen.module.css";
import { useBookDetail } from "./useBookDetail";
import { useReturnFocus } from "./useReturnFocus";

export interface BookScreenProps {
  /**
   * sheet = opened from a list (rendered inside the Lane 0 Sheet over the list; no page chrome);
   * page = direct load of /book/:key (rendered full page in the app shell).
   */
  presentation: "sheet" | "page";
  /** Clock, for tests. */
  now?: () => number;
}

// Recharts is the heaviest part of the app; load it with the first book opened, not with the app.
const PriceHistory = lazy(() => import("./PriceHistory").then((m) => ({ default: m.PriceHistory })));

const parseFormat = (v: string | null): ConcreteFormat | undefined => (v === "audiobook" || v === "ebook" ? v : undefined);
const parseRange = (v: string | null): HistoryRange => (v === "1y" || v === "all" ? v : "90d");

/**
 * Book details at /book/:key (?format=audiobook|ebook&range=90d|1y|all). The format and range live in the URL and
 * change it with replace, keeping the router state, so a sheet stays a sheet over its list.
 */
export function BookScreen({ presentation, now = Date.now }: BookScreenProps) {
  const { key: raw = "" } = useParams();
  const key = useMemo(() => decodeBookKey(raw), [raw]);
  const location = useLocation();
  const navigate = useNavigate();
  const search = new URLSearchParams(location.search);
  const format = parseFormat(search.get("format"));
  const range = parseRange(search.get("range"));
  const { state, retry } = useBookDetail(key, format, range);
  const engine = useEngine();
  const [muteOverride, setMuteOverride] = useState<{ detail: BookDetail; muted: boolean } | null>(null);
  const muteBusy = useRef(false);
  // One clock reading per loaded result, so "today" and the chart's end stay put between renders.
  const data = state.status === "ready" ? state.data : null;
  const t = useMemo(() => (data ? now() : 0), [data, now]);

  const page = presentation === "page";
  useReturnFocus(!page);
  const titleLevel = page ? 1 : 2;
  const sectionLevel = page ? 2 : 3;

  const setParams = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(location.search);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    const qs = next.toString();
    navigate({ pathname: location.pathname, search: qs ? `?${qs}` : "" }, { replace: true, state: location.state });
  };

  const crumb = page && (
    <Link to="/wishlist" className={styles.crumb}>
      <ChevronLeft aria-hidden="true" />
      Wishlist
    </Link>
  );

  if (state.status !== "ready") {
    let body;
    if (state.status === "loading") body = <BookSkeleton />;
    else if (state.status === "error") body = <BookError onRetry={retry} />;
    else body = <BookNotFound headingLevel={page ? 2 : 3} showLink={page} />;
    return (
      <div className={styles.root}>
        {crumb}
        {/* The book's title is the heading once it loads; until then the page or sheet still has one. */}
        {page ? <h1 className="visually-hidden">Book details</h1> : <h2 className="visually-hidden">Book details</h2>}
        {body}
      </div>
    );
  }

  const { detail, settings, connections } = state.data;
  const region = settings.region;
  const muted = muteOverride?.detail === detail ? muteOverride.muted : detail.muted;
  const rows = priceRows(detail, settings, connections);
  const onDeal = rows.some((r) => r.reason.kind === "best");
  const checkedAt = lastChecked(detail);
  // A format the user owns, with nothing stored for it: a summary of dashes and an empty chart say nothing, so
  // one quiet note replaces both.
  const ownedFormat = detail.owned.some((o) => o.format === detail.format);
  const nothingStored = detail.offers.length === 0 && detail.history.every((h) => h.points.length === 0);
  const ownedQuiet = ownedFormat && nothingStored;
  const other: ConcreteFormat = detail.format === "ebook" ? "audiobook" : "ebook";

  const toggleMute = () => {
    if (muteBusy.current || !key) return;
    muteBusy.current = true;
    const next = !muted;
    setMuteOverride({ detail, muted: next });
    engine.setMuted(key, next).then(
      () => {
        muteBusy.current = false;
      },
      () => {
        muteBusy.current = false;
        setMuteOverride(null);
      },
    );
  };

  return (
    <div className={cx(styles.root, page ? styles.page : styles.sheet)}>
      {crumb}
      <div className={styles.layout}>
        <div className={styles.colL}>
          <div className={styles.slotHead}>
            <BookHeader
              detail={detail}
              muted={muted}
              onDeal={onDeal && !muted}
              titleLevel={titleLevel}
              onFormatChange={(f) => setParams({ format: f })}
              onToggleMute={toggleMute}
            />
          </div>
          {!ownedQuiet && (
            <div className={styles.slotSummary}>
              <PriceSummary detail={detail} region={region} now={t} headingLevel={sectionLevel} />
            </div>
          )}
        </div>
        <div className={styles.colR}>
          <div className={cx(styles.slotPrices, state.refreshing && styles.busy)}>
            <div className={styles.perf} aria-hidden="true" />
            <CurrentPrices
              rows={rows}
              criteria={settings.criteria}
              region={region}
              checked={checkedAt === null ? null : checkedLabel(checkedAt, t, region)}
              headingLevel={sectionLevel}
            />
          </div>
          {ownedQuiet ? (
            <div className={cx(styles.slotHistory, styles.ownedNote)}>
              <CircleCheck aria-hidden="true" />
              <div>
                <p className={styles.ownedNoteTitle}>You own the {formatNoun(detail.format)}.</p>
                <p className={styles.ownedNoteBody}>
                  We don't watch prices for a format you already own.{" "}
                  <button type="button" className={styles.inlineLink} onClick={() => setParams({ format: other })}>
                    See {formatNoun(other)} prices
                  </button>
                </p>
              </div>
            </div>
          ) : (
            <div className={styles.slotHistory}>
              <Suspense fallback={<ChartSkeleton label="Loading price history" />}>
                <PriceHistory
                  detail={detail}
                  region={region}
                  now={t}
                  range={range}
                  onRangeChange={(r) => setParams({ range: r === "90d" ? null : r })}
                  headingLevel={sectionLevel}
                  busy={state.refreshing}
                />
              </Suspense>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
