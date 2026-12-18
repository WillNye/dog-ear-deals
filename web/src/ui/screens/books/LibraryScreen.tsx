import { ArrowUpDown, BookOpen, Headphones, LibraryBig } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { RETAILER_FORMAT, RETAILER_LABEL, RETAILER_PROVIDER, type ConcreteFormat } from "../../../core";
import type {
  JobSnapshot, LibraryQuery, LibraryRetailerSummary, OwnedBook, ProviderCode, RetailerCode, RetailerReadiness,
} from "../../../engine/api";
import {
  BookCard, BookCollection, Button, Card, EmptyState, ErrorCard, FilterMenu, SearchField, Skeleton, cx,
  encodeBookKey, formatCount, plural, shortDate, useCollectionParams, useIsDesktop, type RenderMode, useNow,
} from "../../components";
import { ask, useEngineRefresh } from "../../engine/events";
import { useEngine } from "../../engine/provider";
import { useRegion } from "../../engine/region";
import { PageHeader } from "../../shell/PageHeader";
import styles from "./books.module.css";
import { callNumber } from "./format";
import { ConnectLink, SourceCard, SyncNowButton } from "./SourceCard";
import { blockerOf, sourceStatus, type Blocker } from "./status";
import { useRunningJob } from "./useEngineFeed";
import { useRestoredRefresh } from "./useRestoredRefresh";
import { useSearchText } from "./useSearchText";
import { laneOf, useSync } from "./useSync";

type Sort = "recent" | "title" | "author" | "store";
const SORTS: { value: Sort; label: string; query: Pick<LibraryQuery, "sort" | "dir"> }[] = [
  { value: "recent", label: "Recently added", query: { sort: "lastSeen", dir: "desc" } },
  { value: "title", label: "Title A–Z", query: { sort: "title", dir: "asc" } },
  { value: "author", label: "Author A–Z", query: { sort: "author", dir: "asc" } },
  { value: "store", label: "Store", query: { sort: "retailer", dir: "asc" } },
];

const FORMATS = [
  { value: "any", label: "All formats" },
  { value: "audiobook", label: "Audiobook" },
  { value: "ebook", label: "Ebook" },
];

const LIST_TOPICS = ["library", "settings"] as const;
const META_TOPICS = ["library", "settings", "connections"] as const;

/** Anonymous Chirp: we price it without a sign-in, so we can't see what you own there. */
const UNKNOWN_NOTE = "We can't see what you already own on Chirp";

interface Meta {
  summary: LibraryRetailerSummary[];
  readiness: RetailerReadiness[];
}

function parseFormat(v: string | null): ConcreteFormat | null {
  return v === "audiobook" || v === "ebook" ? v : null;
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
  const format = parseFormat(searchParams.get("format"));
  const sort = parseSort(searchParams.get("sort"));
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

  // The phone heading's count belongs to the list it was read for: a new format or search shows none until its own.
  const listKey = JSON.stringify([format, q, sort]);
  const [counted, setCounted] = useState<{ key: string; n: number } | null>(null);
  const onTotal = useCallback((n: number) => setCounted({ key: listKey, n }), [listKey]);
  const total = counted?.key === listKey ? counted.n : null;
  const restored = useRestoredRefresh(!isDesktop, `library:${listKey}`);

  const readiness = useMemo(() => new Map((meta?.readiness ?? []).map((r) => [r.retailer, r])), [meta]);
  // Stores worth a tab: tracked ones, and any with a stored copy.
  const stores = useMemo(() => (meta?.summary ?? []).filter((s) => s.tracked || s.count > 0), [meta]);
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
          formats: format ? [format] : undefined,
          ...sq,
          window: { offset, limit },
        }),
      );
      return { items: page.items, total: page.total };
    },
    [engine, q, format, sort],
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
              {" · "}
              <b>{RETAILER_LABEL[b.retailer]}</b>
            </span>
          }
        />
      );
    },
    [now, region],
  );

  // One polite announcement, mounted all the time so it isn't dropped between renders.
  const syncing = stores.some((s) => laneOf(job, s.retailer)?.phase === "library");
  const syncingText = syncing ? "Syncing your libraries" : "";

  const empty = libraryEmpty({
    format,
    readFrom: stores
      .filter((s) => s.tracked && RETAILER_FORMAT[s.retailer] === format)
      .map((s) => RETAILER_LABEL[s.retailer]),
    hasStores: stores.length > 0,
    q,
    clearFilters: () => setFilters({ q: null, format: null }),
  });

  return (
    <>
      <PageHeader title="Library" />
      <span className="visually-hidden" aria-live="polite">
        {syncingText}
      </span>

      {meta && stores.length > 0 && (
        <Summary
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
            const n = meta ? allCount : 0;
            return n > 0 ? `Search ${plural(n, "book")}` : "Search your library";
          })()}
          label="Search your library"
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
          <div className={styles.sortSlot}>
            <FilterMenu
              label="Sort"
              heading="Sort by"
              icon={<ArrowUpDown aria-hidden="true" />}
              options={SORTS}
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
          label="Owned books"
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
  stores,
  readiness,
  allCount,
  canSync,
  job,
  sync,
  now,
}: {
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
  format,
  readFrom,
  hasStores,
  q,
  clearFilters,
}: {
  format: ConcreteFormat | null;
  readFrom: string[];
  hasStores: boolean;
  q: string;
  clearFilters: () => void;
}): ReactNode {
  if (q || format) {
    return (
      <EmptyState
        title="No books match."
        actions={
          <Button size="sm" onClick={clearFilters}>
            Show all books
          </Button>
        }
      >
        {q
          ? `Nothing you own matches “${q}”.`
          : `No ${format}s in your library yet.${
              readFrom.length > 0
                ? ` We read your ${readFrom.join(", ")} ${readFrom.length === 1 ? "library" : "libraries"}; books you buy there show up after the next sync.`
                : " None of your stores sell them, or none are connected yet."
            }`}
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
  return <p className={styles.quietEmpty}>No owned books yet. Books you own show up here after a sync.</p>;
}
