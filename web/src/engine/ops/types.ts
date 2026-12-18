import type { ProviderCode, RegionCode, RetailerCode } from "../../core";
import type { ErrorLine } from "../../schema/generated";
import { EngineError } from "../env";
import type { OpName } from "./catalog";

/**
 * The proxy's codes, and the engine's own:
 * - `aborted`, `not_connected`: the call was cancelled, or had no stored sign-in to send;
 * - `unreachable`: no attempt of the op got any answer from the relay (the network, or a blocked request);
 * - `challenge_failed`: no Turnstile token could be had for the op's session (blocked, dismissed), so nothing was sent;
 * - `relay_unreachable`, `relay_refused`, `offline`, `verification_failed`: the job stopped because the relay can't be
 *   reached, turned the requests away (a WAF block), or
 *   Turnstile failed twice (pipeline/relay.ts).
 */
export type OpErrorCode = ErrorLine["code"] | "aborted" | "not_connected" | "unreachable" | "challenge_failed"
  | "relay_unreachable" | "relay_refused" | "offline" | "verification_failed";
export interface OpWarning { code: string; message: string }

export interface OpCall {
  op: OpName;
  retailer: RetailerCode | null;           // scheduler lane key and call counting; null for sign-ins and ping
  args: Record<string, unknown>;
  cursor?: string | null;
  signal?: AbortSignal;
  locale?: RegionCode;                     // default: the settings region
  tokens?: Partial<Record<ProviderCode, Record<string, unknown>>>;   // overrides stored tokens (deregister after removal)
}

export interface OpHandlers {
  item?(data: Record<string, unknown>): void | Promise<void>;
  progress?(done: number, total: number | null): void;
  checkpoint?(cursor: string): void;
  /** The `state` of each `done` + `more` the transport continued past (never the final one), in order. */
  continuation?(state: Record<string, unknown>): void;
  /** When set, replaces default persistence (mergeTokens). Awaited before the next line. */
  tokens?(provider: ProviderCode, tokens: Record<string, unknown>): Promise<void>;
}

/**
 * `state` and `retryAfterMs` of a success may be absent, as on the wire (the proxy leaves unset fields off `done`):
 * the op runner reads an absent one as null, but every consumer treats absent and null alike.
 */
export type OpOutcome =
  | { ok: true; state?: Record<string, unknown> | null; retryAfterMs?: number | null; cursor: string | null; items: number; warnings: OpWarning[] }
  | { ok: false; code: OpErrorCode; retryable: boolean; cursor: string | null; items: number; warnings: OpWarning[] };

export type RunOp = (call: OpCall, h?: OpHandlers) => Promise<OpOutcome>;

/** Failures that end the whole job: the kill switch, a proxy session that can't be renewed, a relay that can't be
 *  reached at all, and a Turnstile check that failed twice. */
export const FATAL_CODES = ["disabled", "session_invalid", "relay_unreachable", "relay_refused", "offline", "verification_failed"] as const satisfies readonly OpErrorCode[];
export type FatalCode = (typeof FATAL_CODES)[number];

export function isFatal(code: string): code is FatalCode {
  return (FATAL_CODES as readonly string[]).includes(code);
}

/** Throws `EngineError(o.code)` when `o` failed with one of FATAL_CODES. */
export function throwIfFatal(o: OpOutcome): void {
  if (!o.ok && isFatal(o.code)) throw new EngineError(o.code);
}
