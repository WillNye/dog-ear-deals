import { ArrowUpDown, BookOpen, CircleHelp, Headphones, LibraryBig } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RETAILERS, RETAILER_FORMAT, RETAILER_LABEL } from "../../../core";
import type {
  JobSnapshot, LibraryQuery, LibraryRetailerSummary, OwnedBook, RetailerCode, RetailerReadiness,
} from "../../../engine/api";
import {
  BookCard, Button, Card, EmptyState, ErrorCard, FilterMenu, SearchField, Segmented, Skeleton, cx,
  encodeBookKey, useCollectionParams, useIsDesktop, type RenderMode,
} from "../../components";
import { useEngineRefresh } from "../../engine/events";
import { useEngine } from "../../engine/provider";
import { PageHeader } from "../../shell/PageHeader";
import styles from "./books.module.css";
import { books, callNumber, formatCount, shortDate } from "./format";
import { LiveCollection } from "./LiveCollection";
import { ConnectLink, SourceCard, SyncNowButton, type SourceStatus } from "./SourceCard";
import { blockerOf, sourceLabel, sourceStatus } from "./status";
import { ask, useNow, useRunningJob } from "./useEngineFeed";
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
  const { searchParams, setFilters, filterKey } = useCollectionParams();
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
  const now = useNow();

  const [total, setTotal] = useState<number | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [metaFailed, setMetaFailed] = useState(false);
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
  }, [engine, metaRevision]);

  // Phone: the store tabs scroll sideways; keep the selected one in view (a link straight to ?store=chirp).
  const tabsRef = useRef<HTMLDivElement>(null);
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
          format={b.format}
          badges={
            <span className={styles.cn} aria-label={`Shelf ${cn.shelf} ${cn.mark}`}>
              <b>{cn.shelf}</b>
              {cn.mark}
            </span>
          }
          meta={
            <span className={styles.ownedMeta}>
              Added {shortDate(b.firstSeen, now)}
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
    [store, now],
  );

  const storeOptions = [
    { value: "all", label: "All", count: meta ? allCount : undefined },
    ...stores.map((s) => ({
      value: s.retailer,
      label: RETAILER_LABEL[s.retailer],
      // Ownership unknown (anonymous) or never synced: no count to show.
      count:
        blockerOf(readiness.get(s.retailer)) === "anonymous" || (s.count === 0 && s.sync.lastOkAt === null)
          ? undefined
          : s.count,
    })),
  ];
  if (store && !storeOptions.some((o) => o.value === store)) {
    storeOptions.push({ value: store, label: RETAILER_LABEL[store], count: undefined });
  }

  const empty = libraryEmpty({
    store,
    selected,
    readiness: store ? readiness.get(store) : undefined,
    hasStores: stores.length > 0,
    q,
    clearSearch: () => setFilters({ q: null }),
    sync,
  });

  return (
    <>
      <PageHeader title="Library" />

      {meta && stores.length > 0 && (
        <div className={cx(styles.scrollRow, styles.storeTabs)} ref={tabsRef}>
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
          job={job}
          sync={sync}
          now={now}
        />
      )}
      {metaFailed && !meta && (
        <ErrorCard title="We couldn't read your stores.">Your books are safe. Try again in a moment.</ErrorCard>
      )}

      <div className={cx(styles.toolbar, styles.toolbarInline)}>
        <SearchField
          className={styles.search}
          value={text}
          onValueChange={setText}
          placeholder={(() => {
            const n = selected ? selected.count : meta ? allCount : 0;
            return n > 0 ? `Search ${books(n)}` : "Search your library";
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
          {total !== null && <em>{books(total)}</em>}
        </h2>
      )}

      <div className={isDesktop ? styles.collection : undefined}>
        <LiveCollection<OwnedBook>
          label={selected ? `Owned on ${RETAILER_LABEL[selected.retailer]}` : "Owned books"}
          query={query}
          getKey={ownedKey}
          renderItem={renderItem}
          filterKey={filterKey}
          rev={listRevision}
          changedText="Your library changed."
          onTotal={setTotal}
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

/** The count card: "1,240 books · Owned on Audible · Last synced 2h ago · Sync now", or what stands in the way. */
function Summary({
  store,
  selected,
  stores,
  readiness,
  allCount,
  job,
  sync,
  now,
}: {
  store: RetailerCode | null;
  selected: LibraryRetailerSummary | null;
  stores: LibraryRetailerSummary[];
  readiness: ReadonlyMap<RetailerCode, RetailerReadiness>;
  allCount: number;
  job: JobSnapshot | null;
  sync: ReturnType<typeof useSync>;
  now: number;
}) {
  const syncAction = (label: string) =>
    job ? (
      sync.canCancel ? (
        <Button size="sm" variant="ghost" onClick={sync.cancel}>
          Cancel
        </Button>
      ) : null
    ) : (
      <SyncNowButton onClick={sync.start} disabled={sync.busy} label={`Sync now: ${label}`} />
    );

  if (!store) {
    const syncing = stores.some((s) => laneOf(job, s.retailer));
    return (
      <div className={styles.lcountWrap}>
        <Card className={styles.lcount}>
          <div className={styles.lcountN}>
            <b>{books(allCount)}</b>
            <span>
              Owned across {stores.length} {stores.length === 1 ? "store" : "stores"}
            </span>
          </div>
          <div className={styles.lcountAction}>{syncAction("every library")}</div>
        </Card>
        <section aria-label="Last synced" className={styles.perStore}>
          {stores.map((s) => {
            const rd = readiness.get(s.retailer);
            const blocker = blockerOf(rd);
            const label = sourceLabel(s.retailer, "library");
            const status = sourceStatus("library", s.sync, rd, laneOf(job, s.retailer), now);
            return (
              <SourceCard
                key={s.retailer}
                icon={storeIcon(s.retailer)}
                title={label}
                titleNote={blocker === "anonymous" || (s.count === 0 && !s.sync.lastOkAt) ? undefined : `· ${formatCount(s.count)}`}
                status={status}
                note={blocker === "anonymous" ? UNKNOWN_NOTE : undefined}
                action={blockerAction(blocker, label)}
              />
            );
          })}
        </section>
        {syncing && <span className="visually-hidden" aria-live="polite">Syncing your libraries</span>}
      </div>
    );
  }

  const r = store;
  const rd = readiness.get(r);
  const blocker = blockerOf(rd);
  const label = RETAILER_LABEL[r];
  const lane = laneOf(job, r);
  const status: SourceStatus = sourceStatus("library", selected?.sync, rd, lane, now);
  const count = selected?.count ?? 0;

  let big: string;
  let sub: string;
  let word = true; // a state, not a count: set smaller
  if (lane && lane.phase === "library") {
    big = "Syncing…";
    sub = `Reading your ${label} library`;
  } else if (blocker === "anonymous") {
    big = "Ownership unknown";
    sub = UNKNOWN_NOTE;
  } else if (count === 0 && !selected?.sync.lastOkAt) {
    big = "Not synced yet";
    sub = `Owned on ${label}`;
  } else {
    big = books(count);
    sub = `Owned on ${label}`;
    word = false;
  }

  return (
    <div className={styles.lcountWrap}>
      <Card className={styles.lcount}>
        <div className={cx(styles.lcountN, word && styles.lcountWord)}>
          <b>{big}</b>
          <span>{sub}</span>
          {blocker !== "anonymous" && (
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
        <div className={styles.lcountAction}>
          {blocker ? blockerAction(blocker, `${label} library`) : syncAction(`${label} library`)}
        </div>
      </Card>
    </div>
  );
}

function blockerAction(blocker: ReturnType<typeof blockerOf>, label: string): ReactNode {
  if (blocker === "expired") {
    return (
      <ConnectLink primary label={`Reconnect ${label}`}>
        Reconnect
      </ConnectLink>
    );
  }
  if (blocker === "anonymous" || blocker === "not_connected") {
    return <ConnectLink label={`Sign in for ${label}`}>Sign in</ConnectLink>;
  }
  return null;
}

function libraryEmpty({
  store,
  selected,
  readiness,
  hasStores,
  q,
  clearSearch,
  sync,
}: {
  store: RetailerCode | null;
  selected: LibraryRetailerSummary | null;
  readiness: RetailerReadiness | undefined;
  hasStores: boolean;
  q: string;
  clearSearch: () => void;
  sync: ReturnType<typeof useSync>;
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
  const blocker = blockerOf(readiness);
  if (store && blocker === "anonymous") {
    return (
      <EmptyState
        art={<CircleHelp aria-hidden="true" className={styles.emptyIcon} />}
        title="Ownership unknown"
        actions={<ConnectLink primary>Sign in to Chirp</ConnectLink>}
      >
        {UNKNOWN_NOTE}. Sign in and we'll skip deals on books you already have.
      </EmptyState>
    );
  }
  if (store && blocker === "expired") {
    return (
      <EmptyState title="Sign-in expired." actions={<ConnectLink primary>Reconnect</ConnectLink>}>
        Reconnect {RETAILER_LABEL[store]} and we'll read your library on the next sync.
      </EmptyState>
    );
  }
  if (store && selected && !selected.sync.lastOkAt) {
    return (
      <EmptyState
        title="Not synced yet."
        actions={<SyncNowButton onClick={sync.start} disabled={sync.busy} />}
      >
        We haven't read your {RETAILER_LABEL[store]} library yet. Sync now to bring it in. No price check, and no wait.
      </EmptyState>
    );
  }
  if (store) {
    return <EmptyState title={`Nothing owned on ${RETAILER_LABEL[store]} yet.`}>Books you buy there show up after the next sync.</EmptyState>;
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
  return (
    <EmptyState title="No owned books yet." actions={<SyncNowButton onClick={sync.start} disabled={sync.busy} />}>
      Sync now to read your libraries. No price check, and no wait.
    </EmptyState>
  );
}
