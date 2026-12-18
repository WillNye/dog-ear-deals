import { ChevronRight, FileText, Heart, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type { ExportView } from "../../../engine/api";
import {
  ago, Button, buttonClass, EmptyState, ErrorCard, formatCount, fullDate, Skeleton, Stamp, useToast, useNow,
} from "../../components";
import { useRegion } from "../../engine/region";
import { useEngineQuery } from "../runs/engineHooks";
import { appOf } from "../../components/readingApps";
import { exportOrigin, wishlistHref } from "./apps";
import { EditListSheet } from "./EditListSheet";
import { AppMark } from "./ListParts";
import { Crumb } from "./ListsPage";
import styles from "./Lists.module.css";
import { RemovalText, removedMessage, RemoveListSheet } from "./RemoveListSheet";

/** /settings/lists/:id: one list's details. Rename, update with a newer file, remove, and its books in Wishlist. */
export function ListDetail() {
  const { id: raw } = useParams();
  const id = Number(raw);
  const navigate = useNavigate();
  const toast = useToast();
  const now = useNow(60_000);
  const region = useRegion();
  const q = useEngineQuery((e) => e.listExports(), ["exports", "tbr"]);
  const preview = useEngineQuery((e) => (Number.isFinite(id) ? e.previewRemoveExport(id) : Promise.reject(new Error("bad id"))), ["exports", "tbr"], String(id));
  const [sheet, setSheet] = useState<"edit" | "remove" | null>(null);
  const crumb = <Crumb to="/settings/lists" label="Your lists" />;

  if (q.loading) {
    return (
      <>
        {crumb}
        <Skeleton variant="block" height={64} label="Loading this list" />
        <div style={{ marginTop: 16 }}>
          <Skeleton variant="card" count={2} />
        </div>
      </>
    );
  }
  if (q.error && !q.data) {
    return (
      <>
        {crumb}
        <h1 className={styles.detailTitle}>Your lists</h1>
        <ErrorCard
          title="We couldn’t load this list."
          actions={
            <Button size="sm" onClick={q.reload}>
              Try again
            </Button>
          }
        />
      </>
    );
  }
  const lists = q.data ?? [];
  const list = lists.find((l) => l.id === id);
  if (!list) {
    return (
      <>
        {crumb}
        <h1 className={styles.detailTitle}>Your lists</h1>
        <EmptyState
          kicker="Catalog · your lists"
          title="That list isn’t here any more"
          onSurface
          actions={
            <Link to="/settings/lists" className={buttonClass({ variant: "primary" })}>
              See your lists
            </Link>
          }
        >
          It may have been removed. Your other lists are unchanged.
        </EmptyState>
      </>
    );
  }
  const app = appOf(list.kind);

  return (
    <div className={styles.detail}>
      {crumb}
      <header className={styles.xhead}>
        <AppMark kind={list.kind} size="lg" />
        <div>
          <h1 className={styles.detailTitle}>{list.displayName}</h1>
          <p>
            {app.name} export · {formatCount(list.onTbr)} {list.onTbr === 1 ? "book" : "books"} on your TBR
          </p>
        </div>
      </header>

      <div className={styles.glbl}>
        Name <em>Defaults to the app name</em>
      </div>
      <div className={styles.nfld}>
        <div>
          <small>Shown on Wishlist as</small>
          <b>{list.displayName}</b>
        </div>
        <Button size="sm" variant="tint" icon={<Pencil aria-hidden="true" />} onClick={() => setSheet("edit")}>
          Rename
        </Button>
      </div>

      <div className={styles.cardWrap} style={{ marginTop: 12 }}>
        <section className={styles.fileCard} aria-label="The file">
          <div className={styles.kh}>
            <span className={styles.km} aria-hidden="true">
              <FileText />
            </span>
            <div className={styles.kn}>
              <b className={styles.fname}>{list.filename}</b>
              <span className={styles.metaLine}>Read on this device, then let go</span>
            </div>
          </div>
          <div className={styles.whenrow}>
            <Stamp kind="imported" date={fullDate(list.importedAt, region)} />
            <span className={styles.was}>{ago(list.importedAt, now)}</span>
          </div>
          <dl className={styles.kv}>
            <div>
              <dd>{formatCount(list.toReadRows)}</dd>
              <dt>to-read</dt>
            </div>
            <div>
              <dd>{formatCount(list.totalRows)}</dd>
              <dt>rows read</dt>
            </div>
            <div>
              <dd className={styles.acc}>{formatCount(list.overlap)}</dd>
              <dt>on 2+ lists</dt>
            </div>
          </dl>
        </section>
      </div>

      <div className={styles.cardWrap} style={{ marginTop: 12 }}>
        <div className={styles.grpFolded}>
          <Link to={wishlistHref(exportOrigin(list.id))} className={styles.row}>
            <span className={styles.ri}>
              <Heart aria-hidden="true" />
            </span>
            <span className={styles.rt}>
              <b>Show these books in Wishlist</b>
              <span>Filters Wishlist to this list</span>
            </span>
            <ChevronRight className={styles.rcv} aria-hidden="true" />
          </Link>
          <button type="button" className={styles.row} onClick={() => setSheet("edit")}>
            <span className={styles.ri} data-tone="acc">
              <RefreshCw aria-hidden="true" />
            </span>
            <span className={styles.rt}>
              <b>Update with a newer file</b>
              <span>Swaps only this list’s books</span>
            </span>
            <ChevronRight className={styles.rcv} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className={styles.tear} aria-hidden="true" />
      <section className={styles.dangerCard} aria-labelledby="remove-h">
        <h2 id="remove-h">Remove list</h2>
        {preview.data ? (
          <RemovalText preview={preview.data} list={list} />
        ) : preview.error ? (
          <p className={styles.consequence}>
            <b>Its books leave your TBR unless they’re on another list.</b>
          </p>
        ) : (
          <Skeleton variant="line" count={1} label="Counting its books" />
        )}
        <Button variant="danger" block icon={<Trash2 aria-hidden="true" />} onClick={() => setSheet("remove")}>
          Remove list…
        </Button>
      </section>

      {sheet === "edit" && (
        <EditListSheet
          open
          onOpenChange={(o) => !o && setSheet(null)}
          list={list}
          others={lists.filter((l: ExportView) => l.id !== list.id)}
          now={now}
          onAdded={(l) => navigate(`/settings/lists/${l.id}`)}
        />
      )}
      {sheet === "remove" && (
        <RemoveListSheet
          open
          onOpenChange={(o) => !o && setSheet(null)}
          list={list}
          onRemoved={(l, p) => {
            toast.show({ message: removedMessage(l, p) });
            // The list page puts focus on its heading (this page and the button are gone).
            navigate("/settings/lists", { replace: true, state: { focus: "heading" } });
          }}
        />
      )}
    </div>
  );
}
