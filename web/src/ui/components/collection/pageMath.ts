/** Page sizes offered on desktop. */
export const PAGE_SIZES = [24, 48, 96] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const DEFAULT_PAGE_SIZE: PageSize = 48;

/** Number of pages for a total (at least 1, so an empty collection still has page 1). */
export function pageCount(total: number, size: number): number {
  return Math.max(1, Math.ceil(Math.max(0, total) / size));
}

/** Clamp a page number into 1..pageCount. */
export function clampPage(page: number, total: number, size: number): number {
  return Math.min(Math.max(1, Math.floor(page)), pageCount(total, size));
}

/** Zero-based offset of a page's first item. */
export function pageOffset(page: number, size: number): number {
  return (Math.max(1, page) - 1) * size;
}

/** The page that contains a zero-based item offset (used to keep the first visible item when the size changes). */
export function pageForOffset(offset: number, size: number): number {
  return Math.floor(Math.max(0, offset) / size) + 1;
}

/** One-based item range shown on a page: { from, to, total }. from = to = 0 when empty. */
export function shownRange(page: number, size: number, total: number): { from: number; to: number; total: number } {
  if (total <= 0) return { from: 0, to: 0, total: 0 };
  const from = Math.min(pageOffset(page, size) + 1, total);
  return { from, to: Math.min(from + size - 1, total), total };
}

const num = new Intl.NumberFormat("en");

/** "Showing 1–48 of 252". */
export function showingText(page: number, size: number, total: number): string {
  const r = shownRange(page, size, total);
  if (r.total === 0) return "Showing 0 of 0";
  return `Showing ${num.format(r.from)}–${num.format(r.to)} of ${num.format(r.total)}`;
}

export type PageToken = number | "start-ellipsis" | "end-ellipsis";

/**
 * Page buttons with ellipses: always the first and last page, `siblings` pages either side of the current one, and
 * an ellipsis only where it hides two or more pages (a lone hidden page is shown instead). The number of tokens is
 * constant (2 * siblings + 5) once there are enough pages, so the control does not jump around.
 */
export function pageTokens(current: number, count: number, siblings = 1): PageToken[] {
  const slots = 2 * siblings + 5;
  const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  if (count <= slots) return range(1, count);
  const page = Math.min(Math.max(1, current), count);
  const left = Math.max(page - siblings, 1);
  const right = Math.min(page + siblings, count);
  const leftDots = left > 3;
  const rightDots = right < count - 2;
  const edge = 3 + 2 * siblings;
  if (!leftDots) return [...range(1, edge), "end-ellipsis", count];
  if (!rightDots) return [1, "start-ellipsis", ...range(count - edge + 1, count)];
  return [1, "start-ellipsis", ...range(left, right), "end-ellipsis", count];
}

/** Parse ?page= (positive integer, default 1). */
export function parsePage(raw: string | null): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

/** Parse ?size= (one of PAGE_SIZES, default 48). */
export function parseSize(raw: string | null): PageSize {
  const n = Number(raw);
  return (PAGE_SIZES as readonly number[]).includes(n) ? (n as PageSize) : DEFAULT_PAGE_SIZE;
}
