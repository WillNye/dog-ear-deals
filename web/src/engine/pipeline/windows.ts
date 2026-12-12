import { FULL_LIBRARY_RESYNC_MS, LIBRARY_REUSE_MS, RETAILERS, WISHLIST_REUSE_MS } from "../../core";
import type { RetailerCode, SyncStatus } from "../../core";
import type { Connection } from "../../db";
import { LIBRARY_INCREMENTAL, LIBRARY_OP, libraryArgs, OPS, WISHLIST_OP } from "../ops/catalog";
import type { OpName } from "../ops/catalog";
import type { LibraryTask } from "./libraries";
import type { WishlistTask } from "./wishlists";

function group(retailers: readonly RetailerCode[], opOf: (r: RetailerCode) => OpName | undefined): Map<OpName, RetailerCode[]> {
  const out = new Map<OpName, RetailerCode[]>();
  for (const r of RETAILERS) {
    if (!retailers.includes(r)) continue;
    const op = opOf(r);
    if (!op) continue;
    out.set(op, [...(out.get(op) ?? []), r]);
  }
  return out;
}

export function planLibraries(o: {
  retailers: readonly RetailerCode[]; connections: readonly Connection[]; status: readonly SyncStatus[];
  hasStoredCopy(r: RetailerCode): boolean; now: number; inRun: boolean;
}): LibraryTask[] {
  const st = (r: RetailerCode): SyncStatus | undefined => o.status.find((s) => s.retailer === r);
  const tasks: LibraryTask[] = [];
  for (const [op, members] of group(o.retailers, (r) => LIBRARY_OP[r])) {
    const due = o.inRun || members.some((r) => {
      const last = st(r)?.lastOkAt ?? null;
      return last === null || o.now - last >= LIBRARY_REUSE_MS;
    });
    if (!due) continue;
    const provider = OPS[op].provider;
    if (provider === null) continue;
    const markers = o.connections.find((c) => c.provider === provider)?.markers ?? {};
    const inc = LIBRARY_INCREMENTAL[op];
    const markerMissing = !inc || markers[inc.marker] === undefined || markers[inc.marker] === null;
    const full = markerMissing || members.some((r) => {
      const lastFull = st(r)?.lastFullOkAt ?? null;
      return lastFull === null || o.now - lastFull >= FULL_LIBRARY_RESYNC_MS || !o.hasStoredCopy(r);
    });
    const kind = full ? "full" : "incremental";
    tasks.push({ provider, op, retailers: members, kind, args: libraryArgs(op, kind, markers) });
  }
  return tasks;
}

export function planWishlists(o: { retailers: readonly RetailerCode[]; status: readonly SyncStatus[]; now: number }):
  { tasks: WishlistTask[]; reused: RetailerCode[] } {
  const reused: RetailerCode[] = [];
  const dueRetailers: RetailerCode[] = [];
  for (const r of RETAILERS) {
    if (!o.retailers.includes(r) || !WISHLIST_OP[r]) continue;
    const last = o.status.find((s) => s.retailer === r)?.lastOkAt ?? null;
    if (last === null || o.now - last >= WISHLIST_REUSE_MS) dueRetailers.push(r); else reused.push(r);
  }
  const tasks: WishlistTask[] = [];
  for (const [op, members] of group(dueRetailers, (r) => WISHLIST_OP[r])) {
    const provider = OPS[op].provider;
    if (provider !== null) tasks.push({ provider, op, retailers: members });
  }
  return { tasks, reused };
}
