import { describe, expect, it } from "vitest";
import { RETAILERS, WISHLIST_RETAILERS } from "../../core";
import { EngineError } from "../env";
import { aTbrBook } from "../../db/testing/builders";
import {
  LIBRARY_OP, OPS, PRICE_OP, PROVIDERS, QUERY_KEY_PATTERN, WISHLIST_OP, bookArg, libraryArgs, lookupArgs, priceArgs,
  priceKey, queryKey, searchable, bookBatches, KINDLE_PRICE_BATCH, TOKEN_ALLOWANCE_BYTES,
} from "./catalog";
import { CONTINUATION_HEADROOM_BYTES, MAX_REQUEST_BYTES, requestBytes } from "../../transport/batching";
import { throwIfFatal } from "./types";

describe("op catalog", () => {
  it("libraryArgs sends the marker only for incremental syncs", () => {
    expect(libraryArgs("kobo.library", "full", { koboSyncToken: "s1" })).toEqual({});
    expect(libraryArgs("kobo.library", "incremental", { koboSyncToken: "s1" })).toEqual({ syncToken: "s1" });
    expect(libraryArgs("kindle.library", "incremental", { kindleNewestAsin: "B0X" })).toEqual({ since: "B0X" });
    expect(libraryArgs("audible.library", "incremental", { audibleSince: 1_700_000_000_000 })).toEqual({ since: 1_700_000_000_000 });
    expect(libraryArgs("chirp.library", "incremental", {})).toEqual({});
  });
  it("libraryArgs sends nothing when the marker is missing", () => {
    expect(libraryArgs("kobo.library", "incremental", {})).toEqual({});
    expect(libraryArgs("kobo.library", "incremental", { koboSyncToken: null })).toEqual({});
  });
  it("sign-in ops are not idempotent and need no stored tokens", () => {
    for (const op of ["amazon.register", "chirp.signIn", "librofm.signIn", "kobo.activateStart", "kobo.activatePoll"] as const)
      expect(OPS[op]).toMatchObject({ idempotent: false, tokens: "none" });
    expect(OPS["chirp.search"]).toMatchObject({ tokens: "optional", idempotent: true, provider: "chirp" });
    expect(WISHLIST_OP.kindle).toBeUndefined();
    // core's WISHLIST_RETAILERS (what the UI and the gate read) names exactly the retailers with a wishlist op.
    expect(RETAILERS.filter((r) => WISHLIST_OP[r])).toEqual([...WISHLIST_RETAILERS]);
  });
  it("derives providers from the op prefix", () => {
    expect(OPS["audible.search"].provider).toBe("amazon");
    expect(OPS["kindle.price"].provider).toBe("amazon");
    expect(OPS["amazon.deregister"]).toMatchObject({ provider: "amazon", tokens: "required", idempotent: false });
    expect(OPS["kobo.library"].provider).toBe("kobo");
    expect(OPS["system.ping"]).toMatchObject({ provider: null, tokens: "none", idempotent: true });
    expect(Object.values(OPS).every((s) => s.v === 1)).toBe(true);
    expect(PROVIDERS).toEqual(["amazon", "chirp", "librofm", "kobo"]);
  });
  it("maps retailers to their price and library ops", () => {
    expect(PRICE_OP).toEqual({ audible: "audible.search", kindle: "kindle.price", chirp: "chirp.search",
      librofm: "librofm.price", kobo_ebook: "kobo.search", kobo_audiobook: "kobo.search" });
    expect(LIBRARY_OP.kobo_audiobook).toBe("kobo.library");
    expect(LIBRARY_OP.librofm).toBe("librofm.library");
    expect(WISHLIST_OP.kobo_ebook).toBe("kobo.wishlist");
  });
  it("throwIfFatal throws an EngineError whose message starts with the code", () => {
    const fail = { ok: false as const, code: "disabled" as const, retryable: false, cursor: null, items: 0, warnings: [] };
    expect(() => throwIfFatal(fail)).toThrowError(/^disabled/);
    expect(() => throwIfFatal({ ...fail, code: "throttled" })).not.toThrow();
    expect(() => throwIfFatal({ ...fail, code: "session_invalid" })).toThrowError(EngineError);
  });
  it("queryKey is deterministic, fits Plan 2's key pattern and tells formats apart", () => {
    const b = { title: "Dune: a very long title, with commas \u001f and ünïcode ".repeat(5), authors: "Frank Herbert", format: "ebook" as const };
    expect(queryKey(b)).toMatch(QUERY_KEY_PATTERN); expect(queryKey(b)).toBe(queryKey({ ...b }));
    expect(queryKey(b)).not.toBe(queryKey({ ...b, format: "audiobook" }));
    expect(queryKey(b)).not.toBe(queryKey({ ...b, authors: "Herbert, Frank" }));
  });
  it("bookArg sends only key, title and authors, cut to Plan 2's limits", () => {
    const b = aTbrBook({ title: "T".repeat(301), authors: "A".repeat(501), ebookAsin: "B0AAAAAAAA" });
    expect(bookArg(b)).toEqual({ key: queryKey(b), title: "T".repeat(300), authors: "A".repeat(500) });
  });
  it("priceArgs builds each op's batch args", () => {
    const a = aTbrBook({ title: "A", ebookAsin: "B0AAAAAAAA", audiobookIsbn: "9781250313188" });
    const b = aTbrBook({ title: "B", ebookAsin: "B0AAAAAAAA", audiobookIsbn: "030640615X" });
    const c = aTbrBook({ title: "C", ebookAsin: "bad", audiobookIsbn: "97812" });
    expect(priceArgs("kindle", [a, b, c])).toEqual({ asins: ["B0AAAAAAAA"] });
    expect(priceArgs("librofm", [a, b, c])).toEqual({ isbns: ["9781250313188", "030640615X"] });
    expect(priceArgs("kobo_audiobook", [a])).toEqual({ books: [bookArg(a)], format: "audiobook" });
    expect(priceArgs("chirp", [a, a])).toEqual({ books: [bookArg(a)] });
    expect(lookupArgs([a, b])).toEqual({ books: [bookArg(a), bookArg(b)] });
    expect(priceKey("kindle", c)).toBeNull(); expect(priceKey("audible", c)).toBe(queryKey(c));
  });
  it("Kindle price batches carry KINDLE_PRICE_BATCH (100) ASINs, one full offers request at the proxy; other ops stay at 50", () => {
    expect(KINDLE_PRICE_BATCH).toBe(100);
    const asins = Array.from({ length: 250 }, (_, i) => `B${String(i).padStart(9, "0")}`);
    expect(bookBatches("kindle.price", asins, (b) => ({ asins: b }), "us").map((b) => b.length)).toEqual([100, 100, 50]);
    const isbns = Array.from({ length: 120 }, (_, i) => String(9_790_000_000_000 + i));
    expect(bookBatches("librofm.price", isbns, (b) => ({ isbns: b }), "us").map((b) => b.length)).toEqual([50, 50, 20]);
    expect(bookBatches("kindle.findAsins", asins.map((a) => aTbrBook({ title: a, authors: "A" })), (bs) => lookupArgs(bs), "us")
      .map((b) => b.length)).toEqual([50, 50, 50, 50, 50]);
  });
  it("bookBatches bounds a batch by BOOKS_PER_OP and by request bytes, keeping room for tokens", () => {
    const plain = Array.from({ length: 120 }, (_, i) => aTbrBook({ title: `Book ${i}`, authors: "A" }));
    expect(bookBatches("chirp.search", plain, (bs) => lookupArgs(bs), "us").map((b) => b.length)).toEqual([50, 50, 20]);
    // Long CJK titles and authors: 3 bytes a character on the wire. 50 of them would be a 413.
    const cjk = Array.from({ length: 50 }, (_, i) => aTbrBook({ title: `${i}${"書".repeat(299)}`, authors: "著".repeat(500) }));
    const batches = bookBatches("chirp.search", cjk, (bs) => lookupArgs(bs), "us");
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.flat()).toEqual(cjk);
    for (const b of batches) {
      const bytes = requestBytes({ op: "chirp.search", v: 1, locale: "us", args: lookupArgs(b), cursor: null });
      expect(bytes).toBeLessThanOrEqual(MAX_REQUEST_BYTES - CONTINUATION_HEADROOM_BYTES - TOKEN_ALLOWANCE_BYTES);
    }
  });
  it("a book with an empty title is never sent (Plan 2 rejects the whole batch), so it can't be priced or looked up", () => {
    const ok = aTbrBook({ title: "A" }); const empty = aTbrBook({ title: "" });
    expect(searchable(ok)).toBe(true); expect(searchable(empty)).toBe(false);
    expect(lookupArgs([empty, ok])).toEqual({ books: [bookArg(ok)] });
    expect(priceArgs("chirp", [empty, ok])).toEqual({ books: [bookArg(ok)] });
    expect(priceKey("chirp", empty)).toBeNull(); expect(priceKey("kobo_ebook", empty)).toBeNull();
  });
});
