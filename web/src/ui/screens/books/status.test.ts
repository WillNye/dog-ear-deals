import { describe, expect, it } from "vitest";
import type { RetailerCode, RetailerReadiness, SyncStatus } from "../../../engine/api";
import { RETAILER_PROVIDER } from "../../../core";
import { wishlistSources } from "./status";

const sync = (retailer: RetailerCode, lastAttemptAt: number | null): SyncStatus => ({
  retailer, lastOkAt: lastAttemptAt, lastFullOkAt: null, lastAttemptAt, lastAttemptOk: lastAttemptAt === null ? null : true, details: null,
});
const ready = (tracked: Partial<Record<RetailerCode, boolean>>) =>
  new Map(Object.entries(tracked).map(([r, t]) => [r as RetailerCode, {
    retailer: r as RetailerCode, provider: RETAILER_PROVIDER[r as RetailerCode], tracked: t, status: "ready",
  } satisfies RetailerReadiness]));

describe("wishlistSources", () => {
  it("shows Kobo once, from the tracked Kobo store when only the later one is tracked", () => {
    const statuses = [sync("kobo_ebook", 1_000), sync("kobo_audiobook", 2_000)];
    const shown = wishlistSources(statuses, ready({ kobo_ebook: false, kobo_audiobook: true }));
    expect(shown).toEqual([statuses[1]]);
  });

  it("keeps the first Kobo entry when both or neither are tracked", () => {
    const statuses = [sync("kobo_ebook", 1_000), sync("kobo_audiobook", 2_000)];
    expect(wishlistSources(statuses, ready({ kobo_ebook: true, kobo_audiobook: true }))).toEqual([statuses[0]]);
    expect(wishlistSources(statuses, ready({ kobo_ebook: false, kobo_audiobook: false }))).toEqual([statuses[0]]);
  });

  it("drops Kindle (no wishlist) and untracked stores never synced", () => {
    const statuses = [sync("kindle", 1_000), sync("librofm", null), sync("audible", 1_000)];
    expect(wishlistSources(statuses, ready({ kindle: true, librofm: false, audible: false }))).toEqual([statuses[2]]);
  });
});
