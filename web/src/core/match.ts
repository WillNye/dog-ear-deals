import { canonicalMatchTitle, creditedAuthors, normalizeAuthors } from "./text/normalize";
import { isMatchingAuthors } from "./text/ratio";
import type { BookKey, FormattedBookKey, ObservationKey, RetailerBookKey } from "./types";

const SEP = "\u001f";

/** Strict dedupe key: title + "\u001f" + normalizeAuthors(authors).join(","). */
export function matchKey(b: BookKey): string {
  return b.title + SEP + normalizeAuthors(b.authors).join(",");
}

/** matchKey + "\u001f" + format. */
export function formatKey(b: FormattedBookKey): string {
  return matchKey(b) + SEP + b.format;
}

/** JSON.stringify([title, authors, retailer, format]): exact, not normalized. */
export function observationKey(k: RetailerBookKey): ObservationKey {
  return JSON.stringify([k.title, k.authors, k.retailer, k.format]);
}

/** JSON.stringify([title, authors]) (book_pref, covers). */
export function exactKey(b: BookKey): string {
  return JSON.stringify([b.title, b.authors]);
}

/** base64url (no padding) of the UTF-8 JSON [title, authors], for /#/book/:key. */
export function encodeBookKey(b: BookKey): string {
  const bytes = new TextEncoder().encode(JSON.stringify([b.title, b.authors]));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The reverse of encodeBookKey; null for anything that is not base64url of a JSON pair of strings. */
export function decodeBookKey(s: string): BookKey | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const binary = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const v: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== "string" || typeof v[1] !== "string") return null;
    return { title: v[0], authors: v[1] };
  } catch {
    return null;
  }
}

/**
 * Loose book matching (`book_match.BookMatchIndex`, core inventory §4.2). The strict matchKey is the fast path; a
 * candidate with the same canonicalMatchTitle also matches when its credited authors are at least 80% similar.
 * Items are expected to hold strictly normalized titles, as a Book does.
 */
export class BookMatchIndex<T extends BookKey> {
  private readonly exact = new Map<string, T[]>();
  private readonly byTitle = new Map<string, { credited: string[]; item: T }[]>();

  constructor(items?: Iterable<T>) {
    if (items) for (const item of items) this.add(item);
  }

  add(item: T): void {
    push(this.exact, matchKey(item), item);
    push(this.byTitle, canonicalMatchTitle(item.title), { credited: creditedAuthors(item.authors), item });
  }

  /** Exact hits first, then loose ones, in insertion order. Never repeats an item (Decision 3). */
  matches(q: BookKey): T[] {
    const seen = new Set<T>();
    const results: T[] = [];
    for (const item of this.exact.get(matchKey(q)) ?? []) {
      if (!seen.has(item)) {
        seen.add(item);
        results.push(item);
      }
    }
    const candidates = this.byTitle.get(canonicalMatchTitle(q.title));
    if (!candidates?.length) return results;
    const credited = creditedAuthors(q.authors);
    if (!credited.length) return results;
    for (const { credited: theirs, item } of candidates) {
      if (seen.has(item) || !theirs.length || !isMatchingAuthors(credited, theirs)) continue;
      seen.add(item);
      results.push(item);
    }
    return results;
  }

  has(q: BookKey): boolean {
    return this.matches(q).length > 0;
  }
}

function push<V>(map: Map<string, V[]>, key: string, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
