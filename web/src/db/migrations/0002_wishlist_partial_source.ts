import type { Migration } from "./index";

/**
 * `wishlist_item.partial_source` is 1 on a retailer origin's rows when its last upsert came from a source that lists
 * only some of the wishlist (Chirp reports only on-sale books). Housekeeping then expires those rows after
 * RETENTION_ON_SALE_ONLY_MS instead of RETENTION_MS. Existing rows and export rows get 0, and a backup made before
 * this column existed restores with 0.
 */
export const wishlistPartialSource: Migration = {
  version: 2,
  name: "wishlist_partial_source",
  up(db) {
    db.exec("ALTER TABLE wishlist_item ADD COLUMN partial_source INTEGER NOT NULL DEFAULT 0");
  },
};
