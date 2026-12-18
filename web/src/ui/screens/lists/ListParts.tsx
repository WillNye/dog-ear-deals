import { ChevronRight, Layers, Pencil, Sheet as SheetIcon, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import type { ExportView, LibraryExportKind } from "../../../engine/api";
import { ago, Button, cx, formatCount, fullDate, Stamp } from "../../components";
import { useRegion } from "../../engine/region";
import { appOf } from "../../components/readingApps";
import { exportOrigin, wishlistHref } from "./apps";
import styles from "./Lists.module.css";

/** The app's two-letter mark (SG, GR, HC) or a grid icon for a spreadsheet. */
export function AppMark({ kind, size = "md" }: { kind: LibraryExportKind; size?: "sm" | "md" | "lg" }) {
  const app = appOf(kind);
  return (
    <span className={cx(styles.km, styles[`km_${kind}`], styles[`km_${size}`])} aria-hidden="true">
      {app.mark ?? <SheetIcon />}
    </span>
  );
}

/** "14 also on another list" with the overlap icon. */
export function Overlap({ n }: { n: number }) {
  return (
    <span className={styles.ovl}>
      <Layers aria-hidden="true" />
      {n > 0 ? (
        <span>
          <b>{formatCount(n)}</b> also on another list
        </span>
      ) : (
        <span>Only on this list</span>
      )}
    </span>
  );
}

export interface ListCardProps {
  list: ExportView;
  now: number;
  desktop: boolean;
  fresh?: boolean;
  onEdit: () => void;
  onRemove: () => void;
}

/**
 * One tracked file: name, to-read count, import date stamp and overlap. The name links to its books in the Wishlist;
 * the pencil edits (rename, update with a newer file) and the trash can removes it.
 */
export function ListCard({ list, now, desktop, fresh, onEdit, onRemove }: ListCardProps) {
  const region = useRegion();
  const app = appOf(list.kind);
  const headingId = `list-${list.id}-name`;
  const tools = (
    <div className={styles.tools}>
      <Button
        variant="tint"
        size={desktop ? "sm" : "md"}
        iconOnly
        icon={<Pencil aria-hidden="true" />}
        aria-label={`Edit ${list.displayName}`}
        title="Rename or update"
        onClick={onEdit}
      />
      <Button
        variant="ghost"
        size={desktop ? "sm" : "md"}
        iconOnly
        icon={<Trash2 aria-hidden="true" />}
        aria-label={`Remove ${list.displayName}`}
        title="Remove"
        onClick={onRemove}
        className={styles.trash}
      />
    </div>
  );
  return (
    <li className={styles.cardWrap}>
      <article className={cx(styles.xc, desktop ? styles.xcDesk : styles.xcPhone, fresh && styles.fresh)} aria-labelledby={headingId} data-list={list.id}>
        <div className={styles.kh}>
          <AppMark kind={list.kind} />
          <div className={styles.kn}>
            <h2 id={headingId} className={styles.name}>
              <Link to={wishlistHref(exportOrigin(list.id))} className={styles.stretch}>
                {list.displayName}
                <span className="visually-hidden">: show its books in Wishlist</span>
              </Link>
            </h2>
            {desktop ? (
              <span className={styles.meta}>
                <span className={styles.kind}>{app.name}</span>
                <em>{list.filename}</em>
              </span>
            ) : (
              <Overlap n={list.overlap} />
            )}
          </div>
          {!desktop && <ChevronRight className={styles.cv} aria-hidden="true" />}
        </div>
        {desktop ? (
          <>
            <p className={styles.num}>
              <b>{formatCount(list.toReadRows)}</b>
              <span>to-read</span>
            </p>
            <div className={styles.whenrow}>
              <Stamp kind="imported" date={fullDate(list.importedAt, region)} />
              <span className={styles.was}>{ago(list.importedAt, now)}</span>
            </div>
            <Overlap n={list.overlap} />
            <div className={styles.xa}>
              {tools}
              <span className={styles.see} aria-hidden="true">
                See books
                <ChevronRight />
              </span>
            </div>
          </>
        ) : (
          <div className={styles.pr}>
            <p className={styles.num}>
              <b>{formatCount(list.toReadRows)}</b>
              <span>to-read</span>
            </p>
            <Stamp kind="imported" date={fullDate(list.importedAt, region)} size="sm" className={styles.stamp} />
            {tools}
          </div>
        )}
      </article>
    </li>
  );
}
