import { ArrowUpRight, Check, ChevronDown, FileText, Plus, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { EXPORT_KIND_LABEL } from "../../../core";
import type { BookKey, ExportView, LibraryExportKind } from "../../../engine/api";
import { StepText, appOf, emptyListText, type ReadingApp } from "../../components/readingApps";
import { EXPORT_ACCEPT, addListFromFile } from "../../engine/imports";
import { Button, Cover, ErrorCard, LinkButton, ProgressBar, Skeleton, Stamp, cx, shortDate, useToast, plural } from "../../components";
import { useRegion } from "../../engine/region";
import { useEngine } from "../../engine/provider";
import { STEP_NUMBER, isReadingApp, readingAppsPicked } from "./flow";
import { Frame, Hl } from "./Frame";
import { useDevice, useEngineQuery, useSetup } from "./hooks";
import styles from "./Import.module.css";
import { Cta, LinkAction } from "./parts";

type View =
  | { kind: "idle" }
  | { kind: "reading"; filename: string }
  | { kind: "added"; exportId: number; exportKind: LibraryExportKind; sample: BookKey[]; toRead: number; left: number }
  | { kind: "empty"; filename: string; totalRows: number; exportKind: LibraryExportKind }
  | { kind: "unrecognised"; filename: string; title: string; body: string }
  | { kind: "failed" };

/**
 * Route element for /setup/import/:kind: the import guide for the reading app picked on step 2. Bare /setup/import
 * (a setup resumed at this step) reopens the last app picked, or the picker.
 */
export function ImportRoute() {
  const { kind } = useParams();
  const settings = useEngineQuery((e) => e.getSettings(), ["settings"]);
  if (!kind) {
    if (!settings.data) return null;
    const last = readingAppsPicked(settings.data.onboarding.sourcesPicked).at(-1);
    return <Navigate to={last ? `/setup/import/${last}` : "/setup/sources"} replace />;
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
  const exports = useEngineQuery((e) => e.listExports(), ["exports", "tbr"]);
  const [view, setView] = useState<View>({ kind: "idle" });
  const [addedIds, setAddedIds] = useState<number[]>([]);
  const [howOpen, setHowOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const app = appOf(kind);
  // "Add your StoryGraph list", "Add your spreadsheet".
  const name = kind === "custom" ? "spreadsheet" : app.name;


  const choose = () => input.current?.click();
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setView({ kind: "reading", filename: file.name });
    try {
      // The same path as Your lists: each file is its own list, a new card even beside one from the same app.
      const outcome = await addListFromFile(engine, file);
      if (outcome.ok) {
        setAddedIds((ids) => [...ids, outcome.list.id]);
        setView({
          kind: "added",
          exportId: outcome.list.id,
          exportKind: outcome.list.kind,
          sample: outcome.sample,
          toRead: outcome.list.toReadRows,
          left: Math.max(0, outcome.totalRows - outcome.toReadRows),
        });
      } else if (outcome.reason === "empty") {
        setView({ kind: "empty", filename: file.name, totalRows: outcome.totalRows ?? 0, exportKind: outcome.kind ?? kind });
      } else if (outcome.reason === "failed") {
        setView({ kind: "failed" });
      } else {
        setView({ kind: "unrecognised", filename: file.name, title: outcome.title, body: outcome.body });
      }
    } catch {
      setView({ kind: "failed" });
    } finally {
      if (input.current) input.current.value = "";
    }
  };

  /** On to stores, or back to the reading-app picker for another list. */
  const leave = async (to: "stores" | "sources") => {
    if (busy) return;
    setBusy(true);
    try {
      await save({ step: to });
      navigate(`/setup/${to}`);
    } catch {
      toast.show({ message: "That didn’t save. Try again.", tone: "warn" });
      setBusy(false);
    }
  };

  const fileInput = (
    <input
      ref={input}
      type="file"
      accept={EXPORT_ACCEPT}
      className="visually-hidden"
      tabIndex={-1}
      aria-hidden="true"
      onChange={(e) => void onFile(e.target.files?.[0])}
    />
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
        Add your <Hl>{name}</Hl>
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
        : `Export it once from ${name}, then pick the file here.`
    ) : undefined;

  const problem = view.kind === "empty" || view.kind === "unrecognised" || view.kind === "failed";
  // Once a list is in: "Add another list?" Continue (stores) is the main choice; another list goes back to the picker.
  const primary =
    view.kind === "added" ? (
      <Cta arrow onClick={() => void leave("stores")} disabled={busy}>
        Continue
      </Cta>
    ) : (
      <Cta icon={<Upload aria-hidden="true" />} onClick={choose} disabled={view.kind === "reading"} busy={view.kind === "reading"}>
        {problem ? (view.kind === "unrecognised" ? "Choose another file" : "Try another file") : "Choose file"}
      </Cta>
    );
  const secondary =
    view.kind === "added" ? (
      <Button
        variant="line"
        size="lg"
        className={styles.anotherBtn}
        icon={<Plus aria-hidden="true" />}
        onClick={() => void leave("sources")}
        disabled={busy}
      >
        Add another list
      </Button>
    ) : (
      <LinkAction onClick={() => void leave("stores")} disabled={busy}>
        {problem ? "Carry on without it" : "I’ll add this later"}
      </LinkAction>
    );

  return (
    <Frame
      step={STEP_NUMBER.import}
      back="/setup/sources"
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
        <ErrorCard title={emptyListText(view.exportKind, { skippable: true }).title}>
          <p>{emptyListText(view.exportKind, { skippable: true }).body}</p>
          <FileChip name={view.filename} detail={view.totalRows ? `0 to read · ${plural(view.totalRows, "row")}` : "No rows"} />
        </ErrorCard>
      )}
      {view.kind === "unrecognised" && (
        <ErrorCard title={view.title}>
          <p>{view.body}</p>
          <FileChip name={view.filename} />
        </ErrorCard>
      )}
      {view.kind === "failed" && (
        <ErrorCard title="That file didn’t open">
          <p>Something went wrong reading it. Try the file again, or carry on without it.</p>
        </ErrorCard>
      )}

      {(view.kind === "idle" || view.kind === "reading") && <HowTo app={app} />}
      {problem && (
        <HowTo
          app={app}
          collapsible
          open={howOpen}
          onToggle={() => setHowOpen((o) => !o)}
          heading={kind === "custom" ? "How to save a spreadsheet as CSV" : `How to export from ${name}`}
        />
      )}
      {(view.kind === "idle" || view.kind === "reading") && (
        <div className={styles.need}>
          <FileText aria-hidden="true" />
          <div>
            We only read these columns:
            <div className={styles.cols}>
              {app.columns.map((c) => (
                <span key={c}>{c}</span>
              ))}
              {app.filterColumn && <span className={styles.mark}>{app.filterColumn}</span>}
            </div>
          </div>
        </div>
      )}

      {view.kind === "added" && (
        <>
          {exports.loading && !exports.data ? (
            <Skeleton variant="block" height={60} label="Loading your lists" />
          ) : (
            <YourLists lists={exports.data ?? []} added={addedIds} />
          )}
          <div className={styles.another}>
            <h2>Add another list?</h2>
            <p>{kind === "custom" ? "From a reading app, or another spreadsheet." : `From another app, or a second ${name} export.`}</p>
          </div>
        </>
      )}
    </Frame>
  );
}

function HowTo({
  app, collapsible, open, onToggle, heading,
}: { app: ReadingApp; collapsible?: boolean; open?: boolean; onToggle?: () => void; heading?: string }) {
  const body = (
    <>
      <ol className={styles.steps}>
        {app.steps.map((s, i) => (
          <li key={i}>
            <span className={styles.stepN} aria-hidden="true">
              {i + 1}
            </span>
            <span>
              <StepText step={s} />
            </span>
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

/** Every list added so far; the ones added on this screen are stamped. Also shown on the reading-app picker. */
export function YourLists({ lists, added = [], className }: { lists: readonly ExportView[]; added?: readonly number[]; className?: string }) {
  return (
    <ul className={cx(styles.lists, className)} aria-label="Your lists">
      {lists.map((e) => (
        <ListRow key={e.id} e={e} added={added.includes(e.id)} />
      ))}
    </ul>
  );
}

function ListRow({ e, added }: { e: ExportView; added: boolean }) {
  const region = useRegion();
  const date = shortDate(e.importedAt, region);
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

