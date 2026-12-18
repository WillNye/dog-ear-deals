import { formatKey } from "../../core";
import type { ProviderCode, RetailerCode, WishlistItemInput } from "../../core";
import type { OpName } from "../ops/catalog";
import { decodeOnlyOnSale, decodeWishlistItem } from "../ops/decode";
import { throwIfFatal } from "../ops/types";
import type { RunContext } from "./context";
import { forwardWarnings, handleAuthExpired, settleAll, WARNING_TEXT } from "./libraries";

/** One wishlist op of a check. `planWishlists` (Task 15) builds these. */
export interface WishlistTask { provider: ProviderCode; op: OpName; retailers: RetailerCode[] }

/**
 * Spec §9 step 2: fetches each task concurrently. A failed task keeps the stored items. Retailers in `reused` are
 * inside the reuse window: recorded as reused, with no call.
 */
export async function runWishlists(ctx: RunContext, tasks: readonly WishlistTask[], reused: readonly RetailerCode[]): Promise<void> {
  for (const r of reused) ctx.ledger.retailer(r).wishlist = { count: 0, reused: true };
  await settleAll(tasks.map((t) => runTask(ctx, t)));
}

async function runTask(ctx: RunContext, task: WishlistTask): Promise<void> {
  const byRetailer = new Map<RetailerCode, Map<string, WishlistItemInput>>(task.retailers.map((r) => [r, new Map()]));
  let buffered = 0;
  let malformed = 0;
  let total: number | null = null;
  const report = () => {
    for (const r of task.retailers) ctx.progress.retailer(r, { phase: "wishlist", done: buffered, total });
  };
  report();

  const outcome = await ctx.runOp({ op: task.op, retailer: task.retailers[0], args: {}, signal: ctx.signal }, {
    item(data) {
      const d = decodeWishlistItem(data);
      if (!d) {
        malformed += 1;
        return;
      }
      const items = byRetailer.get(d.retailer);
      if (!items) return;
      const key = formatKey(d.item);
      if (!items.has(key)) buffered += 1;
      items.set(key, d.item);
      report();
    },
    progress(_done, t) {
      total = t;
      report();
    },
  });
  throwIfFatal(outcome);
  const first = task.retailers[0];
  if (malformed > 0) ctx.ledger.warn("malformed_item", WARNING_TEXT.malformed_item(first), first);
  forwardWarnings(ctx, outcome, first);

  const now = ctx.now();
  if (!outcome.ok) {
    if (outcome.code === "aborted") return;
    ctx.db.tx(() => {
      for (const r of task.retailers) {
        ctx.db.wishlist.recordSync({ retailer: r, at: now, ok: false, kind: "full", count: null, details: outcome.code });
      }
    });
    for (const r of task.retailers) {
      ctx.ledger.warn("wishlist_failed", WARNING_TEXT.wishlist_failed(r), r);
      ctx.ledger.partial(r);
    }
    if (outcome.code === "auth_expired") handleAuthExpired(ctx, task.provider, task.retailers);
    return;
  }

  // A list of only the books on sale (Chirp) keeps the others for longer: they went off sale, not off the list.
  const partial = decodeOnlyOnSale(outcome.state);
  ctx.db.tx(() => {
    for (const [r, items] of byRetailer) {
      ctx.db.wishlist.upsertRetailer(r, [...items.values()], now, { partial });
      ctx.db.wishlist.recordSync({ retailer: r, at: now, ok: true, kind: "full", count: items.size, details: null });
    }
  });
  for (const [r, items] of byRetailer) ctx.ledger.retailer(r).wishlist = { count: items.size, reused: false };
}
