import { Trash2 } from "lucide-react";
import { useState } from "react";
import type { ExportRemovalPreview, ExportView } from "../../../engine/api";
import { Button, formatCount, Sheet, Skeleton } from "../../components";
import { useEngine } from "../../engine/provider";
import { useEngineQuery } from "../runs/engineHooks";
import { plural } from "../runs/format";
import styles from "./Lists.module.css";

/** The toast after a removal, the same from the list page and the details page. */
export function removedMessage(list: ExportView, preview: ExportRemovalPreview | undefined): string {
  return preview && preview.leaveTbr > 0
    ? `Removed ${list.displayName} · ${plural(preview.leaveTbr, "book")} left your TBR`
    : `Removed ${list.displayName}`;
}

/**
 * "87 books leave your TBR unless they're on another list. 12 are, so 75 go." When the file lists more to-read books
 * than are on the TBR (some are already owned), says so, so the number matches the card's.
 */
export function RemovalText({ preview, list }: { preview: ExportRemovalPreview; list?: ExportView }) {
  const all = preview.leaveTbr + preview.stayViaOtherList;
  const owned = list ? Math.max(0, list.toReadRows - all) : 0;
  const ownedNote =
    owned > 0 ? (
      <span>
        {" "}
        The other {formatCount(owned)} on this list {owned === 1 ? "is a book" : "are books"} you already own, so{" "}
        {owned === 1 ? "it isn’t" : "they aren’t"} on your TBR.
      </span>
    ) : null;
  if (all === 0)
    return (
      <p className={styles.consequence}>
        None of its books are on your TBR right now, so nothing else changes.{ownedNote}
      </p>
    );
  return (
    <p className={styles.consequence}>
      <b>
        {formatCount(all)} {all === 1 ? "book leaves" : "books leave"} your TBR unless {all === 1 ? "it’s" : "they’re"} on another list.
      </b>{" "}
      {preview.stayViaOtherList === 0
        ? `None are, so ${all === 1 ? "it goes" : `all ${formatCount(all)} go`}.`
        : preview.leaveTbr === 0
          ? `${all === 1 ? "It is" : "All of them are"}, so none go.`
          : `${formatCount(preview.stayViaOtherList)} ${preview.stayViaOtherList === 1 ? "is" : "are"}, so ${formatCount(preview.leaveTbr)} ${preview.leaveTbr === 1 ? "goes" : "go"}.`}
      {ownedNote}
    </p>
  );
}

export interface RemoveListSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  list: ExportView | null;
  onRemoved: (list: ExportView, preview: ExportRemovalPreview | undefined) => void;
}

/** The trash can: remove a list, with a preview of what leaves the TBR. */
export function RemoveListSheet({ open, onOpenChange, list, onRemoved }: RemoveListSheetProps) {
  const engine = useEngine();
  const id = list?.id ?? -1;
  const preview = useEngineQuery((e) => e.previewRemoveExport(id), ["exports", "tbr"], String(id));
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState(false);
  if (!list) return null;

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={`Remove ${list.displayName}?`}
      footer={
        <div className={styles.actions}>
          <Button size="lg" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            size="lg"
            variant="danger"
            icon={<Trash2 aria-hidden="true" />}
            disabled={removing}
            onClick={() => {
              setRemoving(true);
              setError(false);
              engine
                .removeExport(list.id)
                .then(() => {
                  onRemoved(list, preview.data);
                  onOpenChange(false);
                })
                .catch(() => setError(true))
                .finally(() => setRemoving(false));
            }}
          >
            {removing ? "Removing…" : "Remove list"}
          </Button>
        </div>
      }
    >
      <div className={styles.danger}>
        {preview.data ? (
          <RemovalText preview={preview.data} list={list} />
        ) : preview.error ? (
          <p className={styles.consequence}>
            <b>Its books leave your TBR unless they’re on another list.</b>
          </p>
        ) : (
          <Skeleton variant="line" count={2} label="Counting its books" />
        )}
        <p className={styles.dangerSmall}>
          Only this list’s books are touched. You can add the file again any time.
        </p>
      </div>
      {error && (
        <p className={styles.fieldError} role="alert">
          We couldn’t remove it just now. Try again.
        </p>
      )}
    </Sheet>
  );
}
