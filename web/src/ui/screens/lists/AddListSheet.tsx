import { ArrowUpRight, FileText, FileUp, Lock } from "lucide-react";
import { Fragment, useRef, useState, type ReactNode } from "react";
import type { ExportView, LibraryExportKind } from "../../../engine/api";
import { Button, cx, ErrorCard, Sheet, useIsDesktop } from "../../components";
import { useEngine } from "../../engine/provider";
import { plural } from "../runs/format";
import { appOf, READING_APPS } from "./apps";
import { addListFromFile, filesFrom } from "./importFlow";
import { AppMark } from "./ListParts";
import styles from "./Lists.module.css";

/** "Open Goodreads → **My Books**" → nodes with bold runs and arrows. */
export function stepText(step: string): ReactNode {
  return step.split(" → ").map((part, i) => (
    <Fragment key={i}>
      {i > 0 && (
        <span className={styles.ar} aria-label="then">
          {" "}→{" "}
        </span>
      )}
      {part.split(/\*\*(.+?)\*\*/).map((bit, j) => (j % 2 ? <b key={j}>{bit}</b> : bit))}
    </Fragment>
  ));
}

export interface AddListSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  lists: ExportView[];
  initialKind?: LibraryExportKind;
  onAdded: (list: ExportView) => void;
}

/** Add a list: pick the app, follow the inline export steps, choose the file. Always adds a new card. */
export function AddListSheet({ open, onOpenChange, lists, initialKind, onAdded }: AddListSheetProps) {
  const engine = useEngine();
  const desktop = useIsDesktop();
  const [kind, setKind] = useState<LibraryExportKind>(initialKind ?? "storygraph");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ title: string; body: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const app = appOf(kind);
  const where = desktop ? "in this browser" : "on this phone";

  const choose = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setBusy(file.name);
    setError(null);
    try {
      const outcome = await addListFromFile(engine, file);
      if (outcome.ok) {
        onAdded(outcome.list);
        onOpenChange(false);
      } else setError({ title: outcome.title, body: outcome.body });
    } catch {
      setError({ title: "We couldn’t read that file", body: "Try again, or choose another file." });
    } finally {
      setBusy(null);
    }
  };

  const footer = (
    <div className={styles.footStack}>
      <Button
        variant="primary"
        size="lg"
        block
        icon={<FileUp aria-hidden="true" />}
        disabled={busy !== null}
        onClick={() => input.current?.click()}
      >
        {busy ? `Reading ${busy}…` : error ? "Choose another file" : "Choose file"}
      </Button>
      <p className={styles.shnote}>
        <Lock aria-hidden="true" />
        {desktop ? "Read in this browser, never uploaded or kept." : "Read on your phone, never uploaded or kept."}
      </p>
      <input
        ref={input}
        type="file"
        accept=".csv,text/csv,text/plain"
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="add-list-file"
        onChange={(e) => {
          const files = filesFrom(e.currentTarget.files);
          e.currentTarget.value = "";
          void choose(files);
        }}
      />
    </div>
  );

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (!o) setError(null);
        onOpenChange(o);
      }}
      title="Add a list"
      description={`Pick the app it comes from. The file is read ${where}, never uploaded or kept.`}
      footer={footer}
    >
      <div className={styles.osec} id="add-list-apps">
        Where’s it from?<em>Same app twice is fine</em>
      </div>
      <div className={styles.apps} role="radiogroup" aria-labelledby="add-list-apps">
        {READING_APPS.map((a) => {
          const count = lists.filter((l) => l.kind === a.kind).length;
          return (
            <label key={a.kind} className={cx(styles.app, kind === a.kind && styles.appSel)}>
              <input
                type="radio"
                name="add-list-app"
                value={a.kind}
                checked={kind === a.kind}
                onChange={() => {
                  setKind(a.kind);
                  setError(null);
                }}
                className="visually-hidden"
              />
              <AppMark kind={a.kind} size="sm" />
              <span className={styles.appText}>
                <b>{a.name}</b>
                <span>{count > 0 ? `${plural(count, "list")} added` : a.shelf}</span>
              </span>
            </label>
          );
        })}
      </div>

      {error && (
        <ErrorCard title={error.title} className={styles.sheetError}>
          {error.body}
        </ErrorCard>
      )}

      <div className={styles.osec}>
        {kind === "custom" ? "Make a spreadsheet list" : `Export from ${app.name}`}
        <em>Takes about a minute</em>
      </div>
      <div className={styles.howto}>
        <ol>
          {app.steps.map((s, i) => (
            <li key={i}>
              <span className={styles.n} aria-hidden="true">
                {i + 1}
              </span>
              <span>{stepText(s)}</span>
            </li>
          ))}
        </ol>
        {app.link && (
          <div className={styles.hf}>
            <a href={app.link.href} target="_blank" rel="noopener noreferrer" className={styles.extLink}>
              {app.link.label}
              <ArrowUpRight aria-hidden="true" />
              <span className="visually-hidden"> (opens in a new tab)</span>
            </a>
            <em>Arrives as a .csv</em>
          </div>
        )}
      </div>
      <div className={styles.need}>
        <FileText aria-hidden="true" />
        <div>
          We only read these columns:
          <div className={styles.cols}>
            {app.columns.map((c) => (
              <span key={c}>{c}</span>
            ))}
            {app.filterColumn && <span className={styles.mark2}>{app.filterColumn}</span>}
          </div>
        </div>
      </div>
    </Sheet>
  );
}
