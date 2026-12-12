import { ArrowUpRight, Check, ChevronDown, FileText, Plus, Upload } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { EXPORT_KIND_LABEL } from "../../../core";
import type { BookKey, ExportView, LibraryExportKind } from "../../../engine/api";
import { Cover, ErrorCard, LinkButton, ProgressBar, Skeleton, Stamp, cx, useToast } from "../../components";
import { useEngine } from "../../engine/provider";
import { importQueue, isReadingApp } from "./flow";
import { plural } from "./format";
import { Frame, Hl } from "./Frame";
import { useDevice, useEngineQuery, useSetup } from "./hooks";
import styles from "./Import.module.css";
import { Cta, LinkAction } from "./parts";

interface AppGuide {
  name: string;
  steps: ReactNode[];
  link?: { label: string; href: string };
  columns: string[];
  emptyTitle: string;
  emptyBody: string;
}

const APPS: Record<LibraryExportKind, AppGuide> = {
  storygraph: {
    name: "StoryGraph",
    steps: [
      <>
        Open StoryGraph <Arrow />{" "}
        <span className={styles.nw}>
          <b>Manage Account</b> <Arrow /> <b>Export</b>.
        </span>
      </>,
      "Download the file. It arrives as a .csv.",
      "Come back and choose it.",
    ],
    link: { label: "Open StoryGraph", href: "https://app.thestorygraph.com/user-export" },
    columns: ["Title", "Authors", "Read Status = to-read"],
    emptyTitle: "Your to-read shelf is empty",
    emptyBody: "Your StoryGraph file opened, but your to-read shelf is empty. Try another file, or carry on without it.",
  },
  goodreads: {
    name: "Goodreads",
    steps: [
      <>
        Open Goodreads <Arrow /> <b>My Books</b>{" "}
        <span className={styles.nw}>
          <Arrow /> <b>Import and export</b>.
        </span>
      </>,
      <>
        Tap <b>Export library</b>, then download it.
      </>,
      "Come back and choose it.",
    ],
    link: { label: "Open Goodreads", href: "https://www.goodreads.com/review/import" },
    columns: ["Title", "Author", "Exclusive Shelf = to-read"],
    emptyTitle: "Want to Read is empty",
    emptyBody: "Your Goodreads file opened, but Want to Read is empty. Try another file, or carry on without it.",
  },
  hardcover: {
    name: "Hardcover",
    steps: [
      <>
        Open Hardcover <Arrow /> <b>Settings</b>{" "}
        <span className={styles.nw}>
          <Arrow /> <b>Account</b> <Arrow /> <b>Export</b>.
        </span>
      </>,
      "Download the file. It arrives as a .csv.",
      "Come back and choose it.",
    ],
    link: { label: "Open Hardcover", href: "https://hardcover.app/account" },
    columns: ["Title", "Author", "Status = Want to Read"],
    emptyTitle: "Want to Read is empty",
    emptyBody: "Your Hardcover file opened, but Want to Read is empty. Try another file, or carry on without it.",
  },
  custom: {
    name: "spreadsheet",
    steps: [
      "Open the sheet in your spreadsheet app.",
      <>
        Save or export it as a <b>.csv</b> file.
      </>,
      "Come back and choose it.",
    ],
    columns: ["Title", "Author"],
    emptyTitle: "No books in that file",
    emptyBody: "Your spreadsheet opened, but there were no books in it. Try another file, or carry on without it.",
  },
};

function Arrow() {
  return (
    <span className={styles.ar}>
      <span aria-hidden="true">→</span>
      <span className="visually-hidden">then</span>
    </span>
  );
}

type View =
  | { kind: "idle" }
  | { kind: "reading"; filename: string }
  | { kind: "added"; exportId: number; exportKind: LibraryExportKind; sample: BookKey[]; toRead: number; left: number }
  | { kind: "empty"; filename: string; totalRows: number }
  | { kind: "unrecognised"; filename: string }
  | { kind: "failed" };

/** Route element for /setup/import/:kind: one screen per reading app picked on step 2. */
export function ImportRoute() {
  const { kind } = useParams();
  const settings = useEngineQuery((e) => e.getSettings(), ["settings"]);
  if (!kind) {
    if (!settings.data) return null;
    const first = importQueue(settings.data.onboarding.sourcesPicked)[0];
    return <Navigate to={first ? `/setup/import/${first}` : "/setup/stores"} replace />;
  }
  if (!isReadingApp(kind)) return <Navigate to="/setup/sources" replace />;
  return <ImportStep key={kind} kind={kind} />;
}

function ImportStep({ kind }: { kind: LibraryExportKind }) {
  const engine = useEngine();
  const navigate = useNavigate();
  const toast = useToast();
  const { save } = useSetup();
  const device = useDevice();
  const settings = useEngineQuery((e) => e.getSettings(), ["settings"]);
  const exports = useEngineQuery((e) => e.listExports(), ["exports", "tbr"]);
  const [view, setView] = useState<View>({ kind: "idle" });
  const [addedIds, setAddedIds] = useState<number[]>([]);
  const [howOpen, setHowOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const app = APPS[kind];

  const picked = settings.data?.onboarding.sourcesPicked ?? [];
  const queue = importQueue(picked).includes(kind) ? importQueue(picked) : [kind];
  const index = queue.indexOf(kind);
  const nextKind = queue[index + 1] as LibraryExportKind | undefined;
  const prevPath = index > 0 ? `/setup/import/${queue[index - 1]}` : "/setup/sources";

  const lists = (exports.data ?? []).filter((e) => e.kind === kind || addedIds.includes(e.id));
  const hasList = lists.length > 0;

  const choose = () => input.current?.click();
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setView({ kind: "reading", filename: file.name });
    try {
      const preview = await engine.previewExport(file);
      if (!preview.ok) {
        setView(preview.error === "empty" ? { kind: "empty", filename: file.name, totalRows: 0 } : { kind: "unrecognised", filename: file.name });
        return;
      }
      if (preview.toReadRows === 0) {
        setView({ kind: "empty", filename: file.name, totalRows: preview.totalRows });
        return;
      }
      // Each file is its own list: always a new card, never a replace-or-keep-both question.
      const result = await engine.commitExport(preview.previewId, { mode: "new" });
      if (!result.ok) {
        setView({ kind: "failed" });
        return;
      }
      setAddedIds((ids) => [...ids, result.export.id]);
      setView({
        kind: "added",
        exportId: result.export.id,
        exportKind: result.export.kind,
        sample: preview.sample,
        toRead: result.export.toReadRows,
        left: Math.max(0, preview.totalRows - preview.toReadRows),
      });
    } catch {
      setView({ kind: "failed" });
    } finally {
      if (input.current) input.current.value = "";
    }
  };

  const next = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await save({ step: nextKind ? "import" : "stores" });
      navigate(nextKind ? `/setup/import/${nextKind}` : "/setup/stores");
    } catch {
      toast.show({ message: "That didn’t save. Try again.", tone: "warn" });
      setBusy(false);
    }
  };
  const nextLabel = nextKind ? `Next: ${APPS[nextKind].name === "spreadsheet" ? "Spreadsheet" : APPS[nextKind].name}` : "Continue";

  const fileInput = (
    <input
      ref={input}
      type="file"
      accept=".csv,.tsv,.txt,text/csv,text/plain"
      className="visually-hidden"
      tabIndex={-1}
      aria-hidden="true"
      onChange={(e) => void onFile(e.target.files?.[0])}
    />
  );

  const queueBar = queue.length > 1 && (
    <div className={styles.queue}>
      <span className={styles.ql}>
        Import {index + 1} of {queue.length}
      </span>
      {queue.map((k, i) => {
        const done = (exports.data ?? []).some((e) => e.kind === k) && k !== kind;
        return (
          <span key={k} className={styles.qgroup}>
            {i > 0 && <span className={styles.qline} aria-hidden="true" />}
            <span className={cx(styles.qchip, k === kind && styles.qOn, done && styles.qDone)} aria-current={k === kind ? "step" : undefined}>
              <span className={styles.n} aria-hidden="true">
                {done ? <Check /> : i + 1}
              </span>
              {k === "custom" ? "Spreadsheet" : APPS[k].name}
            </span>
          </span>
        );
      })}
    </div>
  );

  const title =
    view.kind === "added" ? (
      <>
        <span className="tnum">{plural(view.toRead, "book")}</span> on your{" "}
        <span className={styles.nw}>
          to-read list
          <span className={styles.tick} aria-hidden="true">
            <Check />
          </span>
        </span>
      </>
    ) : (
      <>
        Add your <Hl>{app.name}</Hl>
        {kind === "custom" ? "" : " list"}
      </>
    );
  const lede =
    view.kind === "added" ? (
      <>
        From your {EXPORT_KIND_LABEL[view.exportKind]} export.
        {view.left > 0 && (
          <>
            {" "}
            We left out <b>{plural(view.left, "book")}</b> you’ve already read.
          </>
        )}
      </>
    ) : view.kind === "idle" || view.kind === "reading" ? (
      kind === "custom"
        ? "Any CSV with Title and Author columns works, one row per book."
        : `Export it once from ${app.name}, then pick the file here.`
    ) : undefined;

  const problem = view.kind === "empty" || view.kind === "unrecognised" || view.kind === "failed";
  const primary =
    view.kind === "added" || (view.kind === "idle" && hasList) ? (
      <Cta arrow onClick={() => void next()} disabled={busy}>
        {nextLabel}
      </Cta>
    ) : (
      <Cta icon={<Upload aria-hidden="true" />} onClick={choose} disabled={view.kind === "reading"} busy={view.kind === "reading"}>
        {problem ? (view.kind === "unrecognised" ? "Choose another file" : "Try another file") : "Choose file"}
      </Cta>
    );
  const secondary =
    view.kind === "added" || (view.kind === "idle" && hasList) ? undefined : (
      <LinkAction onClick={() => void next()}>{problem ? "Carry on without it" : "I’ll add this later"}</LinkAction>
    );

  return (
    <Frame
      step={3}
      back={prevPath}
      before={queueBar || undefined}
      title={title}
      lede={lede}
      center={view.kind === "added"}
      focusKey={view.kind}
      actions={primary}
      secondary={secondary}
      note={`Read on this ${device}, never uploaded.`}
    >
      {fileInput}
      {view.kind === "added" && <CoverStack sample={view.sample} />}

      {view.kind === "reading" && (
        <div className={styles.reading} role="status">
          <FileText aria-hidden="true" />
          <div>
            <b>Reading {view.filename}…</b>
            <ProgressBar label={`Reading ${view.filename}`} />
          </div>
        </div>
      )}

      {view.kind === "empty" && (
        <ErrorCard title={app.emptyTitle}>
          <p>{app.emptyBody}</p>
          <FileChip name={view.filename} detail={view.totalRows ? `0 to read · ${plural(view.totalRows, "row")}` : "No rows"} />
        </ErrorCard>
      )}
      {view.kind === "unrecognised" && (
        <ErrorCard title="File not recognised">
          <p>This doesn’t look like a reading-app export. We need Title and Author columns.</p>
          <FileChip name={view.filename} />
        </ErrorCard>
      )}
      {view.kind === "failed" && (
        <ErrorCard title="That file didn’t open">
          <p>Something went wrong reading it. Try the file again, or carry on without it.</p>
        </ErrorCard>
      )}

      {(view.kind === "idle" || view.kind === "reading") && !hasList && <HowTo app={app} />}
      {problem && (
        <HowTo
          app={app}
          collapsible
          open={howOpen}
          onToggle={() => setHowOpen((o) => !o)}
          heading={kind === "custom" ? "How to save a spreadsheet as CSV" : `How to export from ${app.name}`}
        />
      )}
      {(view.kind === "idle" || view.kind === "reading") && !hasList && (
        <div className={styles.need}>
          <FileText aria-hidden="true" />
          <div>
            We only read these columns:
            <div className={styles.cols}>
              {app.columns.map((c, i) => (
                <span key={c} className={cx(i === 2 && styles.mark)}>
                  {c}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {(view.kind === "added" || (view.kind === "idle" && hasList)) && (
        <>
          {exports.loading && !exports.data ? (
            <Skeleton variant="block" height={60} label="Loading your lists" />
          ) : (
            <ul className={styles.lists} aria-label="Your lists">
              {lists.map((e) => (
                <ListRow key={e.id} e={e} added={addedIds.includes(e.id)} />
              ))}
            </ul>
          )}
          <button type="button" className={styles.addrow} onClick={choose}>
            <Plus aria-hidden="true" />
            Add another file
          </button>
        </>
      )}
    </Frame>
  );
}

function HowTo({
  app, collapsible, open, onToggle, heading,
}: { app: AppGuide; collapsible?: boolean; open?: boolean; onToggle?: () => void; heading?: string }) {
  const body = (
    <>
      <ol className={styles.steps}>
        {app.steps.map((s, i) => (
          <li key={i}>
            <span className={styles.stepN} aria-hidden="true">
              {i + 1}
            </span>
            <span>{s}</span>
          </li>
        ))}
      </ol>
      <div className={styles.hf}>
        {app.link ? (
          <LinkButton href={app.link.href} size="sm" variant="tint" iconAfter={<ArrowUpRight aria-hidden="true" />}>
            {app.link.label}
          </LinkButton>
        ) : (
          <span />
        )}
        <em>Takes about a minute</em>
      </div>
    </>
  );
  if (!collapsible) return <div className={styles.howto}>{body}</div>;
  return (
    <div className={cx(styles.howto, styles.howtoMini)}>
      <button type="button" className={styles.hh} aria-expanded={open} onClick={onToggle}>
        {heading}
        <ChevronDown aria-hidden="true" className={cx(open && styles.flip)} />
      </button>
      {open && body}
    </div>
  );
}

function FileChip({ name, detail }: { name: string; detail?: string }) {
  return (
    <div className={styles.fchip}>
      <FileText aria-hidden="true" />
      <div>
        {name}
        {detail && <span className="tnum">{detail}</span>}
      </div>
    </div>
  );
}

function ListRow({ e, added }: { e: ExportView; added: boolean }) {
  const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(e.importedAt);
  return (
    <li className={styles.lrow}>
      <span className={styles.mini} aria-hidden="true">
        <Cover title={`${e.displayName} a`} width={24} className={styles.miniA} />
        <Cover title={`${e.displayName} b`} width={24} className={styles.miniB} />
      </span>
      <span className={styles.lt}>
        <b>{e.displayName}</b>
        <span className="tnum">
          {plural(e.toReadRows, "book")} · {added ? "added just now" : <em className="typ">imported {date}</em>}
        </span>
      </span>
      {added && <Stamp kind="added" />}
    </li>
  );
}

const STACK = [
  { w: 76, left: 6, rot: -14, z: 1, bottom: 4 },
  { w: 82, left: 44, rot: -7, z: 2, bottom: 14 },
  { w: 90, left: 84, rot: 0, z: 5, bottom: 18 },
  { w: 82, left: 132, rot: 7, z: 3, bottom: 14 },
  { w: 76, left: 176, rot: 14, z: 1, bottom: 4 },
];
const STACK_ORDER = [2, 1, 3, 0, 4];

/** The success moment: up to five covers fanned over a soft burst, with the tangerine tick. */
function CoverStack({ sample }: { sample: BookKey[] }) {
  return (
    <div className={styles.stack} aria-hidden="true">
      <div className={styles.burst} />
      {sample.slice(0, 5).map((b, i) => {
        const p = STACK[STACK_ORDER[i]];
        return (
          <div
            key={`${b.title}-${i}`}
            className={styles.stackSlot}
            style={{ left: p.left, bottom: p.bottom, zIndex: p.z, transform: `rotate(${p.rot}deg)`, animationDelay: `${i * 60}ms` }}
          >
            <Cover title={b.title} author={b.authors} width={p.w} />
          </div>
        );
      })}
      <span className={styles.ok}>
        <Check />
      </span>
      <span className={cx(styles.speck, styles.s1)} />
      <span className={cx(styles.speck, styles.s2)} />
      <span className={cx(styles.speck, styles.s3)} />
    </div>
  );
}

