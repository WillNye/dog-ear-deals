import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NavigationType, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { CURRENCY_DIGITS, REGION_CURRENCY, RETAILER_LABEL } from "../../../core";
import type { BookKey, ConcreteFormat, DealCard, DealsPage, RegionCode, RunGate, Settings, TbrTotals } from "../../../engine/api";
import {
  BookCollection,
  Button,
  encodeBookKey,
  ErrorCard,
  FilterMenu,
  formatCount,
  formatMoney,
  SearchField,
  Segmented,
  Skeleton,
  useAppNavigationType,
  useCollectionParams,
  useIsDesktop,
  useNow,
  useOpenBook,
  useToast,
  type PageRequest,
  type RenderMode,
} from "../../components";
// Read-only: whether the phone list will restore a snapshot on this mount (the barrel only exports clearing).
import { readSnapshot } from "../../components/collection/collectionCache";
import { useEngineRefresh } from "../../engine/events";
import { useEngine } from "../../engine/provider";
import { PageHeader } from "../../shell/PageHeader";
// The cards come from their own modules, so Deals doesn't pull all of setup into the main bundle.
import { InstallNudgeCard } from "../onboarding/InstallNudge";
import { SetupChecklistCard } from "../onboarding/SetupChecklist";
import { CheckForDeals } from "./CheckForDeals";
import { DealItem, MutedRow } from "./DealItem";
import { DealSheet } from "./DealSheet";
import { DealsEmpty } from "./DealsEmpty";
import styles from "./DealsScreen.module.css";
import { createDealsSource, dealsCacheKey } from "./dealsSource";
import { dealId, foundInRun, parseDealId } from "./format";
import { DEAL_TOPICS, DEALS_REFRESH_MS, isJustNow, useJustNow } from "./liveDeals";
import {
  CLEAR_FILTERS,
  DEAL_PARAM,
  filtersKey,
  maxPriceSteps,
  parseFilters,
  toDealsQuery,
  type DealMode,
} from "./params";
import { RunWarnings } from "./RunWarnings";
import { SortMenu } from "./SortMenu";
import { useAsync } from "./useAsync";
import { useStartCheck } from "../../engine/checks";

/** Phone: items per fetch (BookCollection's default). */
const PHONE_PAGE = 48;
const SEARCH_DEBOUNCE_MS = 250;

interface ScreenContext {
  settings: Settings;
  gate: RunGate;
  totals: TbrTotals;
}

interface Counts {
  latest: DealsPage;
  all: DealsPage;
}

interface DealSheetState {
  /** Set when this screen pushed the history entry, so closing goes Back instead of adding another entry. */
  dealSheet?: boolean;
}

/**
 * Deals (`/#/deals`): "New in last check" and "All active", with search, filters and sort in the URL. Phones get
 * an infinite list and a floating Check for deals; desktop gets a paginated grid. Tapping a deal opens its sheet.
 */
export function DealsScreen() {
  const engine = useEngine();
  const isDesktop = useIsDesktop();
  const location = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const startCheck = useStartCheck();
  const openBookSheet = useOpenBook();
  const { searchParams, setFilters } = useCollectionParams("grid");
  const [, setSearchParams] = useSearchParams();
  const fk = filtersKey(searchParams);
  const filters = useMemo(() => parseFilters(new URLSearchParams(fk)), [fk]);
  const justNow = useJustNow(engine);
  const now = useNow(30_000);

  // ---- live updates ------------------------------------------------------------------------------------------------
  // The revision goes to BookCollection, which re-reads what is on screen in place (same page on desktop, same
  // scroll position on a phone). A check's end bumps it too: "New in last check" and the gate change then.
  const liveRev = useEngineRefresh(DEAL_TOPICS, { jobEnd: true, throttleMs: DEALS_REFRESH_MS });
  // Coming Back to a phone list restores its rows from a snapshot; re-read them once, in place, right after mount, so a
  // change made while Deals wasn't on screen shows. (A fresh visit fetches anyway, and desktop always fetches.)
  const navType = useAppNavigationType();
  const [revalidate] = useState(
    () => !isDesktop && navType === NavigationType.Pop && readSnapshot(`${location.pathname}?${fk}`) !== undefined,
  );
  const [mountBump, setMountBump] = useState(0);
  useEffect(() => {
    if (!revalidate) return;
    const t = setTimeout(() => setMountBump(1), 0);
    return () => clearTimeout(t);
  }, [revalidate]);
  const rev = liveRev + mountBump;
  // This visit's own cache: nothing from an earlier visit is ever served.
  const source = useMemo(() => createDealsSource(engine), [engine]);

  // ---- data ----------------------------------------------------------------------------------------------------------
  const ctx = useAsync<ScreenContext>(
    () =>
      Promise.all([engine.getSettings(), engine.getRunGate(), engine.tbrTotals()]).then(([settings, gate, totals]) => ({
        settings,
        gate,
        totals,
      })),
    `ctx#${rev}`,
  );
  const counts = useAsync<Counts>(
    () =>
      Promise.all(
        (["latest", "all"] as const).map((m) =>
          source.load(toDealsQuery(filters, { offset: 0, limit: 1 }, m), dealsCacheKey(fk, rev, m, 0, 1)),
        ),
      ).then(([latest, all]) => ({ latest, all })),
    `${fk}#${rev}`,
  );
  const region: RegionCode = ctx.data?.settings.region ?? "us";
  const gate = ctx.data?.gate ?? null;
  const current = counts.data?.[filters.mode];

  // What the list's own first page said: why it's empty, and which run is "the last check". The counts can lag a
  // filter change (they keep the old answer while loading), so the empty state reads the list's page instead.
  const listKey = `${fk}|${filters.mode}`;
  const [listInfo, setListInfo] = useState<{ key: string; empty: DealsPage["empty"]; latestRunId: number | null } | null>(null);
  const fetchPage = useCallback(
    ({ offset, limit }: PageRequest) =>
      source.load(toDealsQuery(filters, { offset, limit }), dealsCacheKey(fk, rev, filters.mode, offset, limit)).then((p) => {
        if (offset === 0) setListInfo({ key: `${fk}|${filters.mode}`, empty: p.empty, latestRunId: p.latestRunId });
        return { items: p.items, total: p.total };
      }),
    [source, filters, fk, rev],
  );
  const info = listInfo?.key === listKey ? listInfo : null;
  const latestRunId = info?.latestRunId ?? counts.data?.all.latestRunId ?? null;
  const emptyReason = info ? info.empty : null;

  // ---- search (debounced into the URL) --------------------------------------------------------------------------------
  const [query, setQuery] = useState(filters.q);
  const [urlQuery, setUrlQuery] = useState(filters.q);
  if (urlQuery !== filters.q) {
    // The URL changed under us (Back, Clear filters): follow it.
    setUrlQuery(filters.q);
    setQuery(filters.q);
  }
  useEffect(() => {
    if (query === filters.q) return;
    const t = setTimeout(() => setFilters({ q: query.trim() ? query : null }, { replace: true }), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query, filters.q, setFilters]);

  // ---- mute -------------------------------------------------------------------------------------------------------------
  const [mutedBooks, setMutedBooks] = useState<ReadonlySet<string>>(() => new Set());
  const markMuted = (key: string, on: boolean) =>
    setMutedBooks((s) => {
      const next = new Set(s);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const unmute = (book: BookKey, announce = false) => {
    markMuted(encodeBookKey(book), false);
    engine.setMuted(book, false).then(
      () => {
        if (announce) toast.show({ message: `Unmuted “${book.title}”. Its deals will show here again.` });
      },
      () => toast.show({ message: "We couldn’t unmute that book. Try again in a moment.", tone: "warn" }),
    );
  };
  const mute = (book: BookKey) => {
    const key = encodeBookKey(book);
    markMuted(key, true);
    engine.setMuted(book, true).then(
      () =>
        toast.show({
          message: `Muted “${book.title}”. Its deals won’t show here.`,
          action: { label: "Undo", onAction: () => unmute(book) },
        }),
      () => {
        markMuted(key, false);
        toast.show({ message: "We couldn’t mute that book. Try again in a moment.", tone: "warn" });
      },
    );
  };

  // ---- the deal sheet (?deal=) ----------------------------------------------------------------------------------------
  const openDeal = (card: DealCard) => {
    const next = new URLSearchParams(searchParams);
    next.set(DEAL_PARAM, dealId(card));
    setSearchParams(next, { state: { dealSheet: true } satisfies DealSheetState });
  };
  const closeDeal = () => {
    if ((location.state as DealSheetState | null)?.dealSheet) navigate(-1);
    else
      setSearchParams(
        (p) => {
          const next = new URLSearchParams(p);
          next.delete(DEAL_PARAM);
          return next;
        },
        { replace: true },
      );
  };
  const dealParam = searchParams.get(DEAL_PARAM);
  const dealRef = parseDealId(dealParam);
  const sheetCard = dealParam ? source.findCard(dealParam) : undefined;
  // Book details replaces the deal sheet: close it first (Back, or dropping the param), then open the book over the
  // plain list, so Back from the book lands on Deals rather than under two sheets.
  // The book opens on the deal's format.
  const pendingBook = useRef<{ key: string; format: ConcreteFormat } | null>(null);
  const openBook = () => {
    if (!dealRef) return;
    pendingBook.current = { key: encodeBookKey(dealRef), format: dealRef.format };
    closeDeal();
  };
  useEffect(() => {
    const book = pendingBook.current;
    if (dealParam || !book) return;
    pendingBook.current = null;
    openBookSheet(book.key, book.format);
  }, [dealParam, openBookSheet]);

  // ---- items ------------------------------------------------------------------------------------------------------------
  // "New" = found by the last check: the contract's Latest is non-heartbeat rows with that run's id.
  const isNewCard = (card: DealCard) =>
    filters.mode === "latest" || foundInRun([card.best, ...card.others], latestRunId);
  const renderItem = (card: DealCard, mode: RenderMode) => {
    const id = dealId(card);
    if (mutedBooks.has(encodeBookKey(card))) return <MutedRow title={card.title} onUndo={() => unmute(card)} />;
    return (
      <DealItem
        id={id}
        card={card}
        mode={mode}
        region={region}
        isNew={isNewCard(card)}
        justNow={isJustNow(justNow, id, now)}
        desktop={isDesktop}
        onOpen={() => openDeal(card)}
        onMute={() => mute(card)}
      />
    );
  };

  // ---- filter menus -----------------------------------------------------------------------------------------------------
  const facets = current?.facets;
  const retailerOptions = [...new Set([...(facets?.retailers ?? []), ...filters.retailers])].map((r) => ({
    value: r,
    label: RETAILER_LABEL[r],
  }));
  const formatOptions = [
    { value: "", label: "Any format" },
    { value: "audiobook", label: "Audiobook" },
    { value: "ebook", label: "Ebook" },
  ];
  const customTypes = [...new Set([...(facets?.customDealTypes ?? []), ...(filters.type.startsWith("custom:") ? [filters.type.slice(7)] : [])])];
  const typeOptions = [
    { value: "", label: "Any deal" },
    { value: "regular", label: "Price drops" },
    ...customTypes.map((t) => ({ value: `custom:${t}`, label: t })),
  ];
  const criteriaMax = ctx.data?.settings.criteria.maxPrice;
  const currency = REGION_CURRENCY[region];
  const maxSteps = criteriaMax ? maxPriceSteps(criteriaMax.amount, CURRENCY_DIGITS[criteriaMax.currency] ?? 2) : [];
  if (filters.max !== null && !maxSteps.includes(filters.max)) maxSteps.push(filters.max);
  const maxOptions = [
    { value: "", label: "Any price" },
    ...maxSteps.sort((a, b) => a - b).map((v) => ({ value: String(v), label: `Under ${formatMoney({ amount: v, currency }, region)}` })),
  ];
  const filterMenus = (
    <>
      <FilterMenu
        label="Format"
        options={formatOptions}
        value={filters.format ?? ""}
        onValueChange={(v) => setFilters({ format: v || null })}
      />
      <FilterMenu
        multiple
        label="Retailer"
        options={retailerOptions}
        value={filters.retailers}
        onValueChange={(v) => setFilters({ retailer: v })}
      />
      <FilterMenu label="Deal type" options={typeOptions} value={filters.type} onValueChange={(v) => setFilters({ type: v || null })} />
      <FilterMenu
        label="Max price"
        options={maxOptions}
        value={filters.max === null ? "" : String(filters.max)}
        onValueChange={(v) => setFilters({ max: v || null })}
      />
    </>
  );

  // ---- slots ------------------------------------------------------------------------------------------------------------
  const setMode = (m: DealMode) => setFilters({ mode: m === "latest" ? null : m });
  const clearFilters = () => {
    setQuery("");
    setFilters(CLEAR_FILTERS);
  };
  const empty = (
    <DealsEmpty
      reason={emptyReason}
      mode={filters.mode}
      allCount={counts.data?.all.total ?? 0}
      tbr={ctx.data?.totals.tbr ?? null}
      gate={gate}
      now={now}
      onClearFilters={clearFilters}
      onShowAll={() => setMode("all")}
      onCheck={() => void startCheck()}
    />
  );
  const loading = <Skeleton count={isDesktop ? 6 : 4} label="Loading deals" className={isDesktop ? styles.skeletonGrid : undefined} />;
  const error = (retry: () => void) => (
    <ErrorCard
      title="We couldn’t load your deals."
      actions={
        <Button variant="primary" size="sm" onClick={retry}>
          Try again
        </Button>
      }
    >
      Your books and prices are safe. Try again in a moment.
    </ErrorCard>
  );

  // Counts show only once the list itself has loaded: a number beside "We couldn't load your deals" (or a skeleton)
  // would contradict it.
  const listLoaded = info !== null;
  const count = listLoaded ? current?.total : undefined;
  const modeOptions = [
    { value: "latest" as const, label: "New in last check", count: (listLoaded && counts.data?.latest.total) || undefined },
    { value: "all" as const, label: "All active", count: (listLoaded && counts.data?.all.total) || undefined },
  ];
  const segmented = (
    <Segmented<DealMode> label="Show deals" options={modeOptions} value={filters.mode} onValueChange={setMode} className={styles.modes} />
  );
  // The checklist decides for itself (it hides once setup is finished, after a successful check, or when hidden).
  // The install nudge waits until setup is done, so the two never stack.
  const setupDone = ctx.data !== undefined && (ctx.data.settings.onboarding.status === "finished" || gate?.lastSucceededAt != null);
  // With no TBR there is nothing to search or filter; with no TBR or no check yet the empty state carries the action,
  // so the floating button would only cover it.
  const noTbr = emptyReason === "no_tbr";
  const showFab = !isDesktop && !noTbr && emptyReason !== "no_check_yet" && gate?.state !== "nothing_to_check";

  if (ctx.error !== undefined && !ctx.data) {
    return (
      <>
        <PageHeader title="Deals" />
        <ErrorCard
          title="We couldn’t open your deals."
          actions={
            <Button variant="primary" size="sm" onClick={ctx.retry}>
              Try again
            </Button>
          }
        >
          Your books and prices are safe. Try again in a moment.
        </ErrorCard>
      </>
    );
  }

  return (
    <div className={styles.screen}>
      <PageHeader
        title="Deals"
        count={isDesktop && count ? count : undefined}
        countLabel={count === 1 ? "1 deal" : `${formatCount(count ?? 0)} deals`}
        lede={
          isDesktop ? (
            <>
              Deals on your TBR. <b>Nothing else.</b>
            </>
          ) : undefined
        }
        actions={
          <div className={styles.headActions}>
            {segmented}
            {isDesktop && <CheckForDeals variant="button" />}
          </div>
        }
      />

      <SetupChecklistCard className={styles.setup} />

      {noTbr ? null : isDesktop ? (
        <div className={styles.toolbar}>
          <SearchField value={query} onValueChange={setQuery} placeholder="Search title or author" className={styles.search} />
          {filterMenus}
          <SortMenu variant="chip" value={filters.sort} onValueChange={(v) => setFilters({ sort: v === "discount" ? null : v })} className={styles.sort} />
        </div>
      ) : (
        <>
          <div className={styles.searchRow}>
            <SearchField value={query} onValueChange={setQuery} placeholder="Search your deals" className={styles.search} />
            <SortMenu variant="icon" value={filters.sort} onValueChange={(v) => setFilters({ sort: v === "discount" ? null : v })} />
          </div>
          <div className={styles.chips} role="group" aria-label="Filters">
            {filterMenus}
          </div>
        </>
      )}

      {setupDone && <InstallNudgeCard className={styles.nudge} />}
      <RunWarnings gate={gate} />

      {ctx.data ? (
        <BookCollection<DealCard>
          label={filters.mode === "latest" ? "New in last check" : "All active deals"}
          queryKey={fk}
          revision={rev}
          fetchPage={fetchPage}
          getKey={dealId}
          renderItem={renderItem}
          defaultView="grid"
          gridMinWidth={320}
          phonePageSize={PHONE_PAGE}
          estimateSize={196}
          empty={empty}
          loading={loading}
          error={error}
        />
      ) : (
        loading
      )}

      {showFab && <CheckForDeals variant="fab" />}

      {dealRef && (
        <DealSheet
          key={dealParam}
          deal={dealRef}
          card={sheetCard}
          region={region}
          rev={rev}
          now={now}
          isNew={sheetCard ? isNewCard(sheetCard) : undefined}
          latestRunId={latestRunId}
          justNow={isJustNow(justNow, dealParam ?? "", now)}
          onUnmute={(book) => unmute(book, true)}
          onClose={closeDeal}
          onMute={(book) => {
            closeDeal();
            mute(book);
          }}
          onOpenBook={openBook}
        />
      )}
    </div>
  );
}
