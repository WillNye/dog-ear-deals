/**
 * The reading apps a to-read list can come from, and how to export one: the steps, the link, the columns we read,
 * and what to say when a file doesn't work. One guide for setup's import step and Your lists, so they never drift.
 */
import { EXPORT_KIND_LABEL } from "../../../core";
import type { LibraryExportKind, ParseExportError } from "../../../engine/api";

export interface ReadingApp {
  kind: LibraryExportKind;
  /** Card and picker name: "StoryGraph", …, "Spreadsheet". */
  name: string;
  /** Two-letter mark (the spreadsheet uses an icon instead). */
  mark: string | null;
  /** Shelf the export is filtered to ("Want to Read"); for a spreadsheet, the columns it needs. */
  shelf: string;
  /** Inline export steps; `**x**` is bold, " → " is drawn as an arrow (StepText). */
  steps: readonly string[];
  /** "Open Goodreads ↗", when the app has a page for it. */
  link: { label: string; href: string } | null;
  /** "We only read these columns:" */
  columns: readonly string[];
  /** The column that picks the to-read books, highlighted after the others. */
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
    shelf: "Title + Author",
    steps: [
      "Open the sheet in your spreadsheet app. It needs a **Title** and an **Author** column.",
      "Save or export it as a **.csv** file.",
      "Come back and choose it.",
    ],
    link: null,
    columns: ["Title", "Author"],
    filterColumn: null,
  },
];

export const appOf = (kind: LibraryExportKind): ReadingApp => READING_APPS.find((a) => a.kind === kind) ?? READING_APPS[3];

export interface ImportProblem {
  title: string;
  body: string;
}

/** A file that opened but has no to-read books. `skippable` adds "or carry on without it" (setup can move on). */
export function emptyListText(kind: LibraryExportKind, { skippable = false } = {}): ImportProblem {
  const next = skippable ? "Try another file, or carry on without it." : "Try another file.";
  switch (kind) {
    case "storygraph":
      return { title: "Your to-read shelf is empty", body: `Your StoryGraph file opened, but your to-read shelf is empty. ${next}` };
    case "goodreads":
    case "hardcover":
      return { title: "Want to Read is empty", body: `Your ${EXPORT_KIND_LABEL[kind]} file opened, but Want to Read is empty. ${next}` };
    case "custom":
      return { title: "No books in that file", body: `Your spreadsheet opened, but there were no books in it. ${next}` };
  }
}

/** A file that could not be read as an export. */
export function parseErrorText(error: ParseExportError | "kind_mismatch" | string, missing?: readonly string[]): ImportProblem {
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
    case "unterminated_quote":
      return {
        title: "We couldn’t read that file",
        body: "A quote mark in it never closes, so the rows after it can’t be read. Export the file again from your reading app, then choose the new one.",
      };
    default:
      return { title: "We couldn’t read that file", body: "Try again, or choose another file." };
  }
}
