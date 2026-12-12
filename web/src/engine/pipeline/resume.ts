import { RESUME_WINDOW_MS, RETAILERS, type Run, type RunSummary } from "../../core";
import type { Database } from "../../db";
import type { CheckPhase, RunStateV1 } from "./context";
import { emptySummary } from "./ledger";

/**
 * How often, at most, a running check saves its progress. The resume state holds every priced candidate (megabytes on
 * a big TBR), so it is rewritten only when it changed, and at most this often.
 */
export const RESUME_SAVE_MS = 10_000;

const PHASES: Readonly<Record<CheckPhase, true>> = { libraries: true, wishlists: true, tbr: true, enrich: true, prices: true, write: true };

export function serializeState(s: RunStateV1): string {
  return JSON.stringify(s);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isMinor = (v: unknown): boolean => Number.isSafeInteger(v);
const isStringOrNull = (v: unknown): boolean => v === null || typeof v === "string";
const FORMATS: readonly unknown[] = ["audiobook", "ebook"];

/** A RetailerBookKey: the fields the write phase joins on. */
function isBookKey(v: unknown): v is Record<string, unknown> {
  return isObject(v) && typeof v.title === "string" && typeof v.authors === "string"
    && (RETAILERS as readonly unknown[]).includes(v.retailer) && FORMATS.includes(v.format);
}

/** A PriceCandidate, field by field: a saved state that would break post-processing or the write isn't resumed. */
function isCandidate(v: unknown): boolean {
  if (!isBookKey(v)) return false;
  const deal = v.customDeal;
  return typeof v.currency === "string" && v.currency !== "" && isMinor(v.listPrice) && isMinor(v.currentPrice)
    && (v.altPrice === null || isMinor(v.altPrice)) && typeof v.audiblePlus === "boolean" && isStringOrNull(v.productUrl)
    && isStringOrNull(v.imageUrl) && typeof v.isInternal === "boolean"
    && (deal === null || (isObject(deal) && typeof deal.type === "string" && isStringOrNull(deal.details)));
}

const arrayOf = (v: unknown, ok: (x: unknown) => boolean): boolean => Array.isArray(v) && v.every(ok);

/**
 * The saved state, or null when it is missing, unparsable, not version 1 or has a field of the wrong type, the
 * candidates and unknowns included (a reload then closes the run as interrupted instead of failing it mid-write).
 */
export function parseState(json: string | null): RunStateV1 | null {
  if (json === null) return null;
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isObject(v) || v.v !== 1 || typeof v.jobId !== "string") return null;
  if (!isStringArray(v.skip) || !v.skip.every((r) => (RETAILERS as readonly string[]).includes(r))) return null;
  if (!isStringArray(v.phasesDone) || !v.phasesDone.every((p) => Object.hasOwn(PHASES, p))) return null;
  if (!isStringArray(v.batchesDone)) return null;
  if (!isObject(v.cursors) || !Object.values(v.cursors).every((c) => typeof c === "string")) return null;
  if (!arrayOf(v.candidates, isCandidate) || !arrayOf(v.unknowns, isBookKey)) return null;
  return v as unknown as RunStateV1;
}

export interface ResumeStore {
  /** The resume state changed (a checkpoint, a finished batch): saved at most once per `saveMs`, as a trailing save. */
  persist(): void;
  /**
   * The run is still alive: its summary and `updatedAt` (which the resume window counts from) are saved at most once per
   * `saveMs`, as a trailing save. The resume state is rewritten only if `persist()` was called since the last save.
   */
  touch(): void;
  /** Saves now, resume state included, and cancels any pending save. */
  flush(): void;
  /** Cancels any pending save; later `persist()` and `touch()` calls save nothing (the run has ended). */
  dispose(): void;
}

function defaultSchedule(fn: () => void, ms: number): () => void {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
}

export function createResumeStore(o: {
  db: Database; runId: number; state(): RunStateV1; summary(): RunSummary; now(): number;
  saveMs?: number;                                                 // default RESUME_SAVE_MS; 0 = save on every call
  schedule?(fn: () => void, ms: number): () => void;              // default setTimeout; returns cancel
}): ResumeStore {
  const saveMs = o.saveMs ?? RESUME_SAVE_MS;
  const schedule = o.schedule ?? defaultSchedule;
  let cancel: (() => void) | null = null;
  /** Whether the resume state changed since it was last written. */
  let changed = false;
  let disposed = false;
  const clear = () => {
    cancel?.();
    cancel = null;
  };
  const save = () => {
    const resume = changed ? { resume: serializeState(o.state()) } : {};
    o.db.runs.saveProgress(o.runId, { summary: o.summary(), ...resume }, o.now());
    changed = false;
  };
  /** A save off the pipeline's own path (a timer): a failure is logged as a code only and the run goes on. */
  const saveQuietly = () => {
    try {
      save();
    } catch {
      console.error({ op: "check", code: "resume_save_failed" });
    }
  };
  const later = () => {
    if (disposed) return;
    if (saveMs <= 0) return saveQuietly();
    if (cancel) return;
    cancel = schedule(() => {
      cancel = null;
      saveQuietly();
    }, saveMs);
  };
  return {
    persist() {
      changed = true;
      later();
    },
    touch: later,
    flush() {
      clear();
      changed = true;
      save();
    },
    dispose() {
      disposed = true;
      clear();
    },
  };
}

export type Interrupted = { action: "resume"; run: Run; state: RunStateV1 } | { action: "cancelled"; run: Run } | null;

/** The `running` run, if any: resume when now − updatedAt ≤ RESUME_WINDOW_MS and its state parses; otherwise
 *  finish it as cancelled with error "interrupted" and its stored summary (or emptySummary()). */
export function resumeOrCancel(db: Database, now: number): Interrupted {
  const run = db.runs.running();
  if (!run) return null;
  if (now - run.updatedAt <= RESUME_WINDOW_MS) {
    const state = parseState(run.resume);
    if (state) return { action: "resume", run, state };
  }
  const done = db.runs.finish(run.id, { status: "cancelled", error: "interrupted", summary: run.summary ?? emptySummary() }, now);
  return { action: "cancelled", run: done };
}
