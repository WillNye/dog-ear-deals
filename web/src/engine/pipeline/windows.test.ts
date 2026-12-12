import { expect, it } from "vitest";
import { FULL_LIBRARY_RESYNC_MS, LIBRARY_REUSE_MS, WISHLIST_REUSE_MS } from "../../core";
import type { RetailerCode, SyncStatus } from "../../core";
import type { Connection } from "../../db";
import { T0 } from "../testing/fakes";
import { planLibraries, planWishlists } from "./windows";

const st = (retailer: RetailerCode, lastOkAt: number | null, lastFullOkAt: number | null = lastOkAt): SyncStatus =>
  ({ retailer, lastOkAt, lastFullOkAt, lastAttemptAt: lastOkAt, lastAttemptOk: true, details: null });
const koboConn = { provider: "kobo", state: "connected", label: null, locale: "us", updatedAt: 0, markers: { koboSyncToken: "s1" } } as Connection;

it("groups kobo retailers into one incremental task with the sync token", () => {
  const t = planLibraries({ retailers: ["kobo_ebook", "kobo_audiobook"], connections: [koboConn], status: [st("kobo_ebook", T0 - 1), st("kobo_audiobook", T0 - 1)],
    hasStoredCopy: () => true, now: T0, inRun: true });
  expect(t).toEqual([{ provider: "kobo", op: "kobo.library", retailers: ["kobo_ebook", "kobo_audiobook"], kind: "incremental", args: { syncToken: "s1" } }]);
});
it("goes full weekly, without a marker, or without a stored copy", () => {
  const base = { retailers: ["kobo_ebook"] as RetailerCode[], connections: [koboConn], hasStoredCopy: () => true, now: T0, inRun: true };
  expect(planLibraries({ ...base, status: [st("kobo_ebook", T0 - 1, T0 - FULL_LIBRARY_RESYNC_MS)] })[0].kind).toBe("full");
  expect(planLibraries({ ...base, connections: [{ ...koboConn, markers: {} }], status: [st("kobo_ebook", T0 - 1)] })[0].kind).toBe("full");
  expect(planLibraries({ ...base, hasStoredCopy: () => false, status: [st("kobo_ebook", T0 - 1)] })[0].kind).toBe("full");
  expect(planLibraries({ ...base, retailers: ["chirp"], status: [st("chirp", T0 - 1)] })[0]).toMatchObject({ kind: "full", args: {} });
});
it("outside a run, reuses libraries inside the window", () => {
  const o = { retailers: ["chirp"] as RetailerCode[], connections: [], hasStoredCopy: () => true, inRun: false };
  expect(planLibraries({ ...o, status: [st("chirp", T0 - LIBRARY_REUSE_MS + 1)], now: T0 })).toEqual([]);
  expect(planLibraries({ ...o, status: [st("chirp", T0 - LIBRARY_REUSE_MS)], now: T0 })).toHaveLength(1);
});
it("wishlists past the window are fetched; others reused; kindle never appears", () => {
  const r = planWishlists({ retailers: ["audible", "kindle", "chirp"], status: [st("audible", T0 - 1), st("chirp", T0 - WISHLIST_REUSE_MS)], now: T0 });
  expect(r).toEqual({ tasks: [{ provider: "chirp", op: "chirp.wishlist", retailers: ["chirp"] }], reused: ["audible"] });
});
it("a never-synced library is due outside a run", () => {
  expect(planLibraries({ retailers: ["chirp"], connections: [], status: [], hasStoredCopy: () => false, now: T0, inRun: false })).toHaveLength(1);
});
