import { RETAILER_FORMAT } from "./codes";
import type { ConcreteFormat, RetailerCode } from "./codes";
import { BookMatchIndex, formatKey, matchKey } from "./match";
import type { EnrichmentNeeds, OwnedBook, TbrBook, TbrBookDraft, WishlistItem } from "./types";

export interface BuildTbrInput {
  items: readonly WishlistItem[];          // in precedence order (WishlistRepo.listForTbr)
  owned: readonly OwnedBook[];             // tracked retailers only
  tracked: readonly RetailerCode[];
}

/** Dedupe (export "any" first, ISBN precedence), loose ownership filter and format rewrite, internal Whispersync copies. */
export function buildTbr(input: BuildTbrInput): TbrBookDraft[] {
  // 1. Dedupe (core inventory §3.2, §3.3). Every "any" entry goes in first, first occurrence wins.
  const merged = new Map<string, WishlistItem>();
  for (const it of input.items) {
    if (it.format !== "any") continue;
    const key = formatKey(it);
    if (!merged.has(key)) merged.set(key, it);
  }
  // Concrete items: skipped when an "any" entry exists; otherwise a later item replaces an earlier one unless the
  // earlier one has an ISBN. Map.set on an existing key keeps the first position.
  for (const it of input.items) {
    if (it.format === "any") continue;
    if (merged.has(formatKey({ ...it, format: "any" }))) continue;
    const key = formatKey(it);
    if (merged.get(key)?.audiobookIsbn) continue;
    merged.set(key, it);
  }

  // 2. Ownership (§6.2), matched loosely. The format is rewritten, never the input item.
  const index = new BookMatchIndex(input.owned);
  const ownedFormats = (b: WishlistItem): Map<ConcreteFormat, RetailerCode> => {
    const formats = new Map<ConcreteFormat, RetailerCode>();
    for (const o of index.matches(b)) formats.set(o.format, o.retailer); // last wins
    return formats;
  };
  const trackedFormats = new Set(input.tracked.map((r) => RETAILER_FORMAT[r]));
  const trackingAudiobooks = trackedFormats.has("audiobook");
  const trackingEbooks = trackedFormats.has("ebook");

  // Owned rows always have a concrete format, so the source's "N/A is owned: drop" branch cannot occur.
  const kept: { item: WishlistItem; format: TbrBookDraft["format"]; owned: Map<ConcreteFormat, RetailerCode> }[] = [];
  for (const it of merged.values()) {
    const owned = ownedFormats(it);
    if (!owned.size) kept.push({ item: it, format: it.format, owned });
    else if (trackingAudiobooks && !owned.has("audiobook")) kept.push({ item: it, format: "audiobook", owned });
    else if (trackingEbooks && !owned.has("ebook")) kept.push({ item: it, format: "ebook", owned });
  }

  const rows: TbrBookDraft[] = kept.map(({ item, format }) => draft(item, format, false));

  // 3. Internal Whispersync copies: Audible pricing needs the Kindle ebook price of audiobook-only books.
  if (input.tracked.includes("audible") && input.tracked.includes("kindle")) {
    const tbrEbooks = new Set(kept.filter((k) => k.format === "ebook").map((k) => matchKey(k.item)));
    for (const { item, format, owned } of kept) {
      if (format !== "audiobook" || tbrEbooks.has(matchKey(item)) || owned.get("ebook") === "kindle") continue;
      rows.push(draft(item, "ebook", true));
    }
  }

  // 4. Two items can end up with the same exact title, authors and format after the rewrite: keep the first.
  const seen = new Set<string>();
  return rows.filter((r) => {
    const key = JSON.stringify([r.title, r.authors, r.format]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function draft(it: WishlistItem, format: TbrBookDraft["format"], isInternal: boolean): TbrBookDraft {
  return {
    title: it.title, authors: it.authors, format, isInternal,
    ebookAsin: it.ebookAsin, audiobookIsbn: it.audiobookIsbn, imageUrl: it.imageUrl,
  };
}

/**
 * Which one-time lookups a TBR book still needs (core inventory §3.5 step 4). The Libro.fm list price is looked up
 * when Libro.fm is tracked without Audible or Chirp, as in the desktop app (`_requires_audiobook_list_price`). Kobo
 * audiobooks do not count: Kobo may not carry the book, and Libro.fm's list would then fall back to its current price.
 */
export function enrichmentNeeds(b: TbrBook, tracked: readonly RetailerCode[]): EnrichmentNeeds {
  const has = (r: RetailerCode) => tracked.includes(r);
  const libroOnly = has("librofm") && !has("audible") && !has("chirp");
  return {
    ebookAsin: has("kindle") && b.format !== "audiobook" && b.ebookAsin === null,
    audiobookIsbn: has("librofm") && b.format !== "ebook" && b.audiobookIsbn === null,
    audiobookListPrice: libroOnly && b.format !== "ebook" && b.audiobookListPrice === null,
  };
}
