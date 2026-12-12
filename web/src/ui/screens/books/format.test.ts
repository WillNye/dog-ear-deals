import { describe, expect, it } from "vitest";
import type { RetailerReadiness, SyncStatus } from "../../../engine/api";
import { ago, bookPrice, callNumber, encodeBookKey, formatMoney } from "./format";
import { sourceLabel, sourceStatus } from "./status";

const HOUR = 3_600_000;

describe("format", () => {
  it("encodes the book route key as base64url JSON [title, authors], UTF-8 safe", () => {
    const key = encodeBookKey({ title: "Café Ünïcode/Notes?", authors: "Zoë Ōta" });
    expect(key).toMatch(/^[A-Za-z0-9_-]+$/);
    const b64 = key.replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
    expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual(["Café Ünïcode/Notes?", "Zoë Ōta"]);
  });

  it("formats minor units per currency and region", () => {
    expect(formatMoney({ amount: 499, currency: "USD" }, "us")).toBe("$4.99");
    expect(formatMoney({ amount: 1099, currency: "CAD" }, "us")).toBe("CA$10.99");
    expect(formatMoney({ amount: 800, currency: "JPY" }, "jp")).toMatch(/800/);
  });

  it("shows a converted price as ≈ display (charged)", () => {
    const p = bookPrice(
      {
        charged: { amount: 799, currency: "USD" }, display: { amount: 630, currency: "GBP" }, converted: true,
        unconvertible: false, ratesDate: null,
      },
      73,
      "uk",
    );
    expect(p).toEqual({ amount: "£6.30", original: "US$7.99", discount: "73% off" });
  });

  it("says how long ago", () => {
    const now = Date.UTC(2026, 11, 11, 12);
    expect(ago(now - 20_000, now)).toBe("just now");
    expect(ago(now - 5 * 60_000, now)).toBe("5m ago");
    expect(ago(now - 2 * HOUR, now)).toBe("2h ago");
    expect(ago(now - 26 * HOUR, now)).toBe("1d ago");
    expect(ago(Date.UTC(2026, 10, 2, 12), now)).toBe("on Nov 2");
  });

  it("makes a shelf tag from the store and the first author's surname", () => {
    expect(callNumber("Audible", "Owen Pryce")).toEqual({ shelf: "AUD", mark: "PRY" });
    expect(callNumber("Kindle", "Theo Fairweather, Oren Tanaka")).toEqual({ shelf: "KIN", mark: "FAI" });
    expect(callNumber("Libro.fm", "Zoë Ōta")).toEqual({ shelf: "LIB", mark: "OTA" });
  });
});

describe("source status", () => {
  const now = Date.UTC(2026, 11, 11, 12);
  const ok: SyncStatus = { retailer: "audible", lastOkAt: now - 2 * HOUR, lastFullOkAt: null, lastAttemptAt: now - 2 * HOUR, lastAttemptOk: true, details: null };
  const ready: RetailerReadiness = { retailer: "audible", provider: "amazon", tracked: true, status: "ready" };

  it("labels sources", () => {
    expect(sourceLabel("kobo_ebook", "wishlist")).toBe("Kobo wishlist");
    expect(sourceLabel("kobo_ebook", "library")).toBe("Kobo eBooks library");
    expect(sourceLabel("librofm", "wishlist")).toBe("Libro.fm wishlist");
  });

  it("prefers live progress, then what blocks the source, then when it last synced", () => {
    const lane = { retailer: "audible" as const, phase: "library" as const, done: 1240, total: null, deals: 0, note: null };
    expect(sourceStatus("library", ok, ready, lane, now)).toEqual({ tone: "busy", text: "1,240 books so far…", progress: null });
    expect(sourceStatus("wishlist", ok, ready, { ...lane, phase: "wishlist", done: 23 }, now).text).toBe("Syncing… 23 so far");
    expect(sourceStatus("library", ok, { ...ready, status: "expired" }, null, now)).toEqual({ tone: "error", text: "Sign-in expired" });
    expect(sourceStatus("library", undefined, { ...ready, status: "anonymous" }, null, now).text).toBe("Ownership unknown");
    expect(sourceStatus("library", { ...ok, lastOkAt: null, lastAttemptOk: null }, ready, null, now).text).toBe("Never synced");
    expect(sourceStatus("library", { ...ok, lastAttemptAt: now - HOUR, lastAttemptOk: false }, ready, null, now)).toEqual({
      tone: "warn",
      text: "Sync failed 1h ago",
    });
    expect(sourceStatus("wishlist", ok, ready, null, now)).toEqual({ tone: "ok", text: "Last synced 2h ago" });
  });
});
