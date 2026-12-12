import { describe, expect, it } from "vitest";
import type { OpRequest } from "../schema/generated";
import { fitBatches, MAX_REQUEST_BYTES, requestBytes } from "./batching";

const TOKENS = { amazon: { blob: "t".repeat(6_000) } };
const book = (i: number, title: string) => ({ key: `k${i}`, title, authors: "A. Author" });
const request = (books: unknown[]): OpRequest => ({ op: "kindle.findAsins", v: 1, locale: "jp", args: { books }, tokens: TOKENS });

describe("requestBytes", () => {
  it("counts UTF-8 bytes, not UTF-16 code units", () => {
    const ascii = request([book(1, "a".repeat(300))]);
    const cjk = request([book(1, "語".repeat(300))]);
    expect(requestBytes(cjk) - requestBytes(ascii)).toBe(600); // 3 bytes per CJK character instead of 1
    expect(requestBytes(request([book(1, "📖")])) - requestBytes(request([book(1, "a")]))).toBe(3);
  });
});

describe("fitBatches", () => {
  it("keeps the count limit for short ASCII books", () => {
    const books = Array.from({ length: 120 }, (_, i) => book(i, `Title ${i}`));
    const batches = fitBatches(books, 50, request);
    expect(batches.map((b) => b.length)).toEqual([50, 50, 20]);
    expect(batches.flat()).toEqual(books);
  });

  it("splits long non-ASCII books so every request fits the proxy's byte limit", () => {
    const books = Array.from({ length: 50 }, (_, i) => ({ ...book(i, "語".repeat(300)), authors: "著".repeat(500) }));
    expect(requestBytes(request(books))).toBeGreaterThan(MAX_REQUEST_BYTES); // one 50-book request would be a 413
    const batches = fitBatches(books, 50, request);
    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) expect(requestBytes(request(batch))).toBeLessThanOrEqual(MAX_REQUEST_BYTES - 1_024);
    expect(batches.flat()).toEqual(books);
  });

  it("returns nothing for no units", () => {
    expect(fitBatches([], 50, request)).toEqual([]);
  });

  it("puts a unit too large on its own alone (the transport refuses it)", () => {
    const huge = book(1, "x".repeat(70_000));
    expect(fitBatches([book(0, "a"), huge, book(2, "b")], 50, request)).toEqual([[book(0, "a")], [huge], [book(2, "b")]]);
  });
});
