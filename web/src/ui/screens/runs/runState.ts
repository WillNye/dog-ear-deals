import type { DealCard, JobSnapshot, RetailerProgress, RunGate } from "../../../engine/api";
import type { RunStatus } from "../../components";
import { isJobActive } from "../../engine/events";
import { countdown } from "./format";

/**
 * What the app knows about network jobs, folded from engine events. Deal events may arrive before the job snapshot
 * that counts them (and for a job we have not seen a snapshot of yet), so deals are kept per job id and the headline
 * count is the larger of the two.
 */
export interface JobState {
  job: JobSnapshot | null;
  /** jobId → deal keys seen through `deal` events. Only the latest few jobs are kept. */
  deals: Record<string, string[]>;
  /** Job ids that were resumed after a reload (status "resuming" at some point). */
  resumed: string[];
}

export const INITIAL_JOB_STATE: JobState = { job: null, deals: {}, resumed: [] };


const dealKey = (d: DealCard) => `${d.title}\u001f${d.authors}\u001f${d.format}`;

export type JobAction =
  | { type: "job"; job: JobSnapshot | null }
  | { type: "deal"; jobId: string; deal: DealCard };

export function jobReducer(state: JobState, action: JobAction): JobState {
  if (action.type === "deal") {
    const list = state.deals[action.jobId] ?? [];
    const k = dealKey(action.deal);
    if (list.includes(k)) return state;
    const ids = Object.keys(state.deals).filter((id) => id !== action.jobId).slice(-2);
    const deals: Record<string, string[]> = {};
    for (const id of ids) deals[id] = state.deals[id];
    deals[action.jobId] = [...list, k];
    return { ...state, deals };
  }
  const job = action.job;
  if (!job) return state.job ? { ...state, job: null } : state;
  // Never let an older snapshot of a finished job overwrite the newer, finished one.
  if (state.job && state.job.id === job.id && !isJobActive(state.job) && isJobActive(job)) return state;
  const resumed = job.status === "resuming" && !state.resumed.includes(job.id) ? [...state.resumed.slice(-4), job.id] : state.resumed;
  return { ...state, job, resumed };
}

/** Deals for the headline: whichever is larger, the snapshot count or the deal events seen for this job. */
export function dealsSoFar(state: JobState): { total: number; fresh: number } {
  const job = state.job;
  if (!job) return { total: 0, fresh: 0 };
  const fresh = state.deals[job.id]?.length ?? 0;
  return { total: Math.max(job.dealsFound, job.summary?.dealsFound ?? 0, fresh), fresh };
}

export const FINISHED_PHASES: ReadonlySet<RetailerProgress["phase"]> = new Set(["done", "skipped", "failed"]);

/** Retailers finished (done, skipped or failed) out of the total. */
export function retailersDone(job: JobSnapshot): { done: number; total: number } {
  return { done: job.retailers.filter((r) => FINISHED_PHASES.has(r.phase)).length, total: job.retailers.length };
}

/** The header pill. A running job wins; then the spending pause; then the cooldown. */
export function pillStatus(job: JobSnapshot | null, gate: RunGate | null, paused: boolean, now: number): RunStatus {
  if (job && isJobActive(job)) {
    const { done, total } = retailersDone(job);
    return { kind: "checking", done, total };
  }
  if (paused || gate?.state === "paused") return { kind: "paused" };
  if (gate?.state === "cooldown" && gate.nextCheckAt && gate.nextCheckAt > now) {
    return { kind: "next", in: countdown(gate.nextCheckAt, now) };
  }
  return { kind: "ready" };
}
