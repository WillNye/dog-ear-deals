import type { Database } from "../db";
import type { DataTopic, EngineEvent } from "./api";
import type { RunOp } from "./ops/types";

/** `worker_failed` is raised on the page side, by the client (client.ts), when the engine's worker never loaded. */
export type EngineErrorCode = "not_ready" | "busy" | "invalid_criteria" | "not_found" | "unavailable" | "disabled"
  | "session_invalid" | "not_backup" | "newer_version" | "corrupt" | "interrupted" | "pipeline_error" | "key_destroy_failed"
  | "delete_failed" | "restore_failed" | "worker_failed" | "relay_unreachable" | "relay_refused" | "offline"
  | "verification_failed";

/**
 * The only error the engine throws across RPC (decision 3). Comlink passes it as an `Error`; the UI reads the code
 * with `message.split(":")[0]`. `detail` must never carry tokens, passwords, CSV contents or item payloads.
 */
export class EngineError extends Error {
  readonly code: EngineErrorCode;

  constructor(code: EngineErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "EngineError";
    this.code = code;
  }
}

const TOPICS: Record<DataTopic, true> = {
  settings: true, exports: true, wishlist: true, tbr: true, library: true, prices: true, runs: true,
  connections: true, prefs: true, fx: true,
};
/** Every DataTopic, in the api.ts declaration order. */
export const ALL_TOPICS: readonly DataTopic[] = Object.keys(TOPICS) as DataTopic[];

export interface EventSink { emit(e: EngineEvent): void; data(...topics: DataTopic[]): void }
export interface JobControl { busy(): boolean; cancel(reason?: string): Promise<void> }

/** What every non-pipeline service (settings, exports, data, sign-in) is built over. */
export interface ServiceEnv {
  db(): Database;                                        // throws EngineError("not_ready") before init
  events: EventSink;
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  runOp: RunOp;                                          // unscheduled: sign-ins, deregister, ping
  jobs: JobControl;
}
