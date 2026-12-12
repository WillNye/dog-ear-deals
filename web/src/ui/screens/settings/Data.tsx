import { Download, KeyRound, LockKeyhole, ShieldAlert, ShieldCheck, Trash2, TriangleAlert, Upload } from "lucide-react";
import { useId, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import type { BackupError, BackupPreview } from "../../../engine/api";
import { Button, cx, ErrorCard, formatCount, Sheet, useIsDesktop, useToast } from "../../components";
import { useEngine } from "../../engine/provider";
import d from "./Data.module.css";
import { clearDraft } from "./draft";
import { formatBytes, formatDate, formatDay, formatTime, plural } from "./format";
import s from "./Settings.module.css";
import { setLastBackup, useLastBackup, usePersistence } from "./storage";
import { Group, GroupLabel, Note, RowButton, SectionHeader } from "./ui";
import { useEngineQuery } from "./useEngineData";

const BACKUP_ERROR: Record<BackupError["error"], string> = {
  not_backup: "That file isn't a Dog-Ear Deals backup.",
  newer_version: "That backup comes from a newer version of Dog-Ear Deals. Reload this page to update, then try again.",
  corrupt: "That backup is damaged, so it can't be read.",
};

const DELETE_WORD = "DELETE";

/** Data (mockup 04): storage persistence, backup export and import, delete everything. */
export function DataPage() {
  const engine = useEngine();
  const toast = useToast();
  const navigate = useNavigate();
  const desktop = useIsDesktop();
  const fileRef = useRef<HTMLInputElement>(null);
  const storage = useEngineQuery((e) => e.storageInfo(), ["exports", "wishlist", "library", "prices", "runs", "tbr"]);
  const totals = useEngineQuery((e) => e.tbrTotals(), ["tbr", "wishlist", "exports"]);
  const { persisted, request } = usePersistence();
  const lastBackup = useLastBackup();
  const [persistAsked, setPersistAsked] = useState<"no" | null>(null);
  const [exporting, setExporting] = useState(false);
  const [reading, setReading] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ file: File; info: BackupPreview } | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const exportBackup = async () => {
    setExporting(true);
    try {
      const { filename, blob } = await engine.exportBackup();
      const file = new File([blob], filename, { type: "application/json" });
      let shared = false;
      if (!desktop && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: "Dog-Ear Deals backup" });
          shared = true;
        } catch (err) {
          if ((err as DOMException)?.name === "AbortError") return; // the reader closed the share sheet
        }
      }
      if (!shared) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
      setLastBackup(Date.now());
      toast.show({ message: `Backup saved · ${filename}` });
    } catch {
      toast.show({ message: "We couldn't make a backup. Try again.", tone: "warn" });
    } finally {
      setExporting(false);
    }
  };

  const pickFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImportError(null);
    setReading(true);
    try {
      const r = await engine.previewBackup(file);
      if (r.ok) setPreview({ file, info: r });
      else setImportError(BACKUP_ERROR[r.error]);
    } catch {
      setImportError("We couldn't read that file. Try again.");
    } finally {
      setReading(false);
    }
  };

  const usage = storage.data?.usageBytes ?? null;
  const quota = storage.data?.quotaBytes ?? null;
  const memory = storage.data?.driver === "memory";

  let storeCard;
  if (memory) {
    storeCard = (
      <StoreStatus warn title="Not saved on this device">
        This browser isn't letting us keep data, so everything clears when you close the tab. Private browsing does
        this; a normal window keeps it.
      </StoreStatus>
    );
  } else if (persisted === true) {
    storeCard = (
      <StoreStatus
        title={
          <>
            Protected from automatic clearing <span className={d.okc}>✓</span>
          </>
        }
      >
        Your browser won't delete Dog-Ear Deals to free up space.
      </StoreStatus>
    );
  } else if (persisted === false) {
    storeCard = (
      <StoreStatus warn title="Not protected from clearing yet">
        {persistAsked === "no"
          ? "Your browser said not yet. Adding Dog-Ear Deals to your home screen usually helps; then try again."
          : "Your browser may delete Dog-Ear Deals if your device runs low on space."}
        <span className={d.storeAction} style={{ display: "block" }}>
          <Button size="sm" variant="primary" onClick={() => void request().then((ok) => setPersistAsked(ok ? null : "no"))}>
            Protect it
          </Button>
        </span>
      </StoreStatus>
    );
  } else if (persisted === null) {
    storeCard = (
      <StoreStatus title="Kept in this browser">
        Your browser decides when to clear site data. Export a backup now and then to be safe.
      </StoreStatus>
    );
  } else {
    storeCard = <StoreStatus title="Checking storage…">One moment.</StoreStatus>;
  }

  return (
    <div className={d.wrap}>
      <SectionHeader title="Data" lede="Everything lives only in this browser. No cloud copy." />

      <GroupLabel>Storage</GroupLabel>
      <Group>
        {storeCard}
        {usage !== null && (
          <div className={d.meter}>
            <div
              className={d.mb}
              role="meter"
              aria-label="Storage used"
              aria-valuemin={0}
              aria-valuemax={quota ?? usage}
              aria-valuenow={usage}
              aria-valuetext={quota ? `${formatBytes(usage)} of ${formatBytes(quota)}` : formatBytes(usage)}
            >
              <i style={{ width: quota ? `${Math.min(100, Math.max(1, (usage / quota) * 100))}%` : "100%" }} />
            </div>
            <div className={d.ml}>
              <span>
                <b>{formatBytes(usage)}</b> used{quota ? ` of ${formatBytes(quota)}` : ""}
              </span>
              {totals.data && <span>{plural(totals.data.tbr, "book")} on your list</span>}
            </div>
          </div>
        )}
      </Group>

      <GroupLabel aside={lastBackup ? `Last backup ${formatDay(lastBackup)}` : "No backup yet"}>Backup</GroupLabel>
      <Group>
        <RowButton
          icon={<Download />}
          title={exporting ? "Making a backup…" : "Export backup"}
          sub={desktop ? "Download a file to keep somewhere safe" : "Save a file via the share sheet"}
          onClick={() => void exportBackup()}
          disabled={exporting}
        />
        <RowButton
          icon={<Upload />}
          title={reading ? "Reading the backup…" : "Import backup"}
          sub="Replaces everything on this device"
          onClick={() => fileRef.current?.click()}
          disabled={reading}
        />
      </Group>
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        hidden
        aria-hidden="true"
        tabIndex={-1}
        data-testid="backup-file"
        onChange={(e) => void pickFile(e)}
      />
      {importError && (
        <div style={{ marginTop: 12 }}>
          <ErrorCard
            title={importError}
            actions={
              <Button size="sm" onClick={() => fileRef.current?.click()}>
                Choose another file
              </Button>
            }
          />
        </div>
      )}
      <Note icon={<KeyRound />}>Backups leave out your sign-ins. After importing on a new device, reconnect your stores.</Note>

      <div className={d.tear} aria-hidden="true" />
      <GroupLabel danger>Danger zone</GroupLabel>
      <div className={s.fw}>
        <div className={d.danger}>
          <b>Delete all data</b>
          <p>Removes your exports, deals, price history, settings and sign-ins from this device. This can't be undone.</p>
          <Button variant="danger" block className={d.destroy} icon={<Trash2 aria-hidden="true" />} onClick={() => setDeleteOpen(true)}>
            Delete all data…
          </Button>
        </div>
      </div>

      <ImportSheet
        preview={preview}
        onClose={() => setPreview(null)}
        onDone={() => {
          setPreview(null);
          clearDraft();
          toast.show({
            message: "Backup imported. Reconnect your stores to check prices.",
            action: { label: "Reconnect", onAction: () => navigate("/settings/stores") },
            duration: 10_000,
          });
        }}
      />
      <DeleteSheet
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onDone={() => {
          setDeleteOpen(false);
          clearDraft();
          setLastBackup(null);
          toast.show({ message: "Everything was deleted from this device." });
          navigate("/", { replace: true });
        }}
      />
    </div>
  );
}

function StoreStatus({ title, warn, children }: { title: ReactNode; warn?: boolean; children: ReactNode }) {
  return (
    <div className={d.store}>
      <span className={cx(d.sic, warn && d.sicWarn)} aria-hidden="true">
        {warn ? <ShieldAlert /> : <ShieldCheck />}
      </span>
      <div>
        <b>{title}</b>
        <p>{children}</p>
      </div>
    </div>
  );
}

const COUNT_ROWS: [keyof BackupPreview["counts"], string, string][] = [
  ["library_export", "list", "lists"],
  ["tbr_book", "book on your list", "books on your list"],
  ["price_observation", "price", "prices"],
  ["run", "check", "checks"],
];

function ImportSheet({ preview, onClose, onDone }: { preview: { file: File; info: BackupPreview } | null; onClose: () => void; onDone: () => void }) {
  const engine = useEngine();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restore = () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    engine
      .restoreBackup(preview.file)
      .then(onDone, () => setError("We couldn't import that backup. Nothing on this device was changed."))
      .finally(() => setBusy(false));
  };
  const at = preview?.info.exportedAt;
  return (
    <Sheet
      open={preview !== null}
      onOpenChange={(o) => {
        if (!o && !busy) {
          setError(null);
          onClose();
        }
      }}
      title="Replace everything with this backup?"
      description={at ? `Backup from ${formatDate(at)}, ${formatTime(at)}` : undefined}
      footer={
        <div className={s.sheetActions}>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={restore} disabled={busy}>
            {busy ? "Importing…" : "Replace everything"}
          </Button>
        </div>
      }
    >
      {preview && (
        <>
          <ul className={d.counts} aria-label="In this backup">
            {COUNT_ROWS.map(([table, one, many]) => {
              const n = preview.info.counts[table] ?? 0;
              return (
                <li key={table}>
                  <b>{formatCount(n)}</b>
                  {n === 1 ? one : many}
                </li>
              );
            })}
          </ul>
          <p className={d.warnBox}>
            <TriangleAlert aria-hidden="true" />
            <span>
              <b>Everything on this device is replaced.</b> Your lists, wishlist, deals, price history and settings here
              now are swapped for the ones in the backup.
            </span>
          </p>
          <p className={d.warnBox}>
            <LockKeyhole aria-hidden="true" />
            <span>
              <b>Backups never include store sign-ins.</b> After importing, reconnect your stores so we can check prices
              and hide books you own.
            </span>
          </p>
          {error && (
            <p className={d.sheetText} role="alert" style={{ color: "var(--accent-text-strong)", marginTop: 12 }}>
              {error}
            </p>
          )}
        </>
      )}
    </Sheet>
  );
}

function DeleteSheet({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const engine = useEngine();
  const id = useId();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = typed.trim().toUpperCase() === DELETE_WORD;
  const close = () => {
    if (busy) return;
    setTyped("");
    setError(null);
    onClose();
  };
  const confirm = () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    engine
      .deleteAllData()
      .then(() => {
        setTyped("");
        onDone();
      }, () => setError("We couldn't delete everything. Try again."))
      .finally(() => setBusy(false));
  };
  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && close()}
      title="Delete all data?"
      footer={
        <div className={s.sheetActions}>
          <Button variant="ghost" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" icon={<Trash2 aria-hidden="true" />} onClick={confirm} disabled={!ready || busy}>
            {busy ? "Deleting…" : "Delete everything"}
          </Button>
        </div>
      }
    >
      <p className={d.sheetText}>
        This removes everything Dog-Ear Deals keeps in this browser: your lists, wishlist, deals, price history, check
        history, settings and store sign-ins. <b>It can't be undone.</b>
      </p>
      <p className={d.sheetText} style={{ color: "var(--muted)" }}>
        Want a copy first? Cancel and export a backup, then come back.
      </p>
      <form
        className={d.confirmField}
        onSubmit={(e) => {
          e.preventDefault();
          confirm();
        }}
      >
        <label htmlFor={id}>Type {DELETE_WORD} to confirm</label>
        <input
          id={id}
          className={d.input}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
        />
      </form>
      {error && (
        <p className={d.sheetText} role="alert" style={{ color: "var(--accent-text-strong)", marginTop: 12 }}>
          {error}
        </p>
      )}
    </Sheet>
  );
}
