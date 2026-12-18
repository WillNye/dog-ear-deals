/** Plain-object builders with defaults (contract §5.2, plus aTbrBook). The default book is Dune by Frank Herbert. */
import type * as C from "../../core";
import { T0 } from "./testDb";

export function aWishlistItem(p: Partial<C.WishlistItem> = {}): C.WishlistItem {
  return {
    origin: "export:1", title: "Dune", authors: "Frank Herbert", format: "any",
    audiobookIsbn: null, ebookAsin: null, imageUrl: null, firstSeen: T0, lastSeen: T0,
    ...p,
  };
}

export function anOwnedBook(p: Partial<C.OwnedBook> = {}): C.OwnedBook {
  return {
    retailer: "audible", title: "Dune", authors: "Frank Herbert", format: "audiobook",
    ebookAsin: null, audiobookIsbn: null, imageUrl: null, firstSeen: T0, lastSeen: T0,
    ...p,
  };
}

export function anObservation(p: Partial<C.NewObservation> = {}): C.NewObservation {
  return {
    runId: 1, retailer: "audible", title: "Dune", authors: "Frank Herbert", format: "audiobook",
    currency: "USD", listPrice: 2000, currentPrice: 500, observedAt: T0,
    isInternal: false, isHeartbeat: false, productUrl: null, customDeal: null,
    ...p,
  };
}

/** `totalRows` defaults to `toRead.length`. */
export function aParsedExport(p: Partial<C.ParsedExport> = {}): C.ParsedExport {
  const toRead = p.toRead ?? [{ title: "Dune", authors: "Frank Herbert" }];
  return {
    kind: "goodreads", headers: ["Title", "Author", "Additional Authors", "Bookshelves"],
    totalRows: toRead.length, toRead, notToRead: [], skippedRows: 0,
    ...p,
  };
}

/** Format any, not internal, nothing enriched. */
export function aTbrBook(p: Partial<C.TbrBook> = {}): C.TbrBook {
  return {
    title: "Dune", authors: "Frank Herbert", format: "any", isInternal: false,
    ebookAsin: null, audiobookIsbn: null, imageUrl: null, audiobookListPrice: null, enrichedAt: null,
    ...p,
  };
}
