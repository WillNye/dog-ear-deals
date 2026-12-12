import type {
  AmazonTokens, ChirpTokens, ErrorLine, KoboTokens, LibroTokens, OpRequest, StreamLine,
} from "../schema/generated";
import type { OpOptions, Transport } from "./proxyTransport";

/**
 * One scripted step of a fake op stream. `heartbeat` lines are reported through `opts.onEvent` and never yielded,
 * `delayMs` waits, `hang` never ends until the op's signal aborts, and `continued` plays a `done` + `state.more` that
 * ProxyTransport continued past: its state goes to `opts.onContinuation`, then a `continue` event.
 */
export type FakeStep = StreamLine | { delayMs: number } | { hang: true } | { continued: Record<string, unknown> };
/** Builds the steps of one call. `callIndex` counts the earlier calls with the same `req.op`. */
export type FakeRoute = (req: OpRequest, callIndex: number) => FakeStep[] | Promise<FakeStep[]>;

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

function untilAborted(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (!signal) return; // a hang without a signal never ends
    if (signal.aborted) return resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/**
 * A Transport that replays scripted lines, as ProxyTransport would yield them after its own resume logic.
 *
 * - Lines are shaped as on the wire (the proxy serializes with `exclude_none`): a line's own null fields are absent,
 *   so a plain done is `{ type: "done" }` and a progress without a total has no `total`. Read them with `?? null`.
 *   Item `data` and `done.state` are dicts on the proxy side, so null values inside them stay.
 * - It never emits a raw drop. A route whose steps run out without a `done` or `error` line (and without an abort)
 *   ends with a retryable `upstream_error`, which is what ProxyTransport yields when its resumes run out.
 * - A scripted `done` with `state.more: true` throws: ProxyTransport continues those itself and never yields one.
 */
export class FakeTransport implements Transport {
  readonly calls: { req: OpRequest; opts?: OpOptions }[] = [];
  private readonly routes: Partial<Record<string, FakeRoute>>;
  private readonly sleep: ((ms: number) => Promise<void>) | undefined;
  private readonly counts = new Map<string, number>();

  constructor(routes: Partial<Record<string, FakeRoute>>, o?: { sleep?: (ms: number) => Promise<void> }) {
    this.routes = routes;
    this.sleep = o?.sleep;
  }

  op(req: OpRequest, opts?: OpOptions): AsyncIterable<StreamLine> {
    const callIndex = this.counts.get(req.op) ?? 0;
    this.counts.set(req.op, callIndex + 1);
    this.calls.push({ req: structuredClone(req), opts });
    return this.replay(req, callIndex, opts);
  }

  private async *replay(req: OpRequest, callIndex: number, opts?: OpOptions): AsyncGenerator<StreamLine> {
    const signal = opts?.signal;
    const route = this.routes[req.op];
    const steps: FakeStep[] = route ? await route(req, callIndex) : [line.error("unknown_op")];
    let continuations = 0;
    for (const step of steps) {
      if (signal?.aborted) return;
      if ("delayMs" in step) {
        await (this.sleep ? this.sleep(step.delayMs) : defaultSleep(step.delayMs, signal));
        continue;
      }
      if ("hang" in step) {
        await untilAborted(signal);
        return;
      }
      if ("continued" in step) {
        continuations += 1;
        opts?.onContinuation?.({ ...step.continued, more: true });
        opts?.onEvent?.({ type: "continue", count: continuations });
        continue;
      }
      if (step.type === "heartbeat") {
        opts?.onEvent?.({ type: "heartbeat" });
        continue;
      }
      if (step.type === "done" && (step.state as { more?: unknown } | null | undefined)?.more === true) {
        throw new Error("FakeTransport: ProxyTransport never yields a done line with state.more; script the continuation as one stream");
      }
      yield step;
      if (step.type === "done" || step.type === "error") return;
    }
    if (!signal?.aborted) yield line.error("upstream_error", true);
  }
}

export const line = {
  item(data: Record<string, unknown>): StreamLine {
    return { type: "item", data };
  },
  /** `total` is omitted when null, as on the wire. */
  progress(done: number, total: number | null = null): StreamLine {
    return (total === null ? { type: "progress", done } : { type: "progress", done, total }) as StreamLine;
  },
  tokens(provider: "amazon" | "chirp" | "librofm" | "kobo", tokens: Record<string, unknown>): StreamLine {
    return { type: "tokens", provider, tokens };
  },
  /** `message` defaults to `code`. */
  warning(code: string, message: string = code): StreamLine {
    return { type: "warning", code, message };
  },
  checkpoint(cursor: string): StreamLine {
    return { type: "checkpoint", cursor };
  },
  /** `state` and `retryAfterMs` are omitted when null, as on the wire: `line.done()` is `{ type: "done" }`. */
  done(state: Record<string, unknown> | null = null, retryAfterMs: number | null = null): StreamLine {
    return {
      type: "done", ...(state === null ? {} : { state }), ...(retryAfterMs === null ? {} : { retryAfterMs }),
    } as StreamLine;
  },
  /** `message` is the code; `retryable` defaults to false. */
  error(code: ErrorLine["code"], retryable = false): StreamLine {
    return { type: "error", code, message: code, retryable };
  },
};

/** Fixture tokens. Every string value (except Amazon's region code) contains "fake-secret", so log-spy tests can
 *  search for it. So the Kobo `deviceId` and `serialNumber` are not the 64- and 32-character hex values the real
 *  `kobo.activateStart` / `activatePoll` args require: code that validates them before reuse must not run on these. */
export const FAKE_TOKENS: { amazon: AmazonTokens; chirp: ChirpTokens; librofm: LibroTokens; kobo: KoboTokens } = {
  amazon: {
    accessToken: "fake-secret-amazon-access-token",
    accessTokenExpiresMs: 4_102_444_800_000, // 2100-01-01: never expires in a test, whatever the clock does
    adpToken: "fake-secret-amazon-adp-token",
    deviceName: "fake-secret-amazon-device-name",
    devicePrivateKey: "fake-secret-amazon-device-private-key",
    deviceSerial: "fake-secret-amazon-device-serial",
    locale: "us",
    refreshToken: "fake-secret-amazon-refresh-token",
    storeAuthenticationCookie: { cookie: "fake-secret-amazon-store-cookie" },
    websiteCookies: { "session-id": "fake-secret-amazon-session-id", "at-main": "fake-secret-amazon-at-main" },
  },
  chirp: { token: "fake-secret-chirp-token" },
  librofm: { accessToken: "fake-secret-librofm-access-token" },
  kobo: {
    accessToken: "fake-secret-kobo-access-token",
    deviceId: "fake-secret-kobo-device-id",
    refreshToken: "fake-secret-kobo-refresh-token",
    serialNumber: "fake-secret-kobo-serial-number",
    userEmail: "fake-secret-kobo-user@example.com",
    userId: "fake-secret-kobo-user-id",
    userKey: "fake-secret-kobo-user-key",
  },
};

function tokenStrings(v: unknown, out: string[]): string[] {
  if (typeof v === "string") out.push(v);
  else if (v !== null && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) if (k !== "locale") tokenStrings(x, out);
  }
  return out;
}

/** The password the fake sign-in routes refuse (as well as the plain "wrong"). It carries the "fake-secret" mark, so
 *  log-spy tests also catch a failed sign-in's password. */
export const FAKE_WRONG_PASSWORD = "fake-secret-wrong-password";

/** Every token string in FAKE_TOKENS, plus "fake-secret-password" (the fixture password for sign-in tests) and
 *  FAKE_WRONG_PASSWORD. */
export const FAKE_SECRETS: readonly string[] = [...tokenStrings(FAKE_TOKENS, []), "fake-secret-password", FAKE_WRONG_PASSWORD];
