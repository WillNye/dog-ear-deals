import type { WishlistOrigin } from "../../../engine/api";

// The reading-app guide (names, steps, columns, error copy) is shared with setup: ui/components/readingApps.

/**
 * The Wishlist filtered to one origin: `/wishlist?origin=export:<id>`, the param the Wishlist reads. Origins are
 * `export:<digits>` or `retailer:<code>`, so they need no escaping.
 */
export const wishlistHref = (origin: WishlistOrigin) => `/wishlist?origin=${origin}`;
export const exportOrigin = (id: number): WishlistOrigin => `export:${id}`;
