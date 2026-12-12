import type { DealCard, PriceCandidate, RetailerBookKey, RetailerCode, Settings } from "../../core";
import type { Database } from "../../db";
import type { RetailerProgress } from "../api";
import type { RunOp } from "../ops/types";
import type { RunLedger } from "./ledger";

export type CheckPhase = "libraries" | "wishlists" | "tbr" | "enrich" | "prices" | "write";

/** The resume state of a check, saved as `run.resume` (opaque JSON to Plan 4). */
export interface RunStateV1 {
  v: 1; jobId: string; skip: RetailerCode[];
  phasesDone: CheckPhase[];
  batchesDone: string[];                 // price batch keys (Task 11)
  cursors: Record<string, string>;       // price batch key → last checkpoint cursor
  candidates: PriceCandidate[];
  unknowns: RetailerBookKey[];
}

export function newRunState(jobId: string, skip: readonly RetailerCode[]): RunStateV1 {
  return { v: 1, jobId, skip: [...skip], phasesDone: [], batchesDone: [], cursors: {}, candidates: [], unknowns: [] };
}

export interface ProgressSink {
  retailer(r: RetailerCode, patch: Partial<Omit<RetailerProgress, "retailer">>): void;
  deal(card: DealCard): void;
}

/** Everything a phase step of a check or sync gets. */
export interface RunContext {
  db: Database;
  runOp: RunOp;              // scheduled and counted
  now(): number;
  signal: AbortSignal;
  settings: Settings;        // snapshot when the job started
  progress: ProgressSink;
  ledger: RunLedger;
  state: RunStateV1;         // sync uses a throwaway newRunState
  persist(): void;           // throttled resume save; no-op for sync
  runId: number | null;      // null for sync
}
