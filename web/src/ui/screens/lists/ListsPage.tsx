import { ChevronLeft, Lock, Plus, Upload } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import type { EngineApi, ExportRemovalPreview, ExportView, LibraryExportKind } from "../../../engine/api";
import {
  Button, Cover, cx, EmptyState, ErrorCard, formatCount, Skeleton, useIsDesktop, useToast, plural, useNow,
} from "../../components";
import { useEngine } from "../../engine/provider";
import { PageHeader } from "../../shell/PageHeader";
import { useEngineQuery } from "../runs/engineHooks";
import { AddListSheet } from "./AddListSheet";
import { READING_APPS, parseErrorText } from "../../components/readingApps";
import { EditListSheet } from "./EditListSheet";
import { addListFromFile } from "../../engine/imports";
import { AppMark, ListCard } from "./ListParts";
import styles from "./Lists.module.css";
import { removedMessage, RemoveListSheet } from "./RemoveListSheet";
import { Tally } from "./Tally";

export async function fetchLists(e: EngineApi) {
  const [lists, totals, first] = await Promise.all([
    e.listExports(),
    e.tbrTotals(),
    e.wishlist({ sort: "added", dir: "desc", window: { offset: 0, limit: 3 } }),
  ]);
  return { lists, totals, origins: first.origins, covers: first.items };
}
export type ListsData = Awaited<ReturnType<typeof fetchLists>>;
export const LIST_TOPICS = ["exports", "tbr", "wishlist"] as const;

type SheetState = { type: "add"; kind?: LibraryExportKind; n: number } | { type: "edit"; id: number } | { type: "remove"; id: number } | null;

/** The crumb back: to the Wishlist when we came from there, otherwise Settings. */
export function Crumb({ to, label }: { to: string; label: string }) {
  return (
    <Link to={to} className={styles.crumb}>
      <ChevronLeft aria-hidden="true" />
      {label}
    </Link>
  );
}

/** Arriving from a removed list's page: focus the heading, so keyboard and screen-reader users keep their place. */
function useFocusHeadingOnArrival(ready: boolean) {
  const state = useLocation().state as { focus?: string } | null;
  const done = useRef(false);
  const wanted = state?.focus === "heading";
  useEffect(() => {
    if (!wanted || !ready || done.current) return;
    done.current = true;
    const h = document.querySelector<HTMLElement>("main h1") ?? document.querySelector<HTMLElement>("h1");
    if (!h) return;
    h.tabIndex = -1;
    h.focus();
  }, [wanted, ready]);
}

function useCrumb() {
  const state = useLocation().state as { from?: string } | null;
  return state?.from === "wishlist" ? { to: "/wishlist", label: "Wishlist" } : { to: "/settings", label: "Settings" };
}

/** Hooks the add flow to a toast with Undo, and remembers the new card so it folds in. */
function useAddedToast(onFresh: (id: number) => void) {
  const engine = useEngine();
  const toast = useToast();
  return (list: ExportView) => {
    onFresh(list.id);
    toast.show({
      message: `Added ${list.displayName} · ${formatCount(list.toReadRows)} to-read`,
      action: { label: "Undo", onAction: () => void engine.removeExport(list.id).catch(() => {}) },
    });
  };
}

/** "Your lists": one card per tracked file, the TBR total, add / edit / remove, and a desktop drop zone. */
export function ListsPage() {
  const engine = useEngine();
  const toast = useToast();
  const desktop = useIsDesktop();
  const crumb = useCrumb();
  const now = useNow(60_000);
  const q = useEngineQuery(fetchLists, LIST_TOPICS);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [fresh, setFresh] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dropBusy, setDropBusy] = useState(false);
  const depth = useRef(0);
  const added = useAddedToast(setFresh);
  const addN = useRef(0);

  const openAdd = (kind?: LibraryExportKind) => setSheet({ type: "add", kind, n: ++addN.current });
  // `?add=1` (the nothing-to-check toast's Add a list) arrives with the sheet open; the flag is then dropped.
  const [params, setParams] = useSearchParams();
  const addParam = params.has("add");
  useEffect(() => {
    if (!addParam) return;
    setSheet({ type: "add", n: ++addN.current });
    setParams((p) => {
      p.delete("add");
      return p;
    }, { replace: true });
  }, [addParam, setParams]);
  const lists = q.data?.lists ?? [];
  const target = sheet && sheet.type !== "add" ? (lists.find((l) => l.id === sheet.id) ?? null) : null;

  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  const dropProps = desktop
    ? {
        onDragEnter: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          depth.current++;
          setDragging(true);
        },
        onDragOver: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        },
        onDragLeave: () => {
          depth.current = Math.max(0, depth.current - 1);
          if (depth.current === 0) setDragging(false);
        },
        onDrop: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          depth.current = 0;
          setDragging(false);
          void dropFiles(Array.from(e.dataTransfer.files));
        },
      }
    : {};

  async function dropFiles(files: File[]) {
    if (!files.length) return;
    setDropBusy(true);
    try {
      for (const file of files) {
        const r = await addListFromFile(engine, file).catch(() => ({ ok: false as const, ...parseErrorText("unknown") }));
        if (r.ok) added(r.list);
        else toast.show({ message: `Couldn’t add ${file.name}. ${r.title}.`, tone: "warn", duration: 7000 });
      }
    } finally {
      setDropBusy(false);
    }
  }

  // After a removal the trash button that opened the sheet is gone: focus moves to the next card, or to Add
  // another file when it was the last one (Add your first list when none are left).
  const focusAfter = useRef<{ removed: number; next: number | null } | null>(null);
  const onRemoved = (list: ExportView, preview: ExportRemovalPreview | undefined) => {
    toast.show({ message: removedMessage(list, preview) });
    const i = lists.findIndex((l) => l.id === list.id);
    focusAfter.current = { removed: list.id, next: lists[i + 1]?.id ?? null };
  };
  useEffect(() => {
    const f = focusAfter.current;
    if (!f || !q.data || q.data.lists.some((l) => l.id === f.removed)) return;
    focusAfter.current = null;
    const el =
      (f.next !== null && document.querySelector<HTMLElement>(`[data-list="${f.next}"] h2 a`)) ||
      document.querySelector<HTMLElement>("[data-focus-add]");
    el?.focus();
  }, [q.data]);
  useFocusHeadingOnArrival(!q.loading);

  const sheets = (
    <>
      {sheet?.type === "add" && (
        <AddListSheet
          key={sheet.n}
          open
          onOpenChange={(o) => !o && setSheet(null)}
          lists={lists}
          initialKind={sheet.kind}
          onAdded={added}
        />
      )}
      {sheet?.type === "edit" && target && (
        <EditListSheet
          key={target.id}
          open
          onOpenChange={(o) => !o && setSheet(null)}
          list={target}
          others={lists.filter((l) => l.id !== target.id)}
          now={now}
          onAdded={added}
        />
      )}
      {sheet?.type === "remove" && target && (
        <RemoveListSheet key={target.id} open onOpenChange={(o) => !o && setSheet(null)} list={target} onRemoved={onRemoved} />
      )}
    </>
  );

  const header = (count?: number) => (
    <>
      <Crumb {...crumb} />
      <PageHeader
        title="Your lists"
        count={desktop && count ? count : undefined}
        countLabel={count ? plural(count, "list") : undefined}
        lede={desktop && q.data && count ? <Lede data={q.data} /> : undefined}
      />
    </>
  );

  if (q.loading) {
    return (
      <>
        {header()}
        <div className={styles.loading}>
          <Skeleton variant="card" count={3} label="Loading your lists" />
        </div>
      </>
    );
  }

  if (q.error && !q.data) {
    return (
      <>
        {header()}
        <ErrorCard
          title="We couldn’t load your lists."
          actions={
            <Button size="sm" onClick={q.reload}>
              Try again
            </Button>
          }
        >
          Nothing was lost; your lists are still on this device.
        </ErrorCard>
      </>
    );
  }

  const data = q.data!;
  const foot = (
    <p className={styles.dfoot}>
      <Lock aria-hidden="true" />
      <span>
        <b>{desktop ? "Read in this browser, never uploaded or kept." : "Read on your phone, never uploaded or kept."}</b>
        {lists.length > 0 && " Removing or updating a list only touches that list’s books."}
      </span>
    </p>
  );

  if (lists.length === 0) {
    return (
      <div {...dropProps} className={styles.page}>
        {header()}
        <div className={styles.emptyGrid}>
          <div>
            <EmptyState kicker="Catalog · your lists" title="No lists on file yet" onSurface>
              Bring in a to-read shelf from your reading app. Add as many as you like, even two from the same app.
            </EmptyState>
            <div className={styles.glbl}>Start with</div>
            <div className={styles.apps} data-layout="page">
              {READING_APPS.map((a) => (
                <button key={a.kind} type="button" className={styles.app} onClick={() => openAdd(a.kind)}>
                  <AppMark kind={a.kind} size="sm" />
                  <span className={styles.appText}>
                    <b>{a.name}</b>
                    <span>{a.shelf}</span>
                  </span>
                </button>
              ))}
            </div>
            <div className={styles.firstCta}>
              <Button variant="primary" size="lg" block icon={<Plus aria-hidden="true" />} onClick={() => openAdd()} data-focus-add>
                Add your first list
              </Button>
            </div>
          </div>
          {desktop && <DropTile dragging={dragging} busy={dropBusy} onChoose={() => openAdd()} tall />}
        </div>
        {foot}
        {sheets}
      </div>
    );
  }

  return (
    <div {...dropProps} className={styles.page}>
      {header(lists.length)}
      {!desktop && <Summary data={data} />}
      <ul className={cx(styles.grid, desktop ? styles.gridDesk : styles.gridPhone)} aria-label="Tracked files">
        {lists.map((l) => (
          <ListCard
            key={l.id}
            list={l}
            now={now}
            desktop={desktop}
            fresh={l.id === fresh}
            onEdit={() => setSheet({ type: "edit", id: l.id })}
            onRemove={() => setSheet({ type: "remove", id: l.id })}
          />
        ))}
        {desktop && (
          <li className={styles.dropCell}>
            <DropTile dragging={dragging} busy={dropBusy} onChoose={() => openAdd()} />
          </li>
        )}
      </ul>
      {!desktop && (
        <button type="button" className={styles.addrow} onClick={() => openAdd()} data-focus-add>
          <Plus aria-hidden="true" />
          Add another file
        </button>
      )}
      {desktop && <Tally totals={data.totals} origins={data.origins} />}
      {foot}
      {sheets}
    </div>
  );
}

function Lede({ data }: { data: ListsData }) {
  const stores = data.origins.filter((o) => o.kind === "retailer").length;
  return (
    <>
      <b>{plural(data.totals.tbr, "book")}</b> on your TBR · <b>{formatCount(data.totals.multiList)}</b> on more than one list · from{" "}
      {plural(data.lists.length, "export")}
      {stores > 0 ? ` and ${plural(stores, "store wishlist")}` : ""}
    </>
  );
}

/** Phone: the TBR total with a small cover stack. */
function Summary({ data }: { data: ListsData }) {
  const stores = data.origins.filter((o) => o.kind === "retailer").length;
  return (
    <div className={styles.sumWrap}>
      <div className={styles.sumc}>
        <div className={styles.stack} aria-hidden="true">
          {data.covers.slice(0, 3).map((b, i) => (
            <Cover key={`${b.title}-${b.format}`} title={b.title} author={b.authors} imageUrl={b.imageUrl} width={34} className={styles[`st${i}`]} />
          ))}
        </div>
        <div className={styles.sumText}>
          <b>{plural(data.totals.tbr, "book")} on your TBR</b>
          <span>
            {data.totals.multiList > 0 ? (
              <>
                <b className={styles.sumMulti}>{formatCount(data.totals.multiList)}</b> on more than one list
              </>
            ) : (
              "None on more than one list"
            )}{" "}
            · {plural(data.lists.length, "list")}
            {stores > 0 ? ` + ${plural(stores, "store wishlist")}` : ""}
          </span>
        </div>
      </div>
    </div>
  );
}

/** Desktop drop zone: dropping a file anywhere on the page adds it as a new card. */
function DropTile({ dragging, busy, onChoose, tall }: { dragging: boolean; busy: boolean; onChoose: () => void; tall?: boolean }) {
  return (
    <div className={cx(styles.drop, dragging && styles.dropOver, tall && styles.dropTall)} data-testid="drop-zone">
      <span className={styles.dz} aria-hidden="true">
        <Upload />
      </span>
      <b>{busy ? "Reading your file…" : dragging ? "Drop to add a list" : "Drop an export here"}</b>
      <span>{dragging ? "Each file becomes its own list." : "StoryGraph, Goodreads, Hardcover or any spreadsheet with Title and Author columns."}</span>
      {!dragging && (
        <Button size="sm" variant="line" icon={<Plus aria-hidden="true" />} onClick={onChoose} disabled={busy} data-focus-add={tall ? undefined : true}>
          {tall ? "Choose file" : "Add another file"}
        </Button>
      )}
    </div>
  );
}
