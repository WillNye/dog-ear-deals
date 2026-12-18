import { ArrowUpDown, Bell, BellOff, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { RETAILER_LABEL, RETAILER_PROVIDER } from "../../../core";
import type {
  BookKey, ExportView, JobSnapshot, LibraryExportKind, OriginView, RegionCode, RetailerReadiness, SyncStatus, TbrTotals,
  WishlistOrigin, WishlistQuery, WishlistRow,
} from "../../../engine/api";
import {
  BookCard, BookCollection, Button, EmptyState, ErrorCard, FilterMenu, FormatChip, SearchField, Segmented, Skeleton,
  buttonClass, encodeBookKey, formatCount, plural, cardPrice, shortDate, useCollectionParams, useIsDesktop, type RenderMode, useNow, useToast,
} from "../../components";
import { ask, useEngineRefresh } from "../../engine/events";
import { useEngine } from "../../engine/provider";
import { PageHeader } from "../../shell/PageHeader";
import styles from "./books.module.css";
import { CHIRP_NOTE, OriginChips } from "./OriginChips";
import { ConnectLink, SourceCard, SYNC_NOTE, SyncNowButton } from "./SourceCard";
import { blockerOf, sourceLabel, sourceStatus, wishlistSources } from "./status";
import { useRunningJob } from "./useEngineFeed";
import { laneOf, useSync } from "./useSync";
import { useRestoredRefresh } from "./useRestoredRefresh";
import { useScrollFade } from "./useScrollFade";
import { useSearchText } from "./useSearchText";

type Show = "all" | "deal" | "muted";
type Sort = WishlistQuery["sort"];

const SORTS: { value: Sort; label: string }[] = [
  { value: "added", label: "Recently added" },
  { value: "title", label: "Title A–Z" },
  { value: "author", label: "Author A–Z" },
  { value: "discount", label: "Biggest discount" },
];
const FORMATS = [
  { value: "any", label: "Any format" },
  { value: "audiobook", label: "Audiobook" },
  { value: "ebook", label: "Ebook" },
];

interface PendingMute {
  value: boolean;
  /** Clock tick when the engine acknowledged the write; null while it is in flight. */
  settled: number | null;
}
const NO_PENDING: ReadonlyMap<string, PendingMute> = new Map();
const muteKey = (r: BookKey) => JSON.stringify([r.title, r.authors]);

const LIST_TOPICS = ["wishlist", "tbr", "settings"] as const;
const META_TOPICS = ["wishlist", "tbr", "settings", "exports", "connections", "library"] as const;

interface Meta {
  totals: TbrTotals;
  onDeal: number;
  origins: OriginView[];
  exports: ExportView[];
  statuses: SyncStatus[];
  readiness: RetailerReadiness[];
  region: RegionCode | null;
}

function parseShow(v: string | null): Show {
  return v === "deal" || v === "muted" ? v : "all";
}
function parseSort(v: string | null): Sort {
  return v === "title" || v === "author" || v === "discount" ? v : "added";
}
function parseOrigin(v: string | null): WishlistOrigin | undefined {
  return v && /^(export:\d+|retailer:[a-z_]+)$/.test(v) ? (v as WishlistOrigin) : undefined;
}

function rowKey(r: WishlistRow): string {
  return JSON.stringify([r.title, r.authors, r.format]);
}

/** The page with a heart: the empty-wishlist art from the mockup. */
function HeartPage() {
  return (
    <svg className={styles.emptyArt} viewBox="0 0 96 88" aria-hidden="true">
      <ellipse cx="44" cy="83" rx="28" ry="3.5" fill="var(--text)" opacity=".08" />
      <g transform="rotate(-5 44 46)">
        <path d="M20 8h34l18 18v46a6 6 0 0 1-6 6H20a6 6 0 0 1-6-6V14a6 6 0 0 1 6-6z" fill="var(--surface)" />
        <path d="M20 8h34l18 18v46a6 6 0 0 1-6 6H20a6 6 0 0 1-6-6V14a6 6 0 0 1 6-6z" fill="none" stroke="var(--edge)" />
        <path d="M54 8v12a6 6 0 0 0 6 6h12z" fill="var(--accent)" />
        <path
          d="M43 63s-12-7.2-12-16.1a6.7 6.7 0 0 1 12-4.1 6.7 6.7 0 0 1 12 4.1c0 8.9-12 16.1-12 16.1z"
          fill="var(--accent-soft)"
          stroke="var(--ember)"
          strokeWidth="2.4"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  );
}

/** Mounted at /wishlist: every TBR book, where it came from, its best deal, and per-source sync. */
export function WishlistScreen() {
  const engine = useEngine();
  const toast = useToast();
  const isDesktop = useIsDesktop();
  const { searchParams, setFilters } = useCollectionParams();
  const show = parseShow(searchParams.get("show"));
  const sort = parseSort(searchParams.get("sort"));
  const formatParam = searchParams.get("format");
  const format = formatParam === "audiobook" || formatParam === "ebook" ? formatParam : null;
  const origin = parseOrigin(searchParams.get("origin"));
  const q = searchParams.get("q") ?? "";
  const [text, setText] = useSearchText(q, (v) => setFilters({ q: v || null }, { replace: true }));

  // Refetch on data events and once more when a sync or check ends.
  const listRevision = useEngineRefresh(LIST_TOPICS, { jobEnd: true });
  const metaRevision = useEngineRefresh(META_TOPICS, { jobEnd: true });
  const restored = useRestoredRefresh(!isDesktop, `wishlist:${JSON.stringify([q, format, origin, show, sort])}`);
  const job = useRunningJob();
  const sync = useSync(job);
  const now = useNow(60_000);

  // Counts, origins and sources: refreshed on their own topics.
  const [meta, setMeta] = useState<Meta | null>(null);
  useEffect(() => {
    let live = true;
    const probe = { sort: "title" as const, dir: "asc" as const, window: { offset: 0, limit: 1 } };
    const soft = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
    Promise.all([
      ask(() => engine.wishlist(probe)),
      soft(ask(() => engine.wishlist({ ...probe, withDeal: true })).then((p) => p.total), 0),
      soft(ask(() => engine.listExports()), [] as ExportView[]),
      soft(ask(() => engine.wishlistSyncStatus()), [] as SyncStatus[]),
      soft(ask(() => engine.getRunGate()).then((g) => g.retailers), [] as RetailerReadiness[]),
      soft(ask(() => engine.getSettings()).then((s) => s.region as RegionCode | null), null),
    ]).then(
      ([page, onDeal, exports, statuses, readiness, region]) => {
        if (live) setMeta({ totals: page.totals, origins: page.origins, onDeal, exports, statuses, readiness, region });
      },
      () => {
        // The list shows its own error state; the header just goes without counts.
      },
    );
    return () => {
      live = false;
    };
  }, [engine, metaRevision]);

  const exportKinds = useMemo(
    () => new Map<number, LibraryExportKind>((meta?.exports ?? []).map((e) => [e.id, e.kind])),
    [meta?.exports],
  );
  const region = meta?.region ?? null;

  // Optimistic mute state, by book (a mute covers every format). An entry stays until a page read after the write was
  // acknowledged shows the book (matching or not), or until the write fails; so a refresh can't flip the card back.
  const [pending, setPending] = useState<ReadonlyMap<string, PendingMute>>(NO_PENDING);
  const clock = useRef(0);

  const query = useCallback(
    async ({ offset, limit }: { offset: number; limit: number }) => {
      const started = ++clock.current;
      const page = await ask(() =>
        engine.wishlist({
          search: q || undefined,
          formats: format ? [format, "any"] : undefined,
          origin,
          muted: show === "muted" ? "only" : "include",
          withDeal: show === "deal" || undefined,
          sort,
          dir: sort === "title" || sort === "author" ? "asc" : "desc",
          window: { offset, limit },
        }),
      );
      setPending((p) => {
        if (p.size === 0) return p;
        let next: Map<string, PendingMute> | null = null;
        for (const row of page.items) {
          const key = muteKey(row);
          const e = p.get(key);
          if (e && (row.muted === e.value || (e.settled !== null && e.settled < started))) {
            next ??= new Map(p);
            next.delete(key);
          }
        }
        return next ?? p;
      });
      return { items: page.items, total: page.total };
    },
    [engine, q, format, origin, show, sort],
  );

  const setMuted = useCallback(
    function setMuted(row: WishlistRow, muted: boolean, undo = true) {
      const key = muteKey(row);
      setPending((p) => new Map(p).set(key, { value: muted, settled: null }));
      ask(() => engine.setMuted({ title: row.title, authors: row.authors }, muted)).then(
        () => {
          const at = ++clock.current;
          setPending((p) => {
            const e = p.get(key);
            return e && e.value === muted ? new Map(p).set(key, { value: muted, settled: at }) : p;
          });
          if (undo) {
            toast.show({
              message: muted ? `Stopped tracking deals for “${row.title}”.` : `Tracking deals for “${row.title}” again.`,
              action: { label: "Undo", onAction: () => setMuted(row, !muted, false) },
            });
          }
        },
        () => {
          setPending((p) => {
            if (p.get(key)?.value !== muted) return p;
            const next = new Map(p);
            next.delete(key);
            return next;
          });
          toast.show({ message: `We couldn’t ${muted ? "mute" : "unmute"} that book. Try again in a moment.`, tone: "warn" });
        },
      );
    },
    [engine, toast],
  );

  const renderItem = useCallback(
    (source: WishlistRow, mode: RenderMode) => {
      const override = pending.get(muteKey(source))?.value;
      const row = override === undefined ? source : { ...source, muted: override };
      const deal = row.bestDeal;
      const toggle = row.muted ? (
        <Button
          size="sm"
          variant="secondary"
          icon={<Bell aria-hidden="true" />}
          aria-label={`Track deals for ${row.title}`}
          onClick={() => setMuted(row, false)}
        >
          Track deals
        </Button>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          aria-label={`Stop tracking deals for ${row.title}`}
          title="Stop tracking deals"
          onClick={() => setMuted(row, true)}
        >
          <Bell aria-hidden="true" />
        </Button>
      );
      let where = null;
      if (!row.muted) {
        where = deal ? (
          <span className={styles.where}>
            on <b>{RETAILER_LABEL[deal.retailer]}</b>
          </span>
        ) : (
          <span className={styles.noDeal}>No deal yet</span>
        );
      }
      const footer = (
        <div className={styles.footRow}>
          {where}
          {toggle}
        </div>
      );
      return (
        <BookCard
          mode={mode}
          title={row.title}
          authors={row.authors}
          coverUrl={row.imageUrl}
          bookKey={encodeBookKey(row)}
          linkFormat={row.format === "any" ? undefined : row.format}
          format={row.format === "any" ? undefined : row.format}
          badges={
            <>
              {row.format === "any" && (
                <>
                  <FormatChip format="audiobook" />
                  <FormatChip format="ebook" />
                </>
              )}
              {row.muted && (
                <span className={styles.mutedTag}>
                  <BellOff aria-hidden="true" />
                  Muted
                </span>
              )}
            </>
          }
          fold={deal && !row.muted ? "new" : "none"}
          muted={row.muted}
          price={deal && !row.muted ? cardPrice(deal.price, deal.discountPct, region) : undefined}
          meta={<OriginChips origins={row.origins} exportKinds={exportKinds} />}
          footer={footer}
        />
      );
    },
    [exportKinds, region, setMuted, pending],
  );

  const filtered = !!(q || format || origin);
  // The tab is not a filter: clearing keeps it.
  const clearAll = () => setFilters({ q: null, format: null, origin: null });
  const tbr = meta?.totals.tbr;

  let empty;
  if (!filtered && show === "all") {
    empty = (
      <EmptyState
        kicker="Empty"
        art={<HeartPage />}
        title="Your TBR is empty."
        actions={
          <Link to="/settings/lists" className={buttonClass({ variant: "primary", size: "sm" })}>
            <Plus aria-hidden="true" />
            Add books
          </Link>
        }
      >
        Import a StoryGraph, Goodreads or Hardcover export, or a spreadsheet, or connect a retailer wishlist.
      </EmptyState>
    );
  } else if (!filtered && show === "deal") {
    empty = (
      <EmptyState
        title="No deals right now."
        actions={
          <Button size="sm" onClick={() => setFilters({ show: null })}>
            See all books
          </Button>
        }
      >
        {tbr === 1 ? "Your 1 book isn’t on sale today." : tbr ? `None of your ${plural(tbr, "book")} are on sale today.` : "Nothing on your list is on sale today."}
      </EmptyState>
    );
  } else if (!filtered && show === "muted") {
    empty = <EmptyState title="Nothing muted.">Books you mute show up here. Their price history is kept.</EmptyState>;
  } else {
    empty = (
      <EmptyState
        title="No books match."
        actions={
          <Button size="sm" onClick={clearAll}>
            Clear filters
          </Button>
        }
      >
        {q ? `Nothing on your list matches “${q}”.` : "Nothing on your list matches these filters."}
      </EmptyState>
    );
  }

  const originOptions = [
    { value: "all", label: "All sources" },
    ...(meta?.origins ?? []).map((o) => ({ value: o.origin, label: o.label })),
  ];
  if (origin && !originOptions.some((o) => o.value === origin)) {
    originOptions.push({ value: origin, label: origin.startsWith("export:") ? "Removed list" : "Wishlist" });
  }

  const segment = (
    <Segmented<Show>
      className={styles.headSeg}
      label="Show"
      value={show}
      onValueChange={(v) => setFilters({ show: v === "all" ? null : v })}
      options={[
        { value: "all", label: "All", count: meta?.totals.tbr },
        { value: "deal", label: "On deal", count: meta?.onDeal },
        { value: "muted", label: "Muted", count: meta?.totals.muted },
      ]}
    />
  );

  return (
    <>
      <PageHeader
        title="Wishlist"
        lede={
          tbr !== undefined && tbr > 0 ? (
            <>
              <b>{plural(tbr, "book")}</b> on your TBR. We watch every one, in every format you read.
            </>
          ) : undefined
        }
        actions={segment}
      />

      <Sources
        meta={meta}
        job={job}
        sync={sync}
        now={now}
      />

      <div className={styles.toolbar}>
        <SearchField
          className={styles.search}
          value={text}
          onValueChange={setText}
          placeholder={tbr ? `Search ${plural(tbr, "book")}` : "Search your wishlist"}
          label="Search your wishlist"
        />
        <div className={styles.filters}>
          <FilterMenu
            label="Format"
            heading="Format"
            options={FORMATS}
            value={format ?? "any"}
            defaultValue="any"
            onValueChange={(v) => setFilters({ format: v === "any" ? null : v })}
          />
          <FilterMenu
            label="Source"
            heading="On this list"
            options={originOptions}
            value={origin ?? "all"}
            defaultValue="all"
            onValueChange={(v) => setFilters({ origin: v === "all" ? null : v })}
          />
          <div className={styles.sortSlot}>
            <FilterMenu
              label="Sort"
              heading="Sort by"
              icon={<ArrowUpDown aria-hidden="true" />}
              options={SORTS}
              value={sort}
              defaultValue="added"
              onValueChange={(v) => setFilters({ sort: v === "added" ? null : v })}
            />
          </div>
        </div>
      </div>

      <div className={styles.collection}>
        <BookCollection<WishlistRow>
          label="Wishlist"
          fetchPage={query}
          getKey={rowKey}
          renderItem={renderItem}
          revision={listRevision + restored}
          estimateSize={isDesktop ? 132 : 168}
          gridMinWidth={168}
          empty={empty}
          loading={<Skeleton count={4} label="Loading your wishlist" />}
          error={(retry) => (
            <ErrorCard
              title="We couldn't load your wishlist."
              actions={
                <Button variant="primary" size="sm" onClick={retry}>
                  Try again
                </Button>
              }
            >
              Your list is safe. Try again in a moment.
            </ErrorCard>
          )}
        />
      </div>
    </>
  );
}

/** Per-source strip: each retailer wishlist with its sync state and Sync now, then each imported list. */
function Sources({
  meta,
  job,
  sync,
  now,
}: {
  meta: Meta | null;
  job: JobSnapshot | null;
  sync: ReturnType<typeof useSync>;
  now: number;
}) {
  const fadeRef = useScrollFade<HTMLElement>();
  const readiness = new Map((meta?.readiness ?? []).map((r) => [r.retailer, r]));
  const statuses = meta ? wishlistSources(meta.statuses, readiness) : [];
  if (!meta || (statuses.length === 0 && meta.exports.length === 0)) return null;
  const syncing = statuses.some((s) => {
    const lane = laneOf(job, s.retailer);
    return lane?.phase === "wishlist" || lane?.phase === "library";
  });
  const canSync = statuses.some((s) => blockerOf(readiness.get(s.retailer)) === null);
  return (
    <div className={styles.sourcesWrap}>
      <section aria-label="Sources and sync" className={`${styles.scrollRow} ${styles.sources}`} ref={fadeRef}>
        {statuses.map((s) => {
          const rd = readiness.get(s.retailer);
          const lane = laneOf(job, s.retailer);
          const status = sourceStatus("wishlist", s, rd, lane, now);
          const title = sourceLabel(s.retailer, "wishlist");
          const blocker = blockerOf(rd);
          let action;
          if (lane && sync.canCancel) {
            action = (
              <Button size="sm" variant="ghost" onClick={sync.cancel}>
                Cancel
              </Button>
            );
          } else if (blocker === "expired") {
            action = (
              <ConnectLink primary label={`Reconnect ${title}`} connect={RETAILER_PROVIDER[s.retailer]}>
                Reconnect
              </ConnectLink>
            );
          } else if (blocker === "not_connected" || blocker === "anonymous") {
            action = (
              <ConnectLink label={`Sign in for ${title}`} connect={RETAILER_PROVIDER[s.retailer]}>
                Sign in
              </ConnectLink>
            );
          } else if (blocker === null) {
            action = <SyncNowButton sync={sync} />;
          }
          return (
            <SourceCard
              key={s.retailer}
              title={title}
              status={status}
              note={s.retailer === "chirp" ? CHIRP_NOTE : undefined}
              action={action}
            />
          );
        })}
        {meta.exports.map((e) => (
          <SourceCard
            key={e.id}
            title={e.displayName}
            titleNote={`· ${formatCount(e.toReadRows)}`}
            status={{ tone: "idle", text: `Imported ${shortDate(e.importedAt, meta.region, now)}` }}
            action={
              <Link to={`/settings/lists/${e.id}`} className={styles.textLink} aria-label={`Update ${e.displayName}`}>
                Update
              </Link>
            }
          />
        ))}
      </section>
      {canSync && (
        <p className={styles.syncNote} aria-hidden="true">
          {SYNC_NOTE}
        </p>
      )}
      <span className="visually-hidden" aria-live="polite">
        {syncing ? "Syncing your wishlists" : ""}
      </span>
    </div>
  );
}
