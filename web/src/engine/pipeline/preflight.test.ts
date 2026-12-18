import { expect, it } from "vitest";
import { RUN_COOLDOWN_MS } from "../../core";
import type { ProviderCode, Run, Settings } from "../../core";
import type { Connection, ConnectionState } from "../../db";
import { T0 } from "../testing/fakes";
import { pricingRetailers, readiness, runGate, skippedRetailers, startBlock } from "./preflight";

const settings = (p: Partial<Settings> = {}): Settings => ({ region: "us", trackedRetailers: ["audible", "chirp", "kobo_ebook"],
  criteria: { maxPrice: { amount: 800, currency: "USD" }, minDiscountPct: 30 }, memberships: { kindleUnlimited: false, audiblePlus: false, koboPlus: false },
  onboarding: { status: "finished", step: "ready", sourcesPicked: [], updatedAt: 0 }, ...p });
const conn = (provider: ProviderCode, state: ConnectionState): Connection => ({ provider, state, label: null, locale: "us", updatedAt: 0, markers: {} });
const run = (startedAt: number) => ({ id: 1, startedAt, updatedAt: startedAt, finishedAt: startedAt, status: "succeeded", error: null, summary: null, resume: null }) as Run;

it("readiness: chirp anonymous, kobo expired, brazil unavailable", () => {
  const r = readiness(settings(), [conn("kobo", "expired")]);
  expect(Object.fromEntries(r.map((x) => [x.retailer, x.status]))).toMatchObject({ chirp: "anonymous", kobo_ebook: "expired", audible: "not_connected" });
  expect(readiness(settings({ region: "br" }), [conn("amazon", "connected")]).find((x) => x.retailer === "audible")?.status).toBe("unavailable_in_region");
});
it("gate precedence and cooldown end", () => {
  const base = { settings: settings(), connections: [], lastSucceeded: run(T0), busy: false, proxyDisabled: false, tbrCount: 5 };
  expect(runGate({ ...base, now: T0 + 1 })).toMatchObject({ state: "cooldown", nextCheckAt: T0 + RUN_COOLDOWN_MS, lastSucceededAt: T0 });
  expect(runGate({ ...base, now: T0 + RUN_COOLDOWN_MS }).state).toBe("ready");
  expect(runGate({ ...base, now: T0 + 1, busy: true }).state).toBe("busy");
  expect(runGate({ ...base, now: T0 + 1, busy: true, proxyDisabled: true }).state).toBe("paused");
  expect(runGate({ ...base, settings: settings({ trackedRetailers: [] }), now: T0 + 1 })).toMatchObject({ state: "nothing_to_check", nothingToCheck: "no_store" });
  expect(runGate({ ...base, now: T0 + RUN_COOLDOWN_MS }).nothingToCheck).toBeUndefined();
});
it("an empty TBR is nothing to check unless a tracked, connected store can sync a wishlist (ruling, e2e smoke)", () => {
  const base = { lastSucceeded: null, busy: false, proxyDisabled: false, tbrCount: 0, now: T0 };
  // A check over zero books would start the 8 h cooldown and lock out the list imported next.
  const chirp = runGate({ ...base, settings: settings({ trackedRetailers: ["chirp"] }), connections: [] });
  expect(chirp).toMatchObject({ state: "nothing_to_check", nothingToCheck: "no_books" });
  expect(startBlock(chirp, [])).toEqual({ ok: false, reason: "nothing_to_check", nothingToCheck: "no_books" });
  // Kindle is connected but has no wishlist op: still nothing to check.
  expect(runGate({ ...base, settings: settings({ trackedRetailers: ["kindle"] }), connections: [conn("amazon", "connected")] }).state)
    .toBe("nothing_to_check");
  // An expired sign-in can't sync its wishlist.
  expect(runGate({ ...base, settings: settings({ trackedRetailers: ["kobo_ebook"] }), connections: [conn("kobo", "expired")] }).state)
    .toBe("nothing_to_check");
  // A connected store with a wishlist may bring books in: the check runs.
  expect(runGate({ ...base, settings: settings({ trackedRetailers: ["chirp"] }), connections: [conn("chirp", "connected")] }).state).toBe("ready");
  expect(runGate({ ...base, settings: settings({ trackedRetailers: ["audible", "kindle"] }), connections: [conn("amazon", "connected")] }).state)
    .toBe("ready");
  // No store at all says so first; busy and paused still come before both.
  expect(runGate({ ...base, settings: settings({ trackedRetailers: [] }), connections: [] }).nothingToCheck).toBe("no_store");
  expect(runGate({ ...base, settings: settings({ trackedRetailers: ["chirp"] }), connections: [], busy: true }).state).toBe("busy");
  // With books, Chirp alone (anonymous) is ready.
  expect(runGate({ ...base, tbrCount: 1, settings: settings({ trackedRetailers: ["chirp"] }), connections: [] }).state).toBe("ready");
});
it("startBlock asks for a connection or a skip", () => {
  const gate = runGate({ settings: settings(), connections: [conn("kobo", "expired")], lastSucceeded: null, busy: false, proxyDisabled: false, tbrCount: 5, now: T0 });
  expect(startBlock(gate, [])).toEqual({ ok: false, reason: "needs_connection", retailers: ["audible", "kobo_ebook"] });
  expect(startBlock(gate, ["audible", "kobo_ebook"])).toBeNull();
  expect(pricingRetailers(gate.retailers, ["audible", "kobo_ebook"])).toEqual(["chirp"]);
  expect(skippedRetailers(gate.retailers, ["audible"])).toEqual([{ retailer: "audible", reason: "user_skipped" }, { retailer: "kobo_ebook", reason: "expired" }]);
});
it("anonymous Chirp alone needs no skip; a blocked gate reports its state", () => {
  const gate = runGate({ settings: settings({ trackedRetailers: ["chirp"] }), connections: [], lastSucceeded: null, busy: false, proxyDisabled: false, tbrCount: 5, now: T0 });
  expect(startBlock(gate, [])).toBeNull();
  const busy = runGate({ settings: settings(), connections: [], lastSucceeded: null, busy: true, proxyDisabled: false, tbrCount: 5, now: T0 });
  expect(startBlock(busy, [])).toEqual({ ok: false, reason: "busy" });
});
it("nothing to price when every tracked retailer is skipped", () => {
  const gate = runGate({ settings: settings({ trackedRetailers: ["chirp"] }), connections: [], lastSucceeded: null, busy: false, proxyDisabled: false, tbrCount: 5, now: T0 });
  expect(startBlock(gate, ["chirp"])).toEqual({ ok: false, reason: "nothing_to_check", nothingToCheck: "no_store" });
});
it("an expired Chirp sign-in prices anonymously and needs no skip", () => {
  const gate = runGate({ settings: settings({ trackedRetailers: ["chirp"] }), connections: [conn("chirp", "expired")], lastSucceeded: null, busy: false, proxyDisabled: false, tbrCount: 5, now: T0 });
  expect(gate.retailers.find((r) => r.retailer === "chirp")?.status).toBe("anonymous");
  expect(startBlock(gate, [])).toBeNull();
  expect(pricingRetailers(gate.retailers, [])).toEqual(["chirp"]);
});
