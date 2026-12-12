import type { ProviderCode, RegionCode } from "../../core";
import type { Database } from "../../db";
import type { OpRequest } from "../../schema/generated";
import { CHALLENGE_FAILED, RELAY_UNREACHABLE, type Transport } from "../../transport/proxyTransport";
import { OPS } from "./catalog";
import type { SignInGenerations } from "./signInGenerations";
import type { OpErrorCode, OpOutcome, OpWarning, RunOp } from "./types";
import { persistTokensLine } from "./tokens";

export interface OpRunnerDeps {
  transport: Transport;
  db: Database;
  locale(): RegionCode;
  /** true on a `disabled` error line; false on any `done`. */
  onProxyState?(disabled: boolean): void;
  onAuthExpired?(p: ProviderCode): void;
  /** The sign-in count per provider. Without it, every `auth_expired` on a sent sign-in expires the connection. */
  signIns?: Pick<SignInGenerations, "of">;
}

type RequestTokens = NonNullable<OpRequest["tokens"]>;

/**
 * The warning an op reports when a `tokens` line couldn't be stored (no stored connection left to update, a full
 * disk, a vault that can't decrypt). Its `message` is the provider's code. The pipeline turns it into a run warning
 * (tokenSaveWarnings in pipeline/libraries.ts); the store's later ops then find the stored sign-in gone or stale.
 */
export const TOKEN_SAVE_FAILED = "token_save_failed";

/**
 * Builds the RunOp that sends one op through the transport and consumes its stream. A `tokens` line is persisted
 * (or handed to `h.tokens`) before the next line is read, so a rotated refresh token is saved even when the stream
 * then fails; one that can't be persisted adds a TOKEN_SAVE_FAILED warning instead. Handler exceptions propagate.
 * Never logs: requests carry tokens and lines carry item payloads.
 */
export function createOpRunner(d: OpRunnerDeps): RunOp {
  return async (call, h = {}) => {
    const spec = OPS[call.op];
    let cursor = call.cursor ?? null;
    let items = 0;
    const warnings: OpWarning[] = [];
    const fail = (code: OpErrorCode, retryable: boolean): OpOutcome =>
      ({ ok: false, code, retryable, cursor, items, warnings });

    let tokens: RequestTokens | undefined;
    /** Whether the stored sign-in went out: only then can an `auth_expired` mean it has expired. */
    let sentStored = false;
    /**
     * Which sign-in this request used (the count an `auth_expired` speaks for). A sign-in count, not the token
     * contents (a refresh changes those, and isn't a new sign-in) or `updatedAt` (markers and state bump that too).
     */
    let usedSignIn = 0;
    if (call.tokens !== undefined) {
      tokens = {};
      for (const [p, t] of Object.entries(call.tokens)) if (t !== undefined) tokens[p] = t;
    } else if (spec.tokens === "required" && spec.provider !== null) {
      // The count is read before the tokens: a sign-in landing during the read then counts as newer than the one sent.
      const count = d.signIns?.of(spec.provider) ?? 0;
      const stored = await d.db.connections.getTokens(spec.provider);
      if (stored === null) return fail("not_connected", false);
      tokens = { [spec.provider]: stored as unknown as Record<string, unknown> };
      sentStored = true;
      usedSignIn = count;
    } else if (spec.tokens === "optional" && spec.provider !== null && d.db.connections.get(spec.provider)?.state === "connected") {
      // An expired sign-in goes anonymous (Chirp ruling): its tokens would only be rejected again.
      const count = d.signIns?.of(spec.provider) ?? 0; // before the read, as above
      const stored = await d.db.connections.getTokens(spec.provider);
      if (stored !== null) {
        tokens = { [spec.provider]: stored as unknown as Record<string, unknown> };
        sentStored = true;
        usedSignIn = count;
      }
    }

    const req: OpRequest = {
      op: call.op, v: spec.v, locale: call.locale ?? d.locale(), args: call.args, cursor,
      ...(tokens !== undefined ? { tokens } : {}),
    };

    const onContinuation = h.continuation ? (state: Record<string, unknown>) => h.continuation?.(state) : undefined;
    for await (const line of d.transport.op(req, { signal: call.signal, idempotent: spec.idempotent, onContinuation })) {
      switch (line.type) {
        case "item":
          await h.item?.(line.data);
          items++;
          break;
        case "progress":
          h.progress?.(line.done, line.total ?? null);
          break;
        case "tokens":
          if (h.tokens) {
            await h.tokens(line.provider, line.tokens);
            break;
          }
          try {
            await persistTokensLine(d.db, line);
          } catch {
            // The op itself is fine (the transport resumes with these tokens): a local failure, reported, never thrown.
            if (!warnings.some((w) => w.code === TOKEN_SAVE_FAILED && w.message === line.provider)) {
              warnings.push({ code: TOKEN_SAVE_FAILED, message: line.provider });
            }
          }
          break;
        case "checkpoint":
          cursor = line.cursor;
          h.checkpoint?.(line.cursor);
          break;
        case "warning":
          warnings.push({ code: line.code, message: line.message });
          break;
        case "heartbeat":
          break;
        case "done":
          d.onProxyState?.(false);
          // The proxy leaves unset fields off the line (never null): an absent one is none.
          return { ok: true, state: line.state ?? null, retryAfterMs: line.retryAfterMs ?? null, cursor, items, warnings };
        case "error":
          if (line.code === "disabled") d.onProxyState?.(true);
          // A sign-in with a wrong password, a register, a deregister of old tokens or an anonymous call sent no
          // stored sign-in, so the stored connection isn't what the store turned down.
          if (line.code === "auth_expired" && spec.provider !== null && sentStored) {
            // The user signed in again while this request was out: the store refused the old sign-in, not the one
            // stored now. Nothing expired, so this is a retryable miss, never `auth_expired` (which would have the run
            // ask to reconnect a connection that reads connected).
            if ((d.signIns?.of(spec.provider) ?? 0) !== usedSignIn) return fail("upstream_error", true);
            d.db.connections.setState(spec.provider, "expired");
            d.onAuthExpired?.(spec.provider);
          }
          // The transport gave up without the relay ever answering: not a failure the relay reported.
          if (line.code === "upstream_error" && line.message === RELAY_UNREACHABLE) return fail("unreachable", line.retryable);
          // No Turnstile token could be had, so nothing was sent.
          if (line.code === "upstream_error" && line.message === CHALLENGE_FAILED) return fail("challenge_failed", false);
          return fail(line.code, line.retryable);
      }
    }
    return call.signal?.aborted ? fail("aborted", false) : fail("upstream_error", true);
  };
}
