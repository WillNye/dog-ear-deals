import { ANONYMOUS_PRICING, RETAILER_PROVIDER, RETAILER_REGIONS, RETAILERS, RUN_COOLDOWN_MS } from "../../core";
import type { RetailerCode, Run, Settings, SkipReason } from "../../core";
import type { Connection } from "../../db";
import type { RetailerReadiness, RunGate, StartResult } from "../api";
import { WISHLIST_OP } from "../ops/catalog";
import type { RunLedger } from "./ledger";
import { WARNING_TEXT } from "./libraries";

export function readiness(settings: Settings, connections: readonly Connection[]): RetailerReadiness[] {
  return RETAILERS.map((retailer): RetailerReadiness => {
    const provider = RETAILER_PROVIDER[retailer];
    const tracked = settings.trackedRetailers.includes(retailer);
    const state = connections.find((c) => c.provider === provider)?.state;
    let status: RetailerReadiness["status"];
    if (!RETAILER_REGIONS[retailer].includes(settings.region)) status = "unavailable_in_region";
    else if (state === "connected") status = "ready";
    else if (ANONYMOUS_PRICING.includes(retailer)) status = "anonymous";   // an expired sign-in still prices anonymously
    else if (state === "expired") status = "expired";
    else status = "not_connected";
    return { retailer, provider, tracked, status };
  });
}

/**
 * The gate, in precedence order: paused, busy, nothing_to_check, cooldown, ready. nothing_to_check says why in
 * `nothingToCheck`: `no_store` when no tracked store is available in the region; `no_books` when the TBR (`tbrCount`,
 * public rows) is empty and no tracked, connected store has a wishlist to sync that could add books. A check over zero
 * books would still start the 8 h cooldown and lock out the list imported next (ruling, e2e smoke).
 */
export function runGate(o: {
  settings: Settings; connections: readonly Connection[]; lastSucceeded: Run | null;
  busy: boolean; proxyDisabled: boolean; tbrCount: number; now: number;
}): RunGate {
  const retailers = readiness(o.settings, o.connections);
  const lastSucceededAt = o.lastSucceeded?.startedAt ?? null;
  const cooldownEnd = lastSucceededAt === null ? null : lastSucceededAt + RUN_COOLDOWN_MS;
  const cooling = cooldownEnd !== null && o.now < cooldownEnd;
  let state: RunGate["state"];
  let nothingToCheck: RunGate["nothingToCheck"];
  if (o.proxyDisabled) state = "paused";
  else if (o.busy) state = "busy";
  else if (!retailers.some((r) => r.tracked && r.status !== "unavailable_in_region")) {
    state = "nothing_to_check";
    nothingToCheck = "no_store";
  } else if (o.tbrCount === 0 && !retailers.some((r) => r.tracked && r.status === "ready" && WISHLIST_OP[r.retailer])) {
    state = "nothing_to_check";
    nothingToCheck = "no_books";
  } else if (cooling) state = "cooldown";
  else state = "ready";
  return {
    state, nextCheckAt: state === "cooldown" ? cooldownEnd : null, lastSucceededAt, retailers,
    ...(nothingToCheck ? { nothingToCheck } : {}),
  };
}

export function pricingRetailers(r: readonly RetailerReadiness[], skip: readonly RetailerCode[]): RetailerCode[] {
  return r.filter((x) => x.tracked && (x.status === "ready" || x.status === "anonymous") && !skip.includes(x.retailer))
    .map((x) => x.retailer);
}

export function startBlock(gate: RunGate, skip: readonly RetailerCode[]): Extract<StartResult, { ok: false }> | null {
  if (gate.state === "nothing_to_check") return { ok: false, reason: gate.state, nothingToCheck: gate.nothingToCheck ?? "no_store" };
  if (gate.state !== "ready") return { ok: false, reason: gate.state };
  const unconnected = gate.retailers
    .filter((x) => x.tracked && (x.status === "not_connected" || x.status === "expired") && !skip.includes(x.retailer))
    .map((x) => x.retailer);
  if (unconnected.length > 0) return { ok: false, reason: "needs_connection", retailers: unconnected };
  if (pricingRetailers(gate.retailers, skip).length === 0) return { ok: false, reason: "nothing_to_check", nothingToCheck: "no_store" };
  return null;
}

export function skippedRetailers(
  r: readonly RetailerReadiness[], skip: readonly RetailerCode[],
): { retailer: RetailerCode; reason: SkipReason }[] {
  const priced = pricingRetailers(r, skip);
  return r.filter((x) => x.tracked && !priced.includes(x.retailer)).map((x) => ({
    retailer: x.retailer,
    reason: skip.includes(x.retailer) ? "user_skipped"
      : x.status === "ready" || x.status === "anonymous" ? "not_connected" : x.status,
  }));
}

/**
 * Chirp tracked without a working sign-in (readiness `anonymous`, not skipped): what you own there is unknown, because
 * its library needs a sign-in. Warns `chirp_signin_expired` when the sign-in expired, `chirp_anonymous` otherwise (its
 * own code: `ownership_unknown` under Chirp means a signed-in Chirp whose library didn't load, which the UI must not
 * offer to connect).
 * A check and a sync both call this, so they show the same warning.
 */
export function warnChirpOwnership(
  ledger: RunLedger, ready: readonly RetailerReadiness[], connections: readonly Connection[], skip: readonly RetailerCode[] = [],
): void {
  const chirp = ready.find((x) => x.retailer === "chirp");
  if (!chirp?.tracked || chirp.status !== "anonymous" || skip.includes("chirp")) return;
  if (connections.find((c) => c.provider === "chirp")?.state === "expired") {
    ledger.warn("chirp_signin_expired", WARNING_TEXT.chirp_signin_expired(), "chirp");
  } else {
    ledger.warn("chirp_anonymous", WARNING_TEXT.chirp_anonymous(), "chirp");
  }
}
