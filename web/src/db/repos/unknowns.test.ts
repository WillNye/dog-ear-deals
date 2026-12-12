// @vitest-environment node
import { describe, expect, it } from "vitest";
import { UNKNOWN_TTL_MS, observationKey } from "../../core";
import { seed } from "../testing/seed";
import { T0, openTestDatabase } from "../testing/testDb";

const DUNE = { retailer: "audible", title: "Dune", authors: "Frank Herbert", format: "audiobook" } as const;
const EMMA = { retailer: "kindle", title: "Emma", authors: "Jane Austen", format: "ebook" } as const;

describe("UnknownRepo", () => {
  it("activeKeys expires rows at exactly 7 days", async () => {
    const db = await openTestDatabase();
    seed(db).unknown(
      { ...DUNE, markedAt: T0 - UNKNOWN_TTL_MS },
      { ...EMMA, markedAt: T0 - UNKNOWN_TTL_MS + 1 },
    );
    expect(db.unknowns.activeKeys(T0)).toEqual(new Set([observationKey(EMMA)]));
  });

  it("add refreshes markedAt for an existing key", async () => {
    const db = await openTestDatabase();
    db.unknowns.add([DUNE, EMMA], T0 - UNKNOWN_TTL_MS);
    db.unknowns.add([DUNE], T0 - 1000);
    expect(db.sql.all("SELECT retailer, title, marked_at FROM unknown_book ORDER BY retailer")).toEqual([
      { retailer: "audible", title: "Dune", marked_at: T0 - 1000 },
      { retailer: "kindle", title: "Emma", marked_at: T0 - UNKNOWN_TTL_MS },
    ]);
    expect(db.unknowns.activeKeys(T0)).toEqual(new Set([observationKey(DUNE)]));
  });

  it("clear removes everything", async () => {
    const db = await openTestDatabase();
    db.unknowns.add([DUNE, EMMA], T0);
    db.unknowns.clear();
    expect(db.sql.value("SELECT count(*) FROM unknown_book")).toBe(0);
    expect(db.unknowns.activeKeys(T0).size).toBe(0);
  });
});
