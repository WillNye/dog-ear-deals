import { ArrowUpDown, BookOpen, Headphones, LibraryBig } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RETAILERS, RETAILER_FORMAT, RETAILER_LABEL, RETAILER_PROVIDER } from "../../../core";
import type {
  JobSnapshot, LibraryQuery, LibraryRetailerSummary, OwnedBook, ProviderCode, RetailerCode, RetailerReadiness,
} from "../../../engine/api";
import {
  BookCard, BookCollection, Button, Card, EmptyState, ErrorCard, FilterMenu, SearchField, Segmented, Skeleton, cx,
  encodeBookKey, formatCount, plural, shortDate, useCollectionParams, useIsDesktop, type RenderMode, useNow,
} from "../../components";
import { ask, useEngineRefresh } from "../../engine/events";
import { useEngine } from "../../engine/provider";
import { useRegion } from "../../engine/region";
import { PageHeader } from "../../shell/PageHeader";
import styles from "./books.module.css";
import { callNumber } from "./format";
import { ConnectLink, SourceCard, SyncNowButton, type SourceStatus } from "./SourceCard";
import { blockerOf, sourceStatus, type Blocker } from "./status";
import { useRunningJob } from "./useEngineFeed";
import { useRestoredRefresh } from "./useRestoredRefresh";
import { useScrollFade } from "./useScrollFade";
import { useSearchText } from "./useSearchText";
import { laneOf, useSync } from "./useSync";

type Sort = "recent" | "title" | "author" | "store";
const SORTS: { value: Sort; label: string; query: Pick<LibraryQuery, "sort" | "dir"> }[] = [
  { value: "recent", label: "Recently added", query: { sort: "lastSeen", dir: "desc" } },
  { value: "title", label: "Title A–Z", query: { sort: "title", dir: "asc" } },
  { value: "author", label: "Author A–Z", query: { sort: "author", dir: "asc" } },
  { value: "store", label: "Store", query: { sort: "retailer", dir: "asc" } },
];

const LIST_TOPICS = ["library", "settings"] as const;
const META_TOPICS = ["library", "settings", "connections"] as const;

/** Anonymous Chirp: we price it without a sign-in, so we can't see what you own there. */
const UNKNOWN_NOTE = "We can't see what you already own on Chirp";

interface Meta {
  summary: LibraryRetailerSummary[];
  readiness: RetailerReadiness[];
}

function parseStore(v: string | null): RetailerCode | null {
  return v && (RETAILERS as readonly string[]).includes(v) ? (v as RetailerCode) : null;
}
function parseSort(v: string | null): Sort {
  return v === "title" || v === "author" || v === "store" ? v : "recent";
}
function ownedKey(b: OwnedBook): string {
  return JSON.stringify([b.retailer, b.format, b.title, b.authors]);
}

/** Mounted at /library: the books you own, per store, read from what the last sync stored. */
export function LibraryScreen() {
  const engine = useEngine();
  const isDesktop = useIsDesktop();
  const { searchParams, setFilters } = useCollectionParams();
  const store = parseStore(searchParams.get("store"));
  const sortParam = parseSort(searchParams.get("sort"));
  // "Store" order only means something across stores.
  const sort = sortParam === "store" && store ? "recent" : sortParam;
  const q = searchParams.get("q") ?? "";
  const [text, setText] = useSearchText(q, (v) => setFilters({ q: v || null }, { replace: true }));

  // Refetch on data events and once more when a sync or check ends.
  const listRevision = useEngineRefresh(LIST_TOPICS, { jobEnd: true });
  const metaRevision = useEngineRefresh(META_TOPICS, { jobEnd: true });
  const job = useRunningJob();
  const sync = useSync(job);
  const now = useNow(60_000);
  const region = useRegion();

  const [meta, setMeta] = useState<Meta | null>(null);
  const [metaFailed, setMetaFailed] = useState(false);
  const [metaRetry, setMetaRetry] = useState(0);
  useEffect(() => {
    let live = true;
    Promise.all([
      ask(() => engine.librarySummary()),
      ask(() => engine.getRunGate()).then(
        (g) => g.retailers,
        () => [] as RetailerReadiness[],
      ),
    ]).then(
      ([summary, readiness]) => {
        if (!live) return;
        setMeta({ summary, readiness });
        setMetaFailed(false);
      },
      () => {
        if (live) setMetaFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [engine, metaRevision, metaRetry]);

  // The phone heading's count belongs to the list it was read for: a new store or search shows none until its own.
  const listKey = JSON.stringify([store, q, sort]);
  const [counted, setCounted] = useState<{ key: string; n: number } | null>(null);
  const onTotal = useCallback((n: number) => setCounted({ key: listKey, n }), [listKey]);
  const total = counted?.key === listKey ? counted.n : null;
  const restored = useRestoredRefresh(!isDesktop, `library:${listKey}`);

  // Phone: the store tabs scroll sideways; keep the selected one in view (a link straight to ?store=chirp).
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const fadeRef = useScrollFade<HTMLDivElement>();
  const setTabsRef = useCallback(
    (el: HTMLDivElement | null) => {
      tabsRef.current = el;
      fadeRef(el);
    },
    [fadeRef],
  );
  const hasMeta = meta !== null;
  useEffect(() => {
    const row = tabsRef.current;
    const on = row?.querySelector<HTMLElement>('[data-state="on"]');
    if (!row || !on) return;
    const left = on.offsetLeft - row.offsetLeft;
    if (left < row.scrollLeft || left + on.offsetWidth > row.scrollLeft + row.clientWidth) {
      row.scrollLeft = Math.max(0, left - 16);
    }
  }, [store, hasMeta]);

  const readiness = useMemo(() => new Map((meta?.readiness ?? []).map((r) => [r.retailer, r])), [meta]);
  // Stores worth a tab: tracked ones, and any with a stored copy.
  const stores = useMemo(() => (meta?.summary ?? []).filter((s) => s.tracked || s.count > 0), [meta]);
  const selected = store ? (meta?.summary.find((s) => s.retailer === store) ?? null) : null;
  const allCount = stores.reduce((n, s) => n + s.count, 0);
  const blockerFor = (s: LibraryRetailerSummary) => blockerOf(readiness.get(s.retailer), s.tracked);
  // Sync now only helps when a store can sync: an untracked or signed-out store isn't read.
  const canSync = stores.some((s) => blockerFor(s) === null);

  const query = useCallback(
    async ({ offset, limit }: { offset: number; limit: number }) => {
      const sq = SORTS.find((s) => s.value === sort)!.query;
      const page = await ask(() =>
        engine.library({
          search: q || undefined,
          retailers: store ? [store] : undefined,
          ...sq,
          window: { offset, limit },
        }),
      );
      return { items: page.items, total: page.total };
    },
    [engine, q, store, sort],
  );

  const renderItem = useCallback(
    (b: OwnedBook, mode: RenderMode) => {
      const cn = callNumber(RETAILER_LABEL[b.retailer], b.authors);
      return (
        <BookCard
          mode={mode}
          title={b.title}
          authors={b.authors}
          coverUrl={b.imageUrl}
          bookKey={encodeBookKey(b)}
          linkFormat={b.format}
          format={b.format}
          badges={
            <span className={styles.cn} aria-label={`Shelf ${cn.shelf} ${cn.mark}`}>
              <b>{cn.shelf}</b>
              {cn.mark}
            </span>
          }
          meta={
            <span className={styles.ownedMeta}>
              Added {shortDate(b.firstSeen, region, now)}
              {!store && (
                <>
                  {" · "}
                  <b>{RETAILER_LABEL[b.retailer]}</b>
                </>
              )}
            </span>
          }
        />
      );
    },
    [store, now, region],
  );

  const storeOptions = [
    { value: "all", label: "All", count: meta ? allCount : undefined },
    ...stores.map((s) => ({
      value: s.retailer,
      label: RETAILER_LABEL[s.retailer],
      // Ownership unknown (anonymous) or never synced: no count to show.
      count: hasNoCount(s, blockerFor(s)) ? undefined : s.count,
    })),
  ];
  if (store && !storeOptions.some((o) => o.value === store)) {
    storeOptions.push({ value: store, label: RETAILER_LABEL[store], count: undefined });
  }

  // One polite announcement for both views, mounted all the time so a change of store doesn't drop it.
  const syncing = store
    ? laneOf(job, store)?.phase === "library"
    : stores.some((s) => laneOf(job, s.retailer)?.phase === "library");
  const syncingText = syncing ? (store ? `Syncing your ${RETAILER_LABEL[store]} library` : "Syncing your libraries") : "";

  const empty = libraryEmpty({
    store,
    blocker: selected ? blockerFor(selected) : store ? blockerOf(readiness.get(store)) : null,
    neverSynced: !!selected && !selected.sync.lastOkAt,
    hasStores: stores.length > 0,
    q,
    clearSearch: () => setFilters({ q: null }),
  });

  return (
    <>
      <PageHeader title="Library" />
      <span className="visually-hidden" aria-live="polite">
        {syncingText}
      </span>

      {meta && stores.length > 0 && (
        <div className={cx(styles.scrollRow, styles.storeTabs)} ref={setTabsRef}>
          <Segmented
            label="Store"
            value={store ?? "all"}
            onValueChange={(v) => setFilters({ store: v === "all" ? null : v })}
            options={storeOptions}
          />
        </div>
      )}

      {meta && stores.length > 0 && (
        <Summary
          store={store}
          selected={selected}
          stores={stores}
          readiness={readiness}
          allCount={allCount}
          canSync={canSync}
          job={job}
          sync={sync}
          now={now}
        />
      )}
      {metaFailed && !meta && (
        <ErrorCard
          title="We couldn't read your stores."
          actions={
            <Button variant="primary" size="sm" onClick={() => setMetaRetry((n) => n + 1)}>
              Try again
            </Button>
          }
        >
          Your books are safe. Try again in a moment.
        </ErrorCard>
      )}

      <div className={cx(styles.toolbar, styles.toolbarInline)}>
        <SearchField
          className={styles.search}
          value={text}
          onValueChange={setText}
          placeholder={(() => {
            const n = selected ? selected.count : meta ? allCount : 0;
            return n > 0 ? `Search ${plural(n, "book")}` : "Search your library";
          })()}
          label="Search your library"
        />
        <div className={styles.filters}>
          <div className={styles.sortSlot}>
            <FilterMenu
              label="Sort"
              heading="Sort by"
              icon={<ArrowUpDown aria-hidden="true" />}
              options={store ? SORTS.filter((s) => s.value !== "store") : SORTS}
              value={sort}
              defaultValue="recent"
              onValueChange={(v) => setFilters({ sort: v === "recent" ? null : v })}
            />
          </div>
        </div>
      </div>

      {!isDesktop && total !== 0 && (
        <h2 className={styles.groupHead}>
          {SORTS.find((s) => s.value === sort)!.label}
          {total !== null && <em>{plural(total, "book")}</em>}
        </h2>
      )}

      <div className={isDesktop ? styles.collection : undefined}>
        <BookCollection<OwnedBook>
          label={selected ? `Owned on ${RETAILER_LABEL[selected.retailer]}` : "Owned books"}
          fetchPage={query}
          getKey={ownedKey}
          renderItem={renderItem}
          revision={listRevision + restored}
          onTotal={onTotal}
          estimateSize={isDesktop ? 132 : 128}
          gridMinWidth={160}
          empty={empty}
          loading={<Skeleton count={5} label="Loading your library" />}
          error={(retry) => (
            <ErrorCard
              title="We couldn't load your library."
              actions={
                <Button variant="primary" size="sm" onClick={retry}>
                  Try again
                </Button>
              }
            >
              Your books are safe. Try again in a moment.
            </ErrorCard>
          )}
        />
      </div>
    </>
  );
}

function storeIcon(r: RetailerCode): ReactNode {
  return RETAILER_FORMAT[r] === "audiobook" ? <Headphones /> : <BookOpen />;
}

/** Ownership unknown (anonymous) or never synced: there is no count to show, only a state. */
function hasNoCount(s: LibraryRetailerSummary, blocker: Blocker): boolean {
  return blocker === "anonymous" || (s.count === 0 && s.sync.lastOkAt === null);
}

/**
 * The count card: "1,240 books · Owned on Audible · Last synced 2h ago · Sync now", or the state that stands in the
 * way and its one action. The card is the only place a store's state and action show; the list's empty state below
 * stays a quiet line.
 */
function Summary({
  store,
  selected,
  stores,
  readiness,
  allCount,
  canSync,
  job,
  sync,
  now,
}: {
  store: RetailerCode | null;
  selected: LibraryRetailerSummary | null;
  stores: LibraryRetailerSummary[];
  readiness: ReadonlyMap<RetailerCode, RetailerReadiness>;
  allCount: number;
  canSync: boolean;
  job: JobSnapshot | null;
  sync: ReturnType<typeof useSync>;
  now: number;
}) {
  const syncAction = () =>
    job?.kind === "sync" && sync.canCancel ? (
      <Button size="sm" variant="ghost" onClick={sync.cancel}>
        Cancel
      </Button>
    ) : (
      <SyncNowButton sync={sync} />
    );

  if (!store) {
    return (
      <div className={styles.lcountWrap}>
        <Card className={styles.lcount}>
          <div className={styles.lcountN}>
            <b>{plural(allCount, "book")}</b>
            <span>
              Owned across {stores.length} {stores.length === 1 ? "store" : "stores"}
            </span>
          </div>
          {canSync && <div className={styles.lcountAction}>{syncAction()}</div>}
        </Card>
        <section aria-label="Last synced" className={styles.perStore}>
          {stores.map((s) => {
            const rd = readiness.get(s.retailer);
            const blocker = blockerOf(rd, s.tracked);
            // The section is all libraries: the store's name is enough ("Kobo audiobooks · 12").
            const label = RETAILER_LABEL[s.retailer];
            const status = sourceStatus("library", s.sync, rd, laneOf(job, s.retailer), now, s.tracked);
            return (
              <SourceCard
                key={s.retailer}
                icon={storeIcon(s.retailer)}
                title={label}
                titleNote={hasNoCount(s, blocker) ? undefined : `· ${formatCount(s.count)}`}
                status={status}
                note={blocker === "anonymous" ? UNKNOWN_NOTE : undefined}
                action={blockerAction(blocker, `${label} library`, RETAILER_PROVIDER[s.retailer])}
              />
            );
          })}
        </section>
      </div>
    );
  }

  const r = store;
  const rd = readiness.get(r);
  const blocker = blockerOf(rd, selected?.tracked);
  const label = RETAILER_LABEL[r];
  const lane = laneOf(job, r);
  const status: SourceStatus = sourceStatus("library", selected?.sync, rd, lane, now, selected?.tracked);
  const count = selected?.count ?? 0;

  let big: string;
  let sub: string;
  let word = true; // a state, not a count: set smaller
  let showStatus = blocker !== "anonymous";
  if (lane && lane.phase === "library") {
    big = "Syncing…";
    sub = `Reading your ${label} library`;
  } else if (blocker === "anonymous") {
    big = "Ownership unknown";
    sub = `${UNKNOWN_NOTE}. Sign in and we'll skip deals on books you already have.`;
  } else if (count === 0 && !selected?.sync.lastOkAt) {
    big = "Not synced yet";
    // "Never synced" under it would say it twice; a failed attempt or a sign-in problem still shows.
    if (status.text === "Never synced") showStatus = false;
    sub =
      blocker === "expired" || blocker === "not_connected"
        ? `Sign in to ${label} and we'll read your library on the next sync.`
        : blocker === "untracked"
          ? `${label} isn't one of your stores right now.`
          : `Sync now to read your ${label} library. No price check, and no wait.`;
  } else {
    big = plural(count, "book");
    sub = `Owned on ${label}`;
    word = false;
  }

  return (
    <div className={styles.lcountWrap}>
      <Card className={styles.lcount}>
        <div className={cx(styles.lcountN, word && styles.lcountWord)}>
          <b>{big}</b>
          <span>{sub}</span>
          {showStatus && (
            <span className={cx(styles.srcStatus, styles[`tone_${status.tone}`])}>
              {status.tone === "ok" && <i className={styles.dot} aria-hidden="true" />}
              {status.tone === "busy" && <i className={styles.spin} aria-hidden="true" />}
              <span className={styles.srcStatusText}>{status.text}</span>
            </span>
          )}
          {status.progress !== undefined && (
            <span className={cx(styles.prog, status.progress === null && styles.progIndet)} aria-hidden="true">
              <i style={status.progress === null ? undefined : { width: `${Math.round(status.progress * 100)}%` }} />
            </span>
          )}
        </div>
        <div className={styles.lcountAction}>{blocker ? blockerAction(blocker, `${label} library`, RETAILER_PROVIDER[r]) : syncAction()}</div>
      </Card>
    </div>
  );
}

function blockerAction(blocker: Blocker, label: string, provider: ProviderCode): ReactNode {
  if (blocker === "expired") {
    return (
      <ConnectLink primary label={`Reconnect ${label}`} connect={provider}>
        Reconnect
      </ConnectLink>
    );
  }
  if (blocker === "anonymous" || blocker === "not_connected") {
    return (
      <ConnectLink label={`Sign in for ${label}`} connect={provider}>
        Sign in
      </ConnectLink>
    );
  }
  if (blocker === "untracked") {
    return <ConnectLink label={`Manage ${label} in your stores`}>Manage</ConnectLink>;
  }
  return null;
}

/**
 * What the list says when it has no rows. A store's state and its action live in the count card above, so these are
 * quiet lines with no second button; only the no-stores and no-match cases (which have no card saying it) act.
 */
function libraryEmpty({
  store,
  blocker,
  neverSynced,
  hasStores,
  q,
  clearSearch,
}: {
  store: RetailerCode | null;
  blocker: Blocker;
  neverSynced: boolean;
  hasStores: boolean;
  q: string;
  clearSearch: () => void;
}): ReactNode {
  if (q) {
    return (
      <EmptyState
        title="No books match."
        actions={
          <Button size="sm" onClick={clearSearch}>
            Show all books
          </Button>
        }
      >
        Nothing you own matches “{q}”.
      </EmptyState>
    );
  }
  if (!hasStores) {
    return (
      <EmptyState
        art={<LibraryBig aria-hidden="true" className={styles.emptyIcon} />}
        title="No stores yet."
        actions={<ConnectLink primary>Connect a store</ConnectLink>}
      >
        Connect a store and we'll keep the books you own off your deals.
      </EmptyState>
    );
  }
  let line: string;
  if (store && (blocker || neverSynced)) {
    line = `Books you own on ${RETAILER_LABEL[store]} show up here once we can read your library.`;
  } else if (store) {
    line = `Nothing owned on ${RETAILER_LABEL[store]} yet. Books you buy there show up after the next sync.`;
  } else {
    line = "No owned books yet. Books you own show up here after a sync.";
  }
  return <p className={styles.quietEmpty}>{line}</p>;
}
