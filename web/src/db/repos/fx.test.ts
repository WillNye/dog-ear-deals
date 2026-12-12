// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { FxRateSet } from "../../core";
import { T0, openTestDatabase } from "../testing/testDb";

const DEC1: FxRateSet = { date: "2026-12-01", perEur: { USD: 1.05, JPY: 160.5 } };
const DEC2: FxRateSet = { date: "2026-12-02", perEur: { USD: 1.06, JPY: 161 } };

describe("FxRepo", () => {
  it("upsert then latest, history ascending and lastFetchedAt", async () => {
    const db = await openTestDatabase();
    expect(db.fx.latest()).toBeNull();
    expect(db.fx.lastFetchedAt()).toBeNull();
    expect(db.fx.history()).toEqual([]);
    db.fx.upsert(DEC2, T0 + 1000);
    db.fx.upsert(DEC1, T0 + 2000);
    expect(db.fx.latest()).toEqual(DEC2);
    expect(db.fx.history()).toEqual([DEC1, DEC2]);
    expect(db.fx.lastFetchedAt()).toBe(T0 + 2000);
  });

  it("upserting the same date replaces its rates", async () => {
    const db = await openTestDatabase();
    db.fx.upsert(DEC1, T0);
    db.fx.upsert({ date: DEC1.date, perEur: { USD: 1.07 } }, T0 + 5000);
    expect(db.fx.history()).toEqual([{ date: DEC1.date, perEur: { USD: 1.07 } }]);
    expect(db.sql.all("SELECT currency, fetched_at FROM fx_rate")).toEqual([{ currency: "USD", fetched_at: T0 + 5000 }]);
  });

  it("never stores EUR", async () => {
    const db = await openTestDatabase();
    db.fx.upsert({ date: DEC1.date, perEur: { EUR: 1, USD: 1.05 } }, T0);
    expect(db.sql.value("SELECT count(*) FROM fx_rate WHERE currency = 'EUR'")).toBe(0);
    expect(db.fx.latest()).toEqual({ date: DEC1.date, perEur: { USD: 1.05 } });
  });

  it("an empty rate set leaves the date's stored rates alone", async () => {
    const db = await openTestDatabase();
    db.fx.upsert(DEC1, T0);
    db.fx.upsert({ date: DEC1.date, perEur: {} }, T0 + 1000);
    db.fx.upsert({ date: DEC1.date, perEur: { EUR: 1 } }, T0 + 2000);
    expect(db.fx.history()).toEqual([DEC1]);
    expect(db.fx.lastFetchedAt()).toBe(T0);
  });

  it("refuses a malformed rate set without touching the stored one", async () => {
    const db = await openTestDatabase();
    db.fx.upsert(DEC1, T0);
    const bad: FxRateSet[] = [
      { date: "1 Dec 2026", perEur: { USD: 1.05 } },
      { date: DEC1.date, perEur: { USD: 0 } },
      { date: DEC1.date, perEur: { USD: Number.NaN } },
      { date: DEC1.date, perEur: { XYZ: 2 } as FxRateSet["perEur"] },
    ];
    for (const r of bad) expect(() => db.fx.upsert(r, T0 + 1)).toThrow("invalid exchange rates");
    expect(db.fx.history()).toEqual([DEC1]);
    expect(db.fx.lastFetchedAt()).toBe(T0);
  });
});
