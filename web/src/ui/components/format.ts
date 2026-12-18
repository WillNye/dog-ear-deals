// Counts, lists and store names as the UI writes them. Money is in ./money.ts.
import { RETAILER_LABEL } from "../../core";
import type { RetailerCode } from "../../engine/api";

const COUNT = new Intl.NumberFormat("en");

/** A count as the UI shows it: "37", "1,240". */
export function formatCount(n: number): string {
  return COUNT.format(n);
}

/** A count and its noun: "1 book", "1,240 books", "2 deals". `many` defaults to `one` + "s". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

/** "Kobo", "Kindle and Kobo", "Audible, Kindle and Kobo". */
export function listJoin(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** A store as cards, sheets and warnings name it: "Kobo" for both Kobo stores (the format is shown beside it). */
export function storeName(r: RetailerCode): string {
  return r === "kobo_ebook" || r === "kobo_audiobook" ? "Kobo" : RETAILER_LABEL[r];
}
