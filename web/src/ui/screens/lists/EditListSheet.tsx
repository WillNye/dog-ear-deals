import { Check, ChevronRight, FilePlus2, RefreshCw } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { ExportDiff, ExportView } from "../../../engine/api";
import { Button, ErrorCard, formatCount, fullDate, Perforation, Sheet, Stamp } from "../../components";
import { useRegion } from "../../engine/region";
import { useEngine } from "../../engine/provider";
import { appOf, parseErrorText } from "../../components/readingApps";
import { EXPORT_ACCEPT, addListFromFile, checkFile, filesFrom } from "../../engine/imports";
import { exportOrigin, wishlistHref } from "./apps";
import styles from "./Lists.module.css";

export interface UpdateOutcome {
  before: ExportView;
  after: ExportView;
  diff: ExportDiff;
}

/** The return slip after "Update with a newer file": +added · −marked read, removed · unchanged. */
export function DiffSlip({ outcome, now }: { outcome: UpdateOutcome; now: number }) {
  const region = useRegion();
  const { before, after, diff } = outcome;
  return (
    <div className={styles.slip}>
      <div className={styles.slipHead}>
        <span>Return slip · {after.displayName}</span>
        <b>{fullDate(now, region)}</b>
      </div>
      <dl className={styles.slipLines}>
        <div className={styles.ln}>
          <dt className={styles.q} data-q="plus">
            +{formatCount(diff.added)}
          </dt>
          <dd>
            added<small>New on your to-read shelf</small>
          </dd>
        </div>
        <div className={styles.ln}>
          <dt className={styles.q} data-q="minus">
            −{formatCount(diff.removedAsRead)}
          </dt>
          <dd>
            marked read, removed<small>Gone from this list’s to-read shelf</small>
          </dd>
        </div>
        {diff.removedOther > 0 && (
          <div className={styles.ln}>
            <dt className={styles.q} data-q="minus">
              −{formatCount(diff.removedOther)}
            </dt>
            <dd>
              no longer in the file<small>Missing from the newer export</small>
            </dd>
          </div>
        )}
        <div className={styles.ln}>
          <dt className={styles.q} data-q="eq">
            {formatCount(diff.unchanged)}
          </dt>
          <dd>
            unchanged<small>Deals and price history kept</small>
          </dd>
        </div>
      </dl>
      <Perforation className={styles.slipPerf} notchColor="var(--surface)" />
      <div className={styles.stub}>
        <span className={styles.was2}>
          was {formatCount(before.toReadRows)} → now <b>{formatCount(after.toReadRows)}</b> to-read
        </span>
        <Stamp kind="imported" tone="ok" date="Today">
          Updated
        </Stamp>
      </div>
    </div>
  );
}

export interface EditListSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  list: ExportView | null;
  others: ExportView[];
  now: number;
  onAdded: (list: ExportView) => void;
  onUpdated?: (outcome: UpdateOutcome) => void;
}

/** The pencil: rename the list, or update it with a newer file and see the diff slip. */
export function EditListSheet({ open, onOpenChange, list, others, now, onAdded, onUpdated }: EditListSheetProps) {
  const engine = useEngine();
  const region = useRegion();
  const navigate = useNavigate();
  const nameId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(list?.displayName ?? "");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const [fileError, setFileError] = useState<{ title: string; body: string; mismatch?: File } | null>(null);
  const [outcome, setOutcome] = useState<UpdateOutcome | null>(null);

  if (!list) return null;
  const app = appOf(list.kind);
  const trimmed = name.trim();
  const changed = trimmed !== list.displayName;

  const rename = async () => {
    if (!trimmed) {
      setNameError("Give the list a name.");
      return;
    }
    setSaving(true);
    setNameError(null);
    try {
      const next = await engine.renameExport(list.id, trimmed);
      setName(next.displayName);
      setSaved(true);
    } catch {
      setNameError("We couldn’t rename it. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const update = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setFileError(null);
    const refused = checkFile(file);
    if (refused) {
      setFileError(refused);
      return;
    }
    setReading(file.name);
    try {
      const r = await engine.updateExport(list.id, file);
      if (r.ok) {
        const o = { before: list, after: r.export, diff: r.diff ?? { added: 0, removedAsRead: 0, removedOther: 0, unchanged: r.export.toReadRows } };
        setOutcome(o);
        onUpdated?.(o);
      } else if (r.error === "kind_mismatch") {
        setFileError({
          title: `That isn’t a ${app.name} export`,
          body: `Updating only swaps in a newer file from the same app. You can track it as its own list instead.`,
          mismatch: file,
        });
      } else if (r.error === "not_found") {
        setFileError({ title: "This list is gone", body: "It was removed somewhere else. Close this and add the file as a new list." });
      } else {
        setFileError(parseErrorText(r.error));
      }
    } catch {
      setFileError(parseErrorText("unknown"));
    } finally {
      setReading(null);
    }
  };

  const addAsNew = async (file: File) => {
    setReading(file.name);
    try {
      const r = await addListFromFile(engine, file);
      if (r.ok) {
        onAdded(r.list);
        onOpenChange(false);
      } else setFileError({ title: r.title, body: r.body });
    } catch {
      setFileError(parseErrorText("unknown"));
    } finally {
      setReading(null);
    }
  };

  const hiddenInput = (
    <input
      ref={input}
      type="file"
      accept={EXPORT_ACCEPT}
      className="visually-hidden"
      tabIndex={-1}
      aria-hidden="true"
      data-testid="update-list-file"
      onChange={(e) => {
        const files = filesFrom(e.currentTarget.files);
        e.currentTarget.value = "";
        void update(files);
      }}
    />
  );

  if (outcome) {
    const otherNames = others.length;
    return (
      <Sheet
        open={open}
        onOpenChange={onOpenChange}
        title={`${outcome.after.displayName} is up to date`}
        description={otherNames > 0 ? "Only this list changed. Your other lists weren’t touched." : "Only this list changed."}
        footer={
          <div className={styles.actions}>
            <Button
              size="lg"
              onClick={() => {
                onOpenChange(false);
                navigate(wishlistHref(exportOrigin(outcome.after.id)));
              }}
            >
              See in Wishlist
            </Button>
            <Button size="lg" variant="primary" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          </div>
        }
      >
        <DiffSlip outcome={outcome} now={now} />
      </Sheet>
    );
  }

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={`Edit ${list.displayName}`}
      description={`${app.name} export · ${formatCount(list.toReadRows)} to-read · imported ${fullDate(list.importedAt, region)}`}
    >
      <div className={styles.osec}>
        <label htmlFor={nameId}>Name</label>
        <em>Shown on Wishlist</em>
      </div>
      <form
        className={styles.nfld}
        onSubmit={(e) => {
          e.preventDefault();
          void rename();
        }}
      >
        <input
          id={nameId}
          className={styles.nameInput}
          value={name}
          maxLength={60}
          autoComplete="off"
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? `${nameId}-err` : undefined}
          onChange={(e) => {
            setName(e.target.value);
            setSaved(false);
            setNameError(null);
          }}
        />
        <Button type="submit" size="sm" variant={changed ? "primary" : "tint"} disabled={!changed || saving}>
          {saving ? "Saving…" : saved && !changed ? (
            <>
              <Check aria-hidden="true" /> Saved
            </>
          ) : (
            "Rename"
          )}
        </Button>
      </form>
      {nameError ? (
        <p id={`${nameId}-err`} className={styles.fieldError} role="alert">
          {nameError}
        </p>
      ) : (
        <p className={styles.fieldHint}>Defaults to the app name. Up to 60 characters.</p>
      )}

      <div className={styles.osec}>Newer file</div>
      <div className={styles.grp}>
        <button type="button" className={styles.row} onClick={() => input.current?.click()} disabled={reading !== null}>
          <span className={styles.ri} data-tone="acc">
            <RefreshCw aria-hidden="true" />
          </span>
          <span className={styles.rt}>
            <b>{reading ? `Reading ${reading}…` : "Update with a newer file"}</b>
            <span>Swaps only this list’s books. Your other lists stay as they are.</span>
          </span>
          <ChevronRight className={styles.rcv} aria-hidden="true" />
        </button>
      </div>
      {hiddenInput}
      {fileError && (
        <ErrorCard
          title={fileError.title}
          className={styles.sheetError}
          actions={
            fileError.mismatch && (
              <Button size="sm" variant="primary" icon={<FilePlus2 aria-hidden="true" />} onClick={() => void addAsNew(fileError.mismatch!)}>
                Add as a new list
              </Button>
            )
          }
        >
          {fileError.body}
        </ErrorCard>
      )}
    </Sheet>
  );
}
