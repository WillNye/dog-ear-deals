import type { Views } from "../api";
import type { DbContext } from "../context";
import { bookViews } from "./book";
import { dealsViews } from "./deals";
import { exportViews } from "./exports";
import { libraryViews } from "./library";
import { wishlistViews } from "./wishlist";

/**
 * Combines the five view groups. Members are forwarded by name so each group's methods keep their receiver.
 */
export function createViews(ctx: DbContext): Views {
  const deals = dealsViews(ctx);
  const book = bookViews(ctx);
  const wishlist = wishlistViews(ctx);
  const exports = exportViews(ctx);
  const library = libraryViews(ctx);
  return {
    deals: (q) => deals.deals(q),
    offersForRun: (runId) => deals.offersForRun(runId),
    book: (key, o) => book.book(key, o),
    wishlist: (q) => wishlist.wishlist(q),
    tbrTotals: () => wishlist.tbrTotals(),
    exports: () => exports.exports(),
    exportRemovalPreview: (id) => exports.exportRemovalPreview(id),
    library: (q) => library.library(q),
    librarySummary: () => library.librarySummary(),
  };
}
