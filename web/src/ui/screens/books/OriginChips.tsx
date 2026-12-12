import { FileText, Heart, Sheet } from "lucide-react";
import type { LibraryExportKind, OriginView } from "../../../engine/api";
import styles from "./books.module.css";

/** Chirp's wishlist query only returns books that are on sale right now. */
export const CHIRP_NOTE = "Chirp imports only books on sale.";
export const CHIRP_ORIGIN = "retailer:chirp";

/** Where each book came from: exports get a file glyph (spreadsheets a sheet), wishlists a heart. */
export function OriginChips({
  origins,
  exportKinds,
}: {
  origins: OriginView[];
  /** export id → kind, for the spreadsheet glyph. */
  exportKinds: ReadonlyMap<number, LibraryExportKind>;
}) {
  if (origins.length === 0) return null;
  const chirp = origins.some((o) => o.origin === CHIRP_ORIGIN);
  return (
    <>
      <ul className={styles.ogs} aria-label="On your lists">
        {origins.map((o) => {
          const kind = o.kind === "export" ? exportKinds.get(Number(o.origin.slice(7))) : undefined;
          const Icon = o.kind === "retailer" ? Heart : kind === "custom" ? Sheet : FileText;
          return (
            <li key={o.origin} className={styles.og}>
              <Icon aria-hidden="true" />
              {o.label}
            </li>
          );
        })}
      </ul>
      {chirp && <p className={styles.chirpNote}>{CHIRP_NOTE}</p>}
    </>
  );
}
