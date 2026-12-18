// @vitest-environment node
import { describe, expect, it } from "vitest";
import { planObservationWrites } from "./writes";
import type { ActivePrice } from "./writes";
import { HEARTBEAT_MS } from "../constants";
import { observationKey } from "../match";
import type { CustomDeal, DealCriteria, NewObservation, ObservationKey, PriceCandidate } from "../types";
import { postProcess } from "./postProcess";
import type { PostProcessContext } from "./postProcess";
import { toOffer } from "./discount";
import { RETAILERS } from "../codes";

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 11);
const at = { runId: 7, now };

function cand(p: Partial<PriceCandidate> = {}): PriceCandidate {
  return {
    title: "Dune", authors: "Frank Herbert", retailer: "kindle", format: "ebook", currency: "USD",
    listPrice: 999, currentPrice: 699, altPrice: null, audiblePlus: false,
    productUrl: "u", imageUrl: "img", isInternal: false, customDeal: null,
    ...p,
  };
}

function active(p: Partial<ActivePrice> = {}): ReadonlyMap<ObservationKey, ActivePrice> {
  const row: ActivePrice = {
    observedAt: now - DAY, currency: "USD", listPrice: 999, currentPrice: 699, productUrl: "u", customDeal: null, ...p,
  };
  return new Map([[observationKey(cand()), row]]);
}

const WS: CustomDeal = { type: "Whispersync", details: "Buy the Kindle ebook", overridePriceEnforcement: false };

describe("planObservationWrites", () => {
  it("writes a new key with every field copied", () => {
    const c = cand({ customDeal: WS });
    expect(planObservationWrites(new Map(), [c], at)).toEqual([{
      title: "Dune", authors: "Frank Herbert", retailer: "kindle", format: "ebook", runId: 7, currency: "USD",
      listPrice: 999, currentPrice: 699, observedAt: now, isInternal: false, isHeartbeat: false, productUrl: "u",
      customDeal: WS,
    }]);
  });

  it("writes nothing for an unchanged, fresh price", () => {
    expect(planObservationWrites(active(), [cand()], at)).toEqual([]);
  });

  it("writes a heartbeat once the price is exactly HEARTBEAT_MS old", () => {
    const rows = planObservationWrites(active({ observedAt: now - HEARTBEAT_MS }), [cand()], at);
    expect(rows).toHaveLength(1);
    expect(rows[0].isHeartbeat).toBe(true);
    expect(rows[0].observedAt).toBe(now);
  });

  it("writes nothing one millisecond before the heartbeat", () => {
    expect(planObservationWrites(active({ observedAt: now - HEARTBEAT_MS + 1 }), [cand()], at)).toEqual([]);
  });

  it.each([
    ["the price changed", cand({ currentPrice: 599 }), {}],
    ["the currency changed", cand({ currency: "CAD" }), {}],
    ["a custom deal appeared", cand({ customDeal: WS }), {}],
    ["the custom deal details changed", cand({ customDeal: WS }), { customDeal: { ...WS, details: "other" } }],
    ["only the override changed", cand({ customDeal: WS }), { customDeal: { ...WS, overridePriceEnforcement: true } }],
  ] as const)("writes a non-heartbeat when %s", (_, c, a: Partial<ActivePrice>) => {
    const rows = planObservationWrites(active(a), [c], at);
    expect(rows).toHaveLength(1);
    expect(rows[0].isHeartbeat).toBe(false);
  });

  it("writes a heartbeat when only the URL changed", () => {
    const rows = planObservationWrites(active(), [cand({ productUrl: "v" })], at);
    expect(rows).toHaveLength(1);
    expect(rows[0].isHeartbeat).toBe(true);
    expect(rows[0].productUrl).toBe("v");
  });

  it("treats a null custom deal like an empty one", () => {
    const empty = { type: null, details: null, overridePriceEnforcement: false } as unknown as CustomDeal;
    expect(planObservationWrites(active({ customDeal: empty }), [cand()], at)).toEqual([]);
  });

  it.each([["dropped", 899], ["rose", 1999]])("writes a heartbeat when only the list price %s", (_, listPrice) => {
    const rows = planObservationWrites(active(), [cand({ listPrice })], at);
    expect(rows).toHaveLength(1);
    expect(rows[0].isHeartbeat).toBe(true);
    expect(rows[0].listPrice).toBe(listPrice);
    expect(rows[0].currentPrice).toBe(699);
  });

  it("dedupes candidates: last wins, at the first occurrence's position", () => {
    const other = cand({ title: "Emma", authors: "Jane Austen" });
    const rows = planObservationWrites(new Map(), [cand({ currentPrice: 599 }), other, cand({ currentPrice: 499 })], at);
    expect(rows.map((r) => [r.title, r.currentPrice])).toEqual([["Dune", 499], ["Emma", 699]]);
  });

  it("includes internal candidates and copies isInternal", () => {
    expect(planObservationWrites(new Map(), [cand({ isInternal: true })], at)[0].isInternal).toBe(true);
    expect(planObservationWrites(active(), [cand({ isInternal: true })], at)).toEqual([]);
    const changed = planObservationWrites(active(), [cand({ isInternal: true, currentPrice: 599 })], at);
    expect(changed).toHaveLength(1);
    expect(changed[0].isInternal).toBe(true);
  });

  it("does not share the custom deal object with the candidate", () => {
    const c = cand({ customDeal: { ...WS } });
    const [row] = planObservationWrites(new Map(), [c], at);
    expect(row.customDeal).toEqual(c.customDeal);
    expect(row.customDeal).not.toBe(c.customDeal);
  });
});

// Deliberate divergence from the desktop app: a stale stored list price faked or hid deals for up to 7 days.
describe("list price changes across runs (postProcess → planObservationWrites → toOffer)", () => {
  const criteria: DealCriteria = { maxPrice: { amount: 1500, currency: "USD" }, minDiscountPct: 30 };
  const ctx: PostProcessContext = {
    region: "us", trackedRetailers: RETAILERS, criteria, rates: null, ownedKindle: [],
    memberships: { kindleUnlimited: false, audiblePlus: false, koboPlus: false },
  };
  const audio = (retailer: "audible" | "chirp", listPrice: number, currentPrice: number) =>
    cand({ retailer, format: "audiobook", listPrice, currentPrice });
  const AUDIBLE = audio("audible", 2499, 1499);
  const CHIRP = audio("chirp", 1999, 399);

  /** Stores `rows` as the active prices, as Plan 5 builds the map from the active observations. */
  function stored(rows: readonly NewObservation[]): Map<ObservationKey, ActivePrice> {
    return new Map(rows.map((r) => [observationKey(r), {
      observedAt: r.observedAt, currency: r.currency, listPrice: r.listPrice, currentPrice: r.currentPrice,
      productUrl: r.productUrl, customDeal: r.customDeal,
    }]));
  }
  const audibleRow = (rows: readonly NewObservation[]) => rows.find((r) => r.retailer === "audible");
  const offer = (r: NewObservation) => toOffer({ ...r, id: 1 }, r.observedAt, "us", null, criteria);

  it("a cheaper list from another retailer replaces the stored list, so no fake deal survives", () => {
    const run1 = planObservationWrites(new Map(), postProcess([AUDIBLE], ctx), { runId: 1, now: now - DAY });
    expect(offer(audibleRow(run1) as NewObservation)).toMatchObject({ discountPct: 40, qualifies: true });

    const run2 = planObservationWrites(stored(run1), postProcess([AUDIBLE, CHIRP], ctx), { runId: 2, now });
    const row = audibleRow(run2) as NewObservation;
    expect(row).toMatchObject({ listPrice: 1999, currentPrice: 1499, isHeartbeat: true, runId: 2 });
    expect(offer(row)).toMatchObject({ discountPct: 25, qualifies: false });
  });

  it("a cheaper list that drops out is replaced, so a real deal is not hidden", () => {
    const run1 = planObservationWrites(new Map(), postProcess([AUDIBLE, CHIRP], ctx), { runId: 1, now: now - DAY });
    expect(offer(audibleRow(run1) as NewObservation)).toMatchObject({ discountPct: 25, qualifies: false });

    const run2 = planObservationWrites(stored(run1), postProcess([AUDIBLE], ctx), { runId: 2, now });
    const row = audibleRow(run2) as NewObservation;
    expect(row).toMatchObject({ listPrice: 2499, currentPrice: 1499, isHeartbeat: true });
    expect(offer(row)).toMatchObject({ discountPct: 40, qualifies: true });
  });

  it("writes nothing when the normalized list and price are unchanged", () => {
    const run1 = planObservationWrites(new Map(), postProcess([AUDIBLE, CHIRP], ctx), { runId: 1, now: now - DAY });
    expect(planObservationWrites(stored(run1), postProcess([AUDIBLE, CHIRP], ctx), { runId: 2, now })).toEqual([]);
  });
});
