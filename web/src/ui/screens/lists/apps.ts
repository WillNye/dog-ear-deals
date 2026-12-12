import { EXPORT_KIND_LABEL } from "../../../core";
import type { LibraryExportKind, ParseExportError, WishlistOrigin } from "../../../engine/api";

/**
 * One reading app the user can export a to-read list from. The steps, links and columns match onboarding's import
 * step (screens/onboarding/ImportStep.tsx), whose guide isn't exported; keep the two in step.
 */
export interface ReadingApp {
  kind: LibraryExportKind;
  /** Card and picker name. The custom kind is "Spreadsheet". */
  name: string;
  /** Two-letter mark (the spreadsheet uses an icon instead). */
  mark: string | null;
  /** Shelf the export is filtered to, shown under the name in the picker ("Want to Read"). */
  shelf: string;
  /** Inline export steps; `**x**` is bold, " → " is drawn as an arrow. */
  steps: string[];
  /** "Open Goodreads ↗" link, when the app has a page for it. */
  link: { label: string; href: string } | null;
  /** "We only read these columns:"; the last one is highlighted when it is a filter. */
  columns: string[];
  filterColumn: string | null;
}

export const READING_APPS: readonly ReadingApp[] = [
  {
    kind: "storygraph",
    name: EXPORT_KIND_LABEL.storygraph,
    mark: "SG",
    shelf: "to-read shelf",
    steps: ["Open StoryGraph → **Manage Account** → **Export**.", "Download the file. It arrives as a .csv.", "Come back and choose it."],
    link: { label: "Open StoryGraph", href: "https://app.thestorygraph.com/user-export" },
    columns: ["Title", "Authors"],
    filterColumn: "Read Status = to-read",
  },
  {
    kind: "goodreads",
    name: EXPORT_KIND_LABEL.goodreads,
    mark: "GR",
    shelf: "Want to Read",
    steps: ["Open Goodreads → **My Books** → **Import and export**.", "Tap **Export library**, then download it.", "Come back and choose it."],
    link: { label: "Open Goodreads", href: "https://www.goodreads.com/review/import" },
    columns: ["Title", "Author"],
    filterColumn: "Exclusive Shelf = to-read",
  },
  {
    kind: "hardcover",
    name: EXPORT_KIND_LABEL.hardcover,
    mark: "HC",
    shelf: "Want to Read",
    steps: ["Open Hardcover → **Settings** → **Account** → **Export**.", "Download the file. It arrives as a .csv.", "Come back and choose it."],
    link: { label: "Open Hardcover", href: "https://hardcover.app/account" },
    columns: ["Title", "Author"],
    filterColumn: "Status = Want to Read",
  },
  {
    kind: "custom",
    name: EXPORT_KIND_LABEL.custom,
    mark: null,
    shelf: "Title + Author columns",
    steps: ["Open the sheet in your spreadsheet app. It needs a **Title** and an **Author** column.", "Save or export it as a **.csv** file.", "Come back and choose it."],
    link: null,
    columns: ["Title", "Author"],
    filterColumn: null,
  },
];

export const appOf = (kind: LibraryExportKind): ReadingApp => READING_APPS.find((a) => a.kind === kind) ?? READING_APPS[3];

/**
 * The Wishlist filtered to one origin: `/wishlist?origin=export:<id>`, the param the Wishlist reads. Origins are
 * `export:<digits>` or `retailer:<code>`, so they need no escaping.
 */
export const wishlistHref = (origin: WishlistOrigin) => `/wishlist?origin=${origin}`;
export const exportOrigin = (id: number): WishlistOrigin => `export:${id}`;

/** Copy for a file that could not be read. */
export function parseErrorText(error: ParseExportError | "kind_mismatch" | string, missing?: string[]): { title: string; body: string } {
  switch (error) {
    case "missing_columns":
      return {
        title: "File not recognised",
        body: missing?.length
          ? `This doesn’t look like a reading-app export. We need Title and Author columns, and this file has no ${missing.join(" or ")} column.`
          : "This doesn’t look like a reading-app export. We need Title and Author columns.",
      };
    case "empty":
      return { title: "That file is empty", body: "It opened, but there are no books in it. Try another file." };
    case "not_csv":
      return { title: "File not recognised", body: "This doesn’t look like a reading-app export. Choose the .csv file your app gave you." };
    default:
      return { title: "We couldn’t read that file", body: "Try again, or choose another file." };
  }
}
