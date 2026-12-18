import { KOBO_POLL_MS, KOBO_POLL_TIMEOUT_MS } from "../../core";
import type { PendingSignIn } from "../../db";
import type { KoboTokens } from "../../schema/generated";
import type { EngineApi, SignInState } from "../api";
import type { ServiceEnv } from "../env";
import { decodeKoboActivation, decodeKoboPollStatus } from "../ops/decode";
import { failure, runSignInOp, SIGN_IN_MESSAGE, signInError, signInFailed, TokenSaveFailed } from "./common";

type KoboPending = Extract<PendingSignIn, { provider: "kobo" }>;
type BeginResult = Awaited<ReturnType<EngineApi["koboBegin"]>>;

export interface KoboFlow {
  begin(): ReturnType<EngineApi["koboBegin"]>;
  /** Aborts polling, clears the pending activation and emits `signin` `cancelled`. */
  cancel(): Promise<void>;
  /** On init: a live pending activation restarts polling. */
  resume(): Promise<void>;
  /** Like cancel, without the event: for disconnect and delete-all, where nothing the user started is being cancelled. */
  stop(): Promise<void>;
}

const shown = (p: KoboPending): BeginResult => ({ ok: true, code: p.code, activationUrl: p.activationUrl, expiresAt: p.expiresAt });

/**
 * Kobo device pairing: show a code, then poll until the user activates it on kobo.com. One poll loop at a time;
 * activate ops are `idempotent: false`, so nothing here retries a start, and a cancel stops the loop before its next
 * poll. Tokens that arrive after a cancel are dropped.
 */
export function createKoboFlow(env: ServiceEnv): KoboFlow {
  /**
   * `connected`: the loop stored tokens even though it was stopped (the save was already under way). `dataEpoch`: the
   * data epoch (`db.epoch`) the pairing started in; "Delete all data" or a restore moves it on.
   */
  let poller: { controller: AbortController; done: Promise<void>; connected: boolean; dataEpoch: number } | null = null;
  let starting: Promise<BeginResult> | null = null;
  /** A cancel or stop still clearing the pairing: a begin waits for it, so it can't revive the pairing being cleared. */
  let halting: Promise<unknown> | null = null;
  /** Bumped by every cancel or stop: a start that began before it must not store its activation. */
  let epoch = 0;

  async function end(state: SignInState, message: string | null): Promise<void> {
    await env.db().connections.setPending("kobo", null);
    env.events.data("connections");
    env.events.emit({ type: "signin", provider: "kobo", state, message });
  }

  /** The pairing's data was replaced: stop without touching the new data's pending row, and say it was cancelled. */
  function stale(): void {
    env.events.emit({ type: "signin", provider: "kobo", state: "cancelled", message: SIGN_IN_MESSAGE.cancelled });
  }

  async function poll(p: KoboPending, signal: AbortSignal, entry: { connected: boolean; dataEpoch: number }): Promise<void> {
    const args = { pollUrl: p.pollUrl, deviceId: p.deviceId, serialNumber: p.serialNumber };
    for (;;) {
      await env.sleep(KOBO_POLL_MS, signal);
      if (signal.aborted) return;
      if (env.db().epoch !== entry.dataEpoch) return stale();
      if (env.now() >= p.expiresAt) return end("expired", SIGN_IN_MESSAGE.timeout);
      const seen: { status: "pending" | "complete" | null } = { status: null };
      const db = env.db();
      let stored = false;
      const { outcome, saved, stale: replaced } = await runSignInOp(
        env,
        { op: "kobo.activatePoll", retailer: null, args, signal },
        "kobo",
        async (tokens, current) => {
          if (signal.aborted) return false;
          await db.connections.saveTokens("kobo", tokens, { label: tokens.userEmail ?? null });
          stored = current(); // replaced while saving: the repo dropped the write
          return stored;
        },
        {
          epoch: entry.dataEpoch,
          item: (data) => { seen.status = decodeKoboPollStatus(data) ?? seen.status; },
          onSaveFailed: async () => {
            await env.db().connections.setPending("kobo", null);
            env.events.data("connections");
          },
        },
      );
      if (signal.aborted) {
        // The user activated and the tokens were stored before the stop took effect: it is a connection.
        if (stored) entry.connected = true;
        return;
      }
      if (replaced) return stale();
      if (outcome.ok) {
        if (seen.status !== "complete") continue;
        if (!saved) return end("failed", SIGN_IN_MESSAGE.unavailable);
        return end("connected", null);
      }
      if (outcome.retryable) continue;
      return end("failed", SIGN_IN_MESSAGE[signInError(outcome.code, "kobo")]);
    }
  }

  function ensurePolling(p: KoboPending, dataEpoch: number): void {
    if (poller?.dataEpoch === dataEpoch) return;
    poller?.controller.abort(); // a loop left from data that has since been replaced
    const controller = new AbortController();
    const entry = { controller, done: Promise.resolve(), connected: false, dataEpoch };
    entry.done = poll(p, controller.signal, entry)
      .catch(async (e: unknown) => {
        // A local failure (a rejected sleep, env.db()): end the pairing rather than leave it waiting silently.
        // A token save failure has already cleared the activation and emitted `failed`.
        if (controller.signal.aborted || e instanceof TokenSaveFailed) return;
        await end("failed", SIGN_IN_MESSAGE.unavailable).catch(() => {});
      })
      .finally(() => {
        if (poller === entry) poller = null;
      });
    poller = entry;
  }

  async function start(): Promise<BeginResult> {
    const startedAt = epoch;
    if (halting) await halting;
    if (epoch !== startedAt) return failure("cancelled"); // cancelled while it waited
    const db = env.db();
    const dataEpoch = db.epoch;
    const existing = await db.connections.getPending("kobo", env.now());
    if (existing?.provider === "kobo") {
      ensurePolling(existing, dataEpoch);
      return shown(existing);
    }
    let stored: KoboTokens | null = null;
    try {
      stored = await db.connections.getTokens("kobo");
    } catch {
      // unreadable tokens: pair as a new device
    }
    const args = stored ? { deviceId: stored.deviceId, serialNumber: stored.serialNumber } : {};
    const got: { activation: ReturnType<typeof decodeKoboActivation> } = { activation: null };
    const { outcome } = await runSignInOp(
      env,
      { op: "kobo.activateStart", retailer: null, args },
      "kobo",
      async () => false,   // activateStart issues no tokens; any sent are dropped
      { epoch: dataEpoch, item: (data) => { got.activation ??= decodeKoboActivation(data); } },
    );
    // Cancelled, or the data was replaced, while the code was fetched: it must not become a pending activation.
    if (epoch !== startedAt || db.epoch !== dataEpoch) return failure("cancelled");
    if (!outcome.ok) return signInFailed(env, "kobo", signInError(outcome.code, "kobo"));
    if (!got.activation) return signInFailed(env, "kobo", "unavailable");

    const now = env.now();
    const pending: KoboPending = { provider: "kobo", ...got.activation, createdAt: now, expiresAt: now + KOBO_POLL_TIMEOUT_MS };
    await db.connections.setPending("kobo", pending);
    if (epoch !== startedAt || db.epoch !== dataEpoch) {
      await db.connections.setPending("kobo", null);
      return failure("cancelled");
    }
    env.events.data("connections");
    env.events.emit({ type: "signin", provider: "kobo", state: "waiting", message: null });
    ensurePolling(pending, dataEpoch);
    return shown(pending);
  }

  /** Synchronously aborts the loop and invalidates any start in flight, then waits for the loop to stop and clears
   *  the pending activation. Returns whether the loop connected anyway (its save was already under way). A begin made
   *  meanwhile waits for it to end. */
  function halt(): Promise<{ connected: boolean }> {
    const run = (async () => {
      epoch++;
      const current = poller;
      const wasStarting = starting !== null;
      poller = null;
      current?.controller.abort();
      await current?.done;
      const db = env.db();
      const hadPending = (await db.connections.getPending("kobo", env.now())) !== null;
      await db.connections.setPending("kobo", null);
      if (current || wasStarting || hadPending) env.events.data("connections");
      return { connected: current?.connected ?? false };
    })();
    const settled = run.catch(() => {});
    halting = settled;
    void settled.then(() => {
      if (halting === settled) halting = null;
    });
    return run;
  }

  return {
    begin() {
      if (starting) return starting;
      const run = start().finally(() => {
        if (starting === run) starting = null;
      });
      starting = run;
      return run;
    },
    async cancel() {
      const { connected } = await halt();
      // Too late to cancel: Kobo was activated and is now connected, so say that instead.
      if (connected) env.events.emit({ type: "signin", provider: "kobo", state: "connected", message: null });
      else env.events.emit({ type: "signin", provider: "kobo", state: "cancelled", message: SIGN_IN_MESSAGE.cancelled });
    },
    async stop() {
      await halt();
    },
    async resume() {
      const db = env.db();
      const dataEpoch = db.epoch;
      const p = await db.connections.getPending("kobo", env.now());
      if (p?.provider === "kobo") ensurePolling(p, dataEpoch);
    },
  };
}
