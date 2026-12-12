import { describe, expect, it, vi } from "vitest";
import type { OpRequest, StreamLine } from "../schema/generated";
import { sha256Hex } from "./contentHash";
import { streamOf } from "../test/streams";
import { CHALLENGE_FAILED, ProxyTransport, RELAY_UNREACHABLE, type TransportEvent } from "./proxyTransport";
import type { SessionManager } from "./session";

const REQ: OpRequest = { op: "kobo.library", v: 1, locale: "us", args: { a: 1 }, tokens: { kobo: { rt: "old" } } };
const nd = (...lines: unknown[]) => lines.map((l) => JSON.stringify(l) + "\n").join("");
const ok = (...chunks: string[]) => new Response(streamOf(chunks), { status: 200 });
const jsonRes = (status: number, code: string) => new Response(JSON.stringify({ code, message: code }), { status });
const item = (id: string) => ({ type: "item", id });
const done = { type: "done", summary: null };

function fakeSessions(): SessionManager & { calls: unknown[] } {
  let n = 0;
  const calls: unknown[] = [];
  return {
    calls,
    getSession: vi.fn(async (o?: { forceRenew?: boolean }) => {
      calls.push(o);
      n += o?.forceRenew ? 1 : 0;
      return `sess${n}`;
    }),
  } as unknown as SessionManager & { calls: unknown[] };
}

type Responder = (init: RequestInit, i: number) => Response | Promise<Response>;
function setup(
  responder: Responder,
  maxResumes?: number,
  sessions: SessionManager = fakeSessions(),
  maxContinuations?: number,
) {
  const sleeps: number[] = [];
  const calls: RequestInit[] = [];
  const f = vi.fn(async (_u: unknown, init?: RequestInit) => {
    calls.push(init!);
    return responder(init!, calls.length - 1);
  });
  const t = new ProxyTransport({
    proxyUrl: "https://p",
    sessions,
    fetch: f as typeof fetch,
    maxResumes,
    maxContinuations,
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
  });
  const bodies = () => calls.map((c) => JSON.parse(c.body as string) as OpRequest);
  return { t, calls, bodies, sessions: sessions as SessionManager & { calls: unknown[] }, sleeps };
}
async function collect(it: AsyncIterable<StreamLine>) {
  const out: StreamLine[] = [];
  for await (const x of it) out.push(x);
  return out;
}

describe("ProxyTransport", () => {
  it("sends x-amz-content-sha256 and session headers", async () => {
    const { t, calls } = setup(() => ok(nd(item("A"), { type: "heartbeat" }, done)));
    const out = await collect(t.op(REQ));
    expect(out.map((l) => l.type)).toEqual(["item", "done"]); // heartbeat swallowed
    const h = calls[0].headers as Record<string, string>;
    expect(h["x-dogear-session"]).toBe("sess0");
    expect(h["content-type"]).toBe("application/json");
    expect(h["x-amz-content-sha256"]).toBe(await sha256Hex(calls[0].body as string));
  });

  it("reports swallowed heartbeats and resume attempts to onEvent", async () => {
    const { t } = setup((_i, n) =>
      n === 0 ? ok(nd({ type: "heartbeat" }, item("A"))) : ok(nd({ type: "heartbeat" }, done)),
    );
    const events: string[] = [];
    const out = await collect(t.op(REQ, { onEvent: (e) => events.push(e.type) }));
    expect(out.map((l) => l.type)).toEqual(["item", "done"]);
    expect(events).toEqual(["heartbeat", "resume", "heartbeat"]);
  });

  it("resumes from last checkpoint after a dropped stream", async () => {
    const { t, bodies } = setup((_i, n) =>
      n === 0 ? ok(nd(item("A"), { type: "checkpoint", cursor: "c1" }, item("B"))) : ok(nd(item("B"), done)),
    );
    const out = await collect(t.op(REQ));
    expect(out.map((l) => (l.type === "item" ? (l as unknown as { id: string }).id : l.type))).toEqual(["A", "checkpoint", "B", "B", "done"]);
    expect(bodies()[1].cursor).toBe("c1");
    expect(bodies()[1].op).toBe(REQ.op);
    expect(out.at(-1)?.type).toBe("done");
  });

  it("gives up after maxResumes with retryable upstream_error", async () => {
    const { t, calls } = setup(() => ok(nd(item("A"))), 2);
    const out = await collect(t.op(REQ));
    expect(calls).toHaveLength(3);
    expect(out.at(-1)).toMatchObject({ type: "error", code: "upstream_error", retryable: true });
  });

  it("an op that never got an answer from the relay gives up with the relay_unreachable upstream_error", async () => {
    const { SessionError } = await import("./session");
    for (const sessions of [fakeSessions(), { getSession: vi.fn(async () => { throw new SessionError("unavailable"); }) }]) {
      const { t } = setup(() => Promise.reject(new TypeError("net")), 2, sessions as unknown as SessionManager);
      const out = await collect(t.op(REQ));
      expect(out).toEqual([{ type: "error", code: "upstream_error", message: RELAY_UNREACHABLE, retryable: true }]);
    }
  });

  it("a session that can't be had because Turnstile failed ends the op at once, without asking again", async () => {
    const { SessionError } = await import("./session");
    const getSession = vi.fn(async () => { throw new SessionError("challenge_failed"); });
    const { t, calls, sleeps } = setup(() => ok(nd(done)), 3, { getSession } as unknown as SessionManager);
    expect(await collect(t.op(REQ))).toEqual([{ type: "error", code: "upstream_error", message: CHALLENGE_FAILED, retryable: false }]);
    expect(getSession).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(0);
    expect(sleeps).toEqual([]);
  });

  it("an op the relay answered, even with a failure, gives up with a plain upstream_error", async () => {
    for (const responder of [(_i: RequestInit, n: number) => (n === 0 ? jsonRes(502, "x") : Promise.reject(new TypeError("net"))),
      () => ok(nd(item("A")))]) {
      const { t } = setup(responder, 2);
      const out = await collect(t.op(REQ));
      expect(out.at(-1)).toEqual({ type: "error", code: "upstream_error", message: "upstream_error", retryable: true });
    }
  });

  it("delivers tokens before a later error", async () => {
    const { t: t } = setup(
      (_i, n) => (n === 0 ? ok(nd({ type: "tokens", provider: "kobo", tokens: { rt: "new" } })) : Promise.reject(new TypeError("net"))),
    );
    const out = await collect(t.op(REQ));
    expect(out[0].type).toBe("tokens");
    expect(out.at(-1)).toMatchObject({ code: "upstream_error" });
  });

  it("sends updated tokens on resume", async () => {
    const { t, bodies } = setup((_i, n) =>
      n === 0 ? ok(nd({ type: "tokens", provider: "kobo", tokens: { rt: "new" } })) : ok(nd(done)),
    );
    await collect(t.op(REQ));
    expect(bodies()[0].tokens).toEqual({ kobo: { rt: "old" } });
    expect(bodies()[1].tokens).toEqual({ kobo: { rt: "new" } });
  });

  it("maps 503 disabled", async () => {
    const { t, calls } = setup(() => jsonRes(503, "disabled"));
    expect(await collect(t.op(REQ))).toEqual([{ type: "error", code: "disabled", message: "disabled", retryable: false }]);
    expect(calls).toHaveLength(1);
  });

  it("maps 400/413 to non-retryable bad_request without resuming", async () => {
    for (const s of [400, 413]) {
      const { t, calls } = setup(() => jsonRes(s, "bad_request"));
      const out = await collect(t.op(REQ));
      expect(out).toMatchObject([{ type: "error", code: "bad_request", retryable: false }]);
      expect(calls).toHaveLength(1);
    }
  });

  it("retries once on 401 session_invalid", async () => {
    const { t, calls, sessions } = setup((_i, n) => (n === 0 ? jsonRes(401, "session_invalid") : ok(nd(done))));
    const out = await collect(t.op(REQ));
    expect(out.map((l) => l.type)).toEqual(["done"]);
    expect(calls).toHaveLength(2);
    expect(sessions.calls).toContainEqual({ forceRenew: true });
    expect((calls[1].headers as Record<string, string>)["x-dogear-session"]).toBe("sess1");
  });

  it("yields session_invalid if 401 persists after renewal", async () => {
    const { t, calls } = setup(() => jsonRes(401, "session_invalid"));
    const out = await collect(t.op(REQ));
    expect(out).toMatchObject([{ code: "session_invalid", retryable: false }]);
    expect(calls).toHaveLength(2);
  });

  it("maps session failures to error lines", async () => {
    const { SessionError } = await import("./session");
    for (const [code, want] of [["disabled", "disabled"], ["session_invalid", "session_invalid"]] as const) {
      const sessions = { getSession: async () => { throw new SessionError(code); } } as unknown as SessionManager;
      const f = vi.fn();
      const t = new ProxyTransport({ proxyUrl: "https://p", sessions, fetch: f as unknown as typeof fetch });
      expect(await collect(t.op(REQ))).toMatchObject([{ code: want, retryable: false }]);
      expect(f).not.toHaveBeenCalled();
    }
  });

  it("stops quietly on abort, without resuming or yielding an error", async () => {
    const ac = new AbortController();
    const { t, calls } = setup(
      () => new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(nd(item("A")))); } }), { status: 200 }),
    );
    const out: StreamLine[] = [];
    for await (const l of t.op(REQ, { signal: ac.signal })) {
      out.push(l);
      setTimeout(() => ac.abort(), 5);
    }
    expect(out.map((l) => l.type)).toEqual(["item"]);
    expect(calls).toHaveLength(1);
    expect(calls[0].signal).toBe(ac.signal);
  });

  it("stops at once on abort while the session is still renewing (a Turnstile wait or a stalled request)", async () => {
    const getSession = vi.fn(() => new Promise<string>(() => {}));
    const { t, calls } = setup(() => ok(nd(done)), 3, { getSession } as unknown as SessionManager);
    const ac = new AbortController();
    const out = collect(t.op(REQ, { signal: ac.signal }));
    await Promise.resolve();
    ac.abort();
    expect(await out).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("does not resume after a retryable server error line", async () => {
    const err = { type: "error", code: "throttled", message: "slow", retryable: true };
    const { t, calls } = setup(() => ok(nd(item("A"), err)));
    const out = await collect(t.op(REQ));
    expect(out.at(-1)).toMatchObject({ code: "throttled", retryable: true });
    expect(calls).toHaveLength(1);
  });

  it("advances the cursor across two consecutive resumes", async () => {
    const { t, bodies } = setup((_i, n) =>
      n === 0
        ? ok(nd({ type: "checkpoint", cursor: "c1" }))
        : n === 1
          ? ok(nd({ type: "checkpoint", cursor: "c2" }))
          : ok(nd(done)),
    );
    const out = await collect(t.op(REQ));
    expect(out.at(-1)?.type).toBe("done");
    expect(bodies().map((b) => b.cursor)).toEqual([undefined, "c1", "c2"]);
  });

  it("resets the resume budget after a checkpoint and backs off between resumes", async () => {
    const { t, calls, sleeps } = setup((_i, n) => {
      if (n === 0) return ok(nd({ type: "checkpoint", cursor: "c1" }));
      if (n === 1) return ok(nd({ type: "checkpoint", cursor: "c2" }));
      return ok(nd(done));
    }, 1);
    const out = await collect(t.op(REQ));
    expect(out.at(-1)?.type).toBe("done");
    expect(calls).toHaveLength(3); // two drops with maxResumes=1 only works if checkpoints reset the budget
    expect(sleeps).toEqual([500, 500]);
  });

  it("backs off 500ms x attempt", async () => {
    const { t, sleeps } = setup(() => ok(nd(item("A"))), 3);
    await collect(t.op(REQ));
    expect(sleeps).toEqual([500, 1000, 1500]);
  });

  it("resumes after a malformed line", async () => {
    const { t, calls } = setup((_i, n) => (n === 0 ? ok("{not json\n") : ok(nd(done))));
    expect((await collect(t.op(REQ))).at(-1)?.type).toBe("done");
    expect(calls).toHaveLength(2);
  });

  it("treats session network failures as resumable, then upstream_error", async () => {
    const { SessionError } = await import("./session");
    const getSession = vi.fn(async () => {
      throw new SessionError("unavailable");
    });
    const { t, calls } = setup(() => ok(nd(done)), 2, { getSession } as unknown as SessionManager);
    const out = await collect(t.op(REQ));
    expect(out).toMatchObject([{ type: "error", code: "upstream_error", retryable: true }]);
    expect(getSession).toHaveBeenCalledTimes(3);
    expect(calls).toHaveLength(0);
  });

  it("recovers when the session endpoint comes back", async () => {
    const { SessionError } = await import("./session");
    let n = 0;
    const getSession = vi.fn(async () => {
      if (n++ === 0) throw new TypeError("net");
      if (n === 2) throw new SessionError("unavailable");
      return "s";
    });
    const { t } = setup(() => ok(nd(done)), 3, { getSession } as unknown as SessionManager);
    expect((await collect(t.op(REQ))).map((l) => l.type)).toEqual(["done"]);
  });

  it("cancels the response body on non-streaming paths", async () => {
    for (const status of [401, 503, 400, 429]) {
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({ start() {}, cancel });
      const { t } = setup(() => new Response(body, { status }));
      await collect(t.op(REQ));
      expect(cancel).toHaveBeenCalled();
    }
  });
  describe("continuation after done + state.more", () => {
    const more = { type: "done", state: { more: true } };
    const cp = (c: string) => ({ type: "checkpoint", cursor: c });

    it("continues from the checkpoint with merged tokens and yields only the final done", async () => {
      const { t, bodies, sleeps } = setup((_i, n) =>
        n === 0
          ? ok(nd(item("A"), { type: "tokens", provider: "kobo", tokens: { rt: "new" } }, cp("c1"), more))
          : n === 1
            ? ok(nd(item("B"), cp("c2"), more))
            : ok(nd(item("C"), done)),
      );
      const events: TransportEvent[] = [];
      const out = await collect(t.op(REQ, { onEvent: (e) => events.push(e) }));
      expect(out.map((l) => l.type)).toEqual(["item", "tokens", "checkpoint", "item", "checkpoint", "item", "done"]);
      expect(out.filter((l) => l.type === "done")).toEqual([done]);
      expect(bodies().map((b) => b.cursor)).toEqual([undefined, "c1", "c2"]);
      expect(bodies()[1].tokens).toEqual({ kobo: { rt: "new" } });
      expect(events).toEqual([
        { type: "continue", count: 1 },
        { type: "continue", count: 2 },
      ]);
      expect(sleeps).toEqual([]); // no backoff: a continuation is not a failure
    });

    it("hands each intermediate done.state to onContinuation, in order, before continuing", async () => {
      const r1 = { more: true, removed: [{ key: "kobo_ebook", title: "A", authors: "X" }] };
      const r2 = { more: true, removed: [{ key: "kobo_audiobook", title: "B", authors: "Y" }] };
      const { t } = setup((_i, n) =>
        n === 0 ? ok(nd(cp("c1"), { type: "done", state: r1 }))
          : n === 1 ? ok(nd(cp("c2"), { type: "done", state: r2 }))
            : ok(nd(done)),
      );
      const states: unknown[] = [];
      const out = await collect(t.op(REQ, { onContinuation: (s) => states.push(s) }));
      expect(states).toEqual([r1, r2]);
      expect(out.filter((l) => l.type === "done")).toEqual([done]);
    });

    it("does not call onContinuation for a more it gives up on (no checkpoint)", async () => {
      const onContinuation = vi.fn();
      const { t } = setup(() => ok(nd({ type: "done", state: { more: true, removed: [] } })));
      const out = await collect(t.op(REQ, { onContinuation }));
      expect(out.at(-1)).toMatchObject({ type: "error", code: "upstream_error" });
      expect(onContinuation).not.toHaveBeenCalled();
    });

    it("does not spend the resume budget on continuations", async () => {
      // maxResumes=1: drop, continue, drop, continue, done only works if continuations leave the budget alone.
      const { t, calls } = setup(
        (_i, n) =>
          [
            () => ok(nd(cp("c1"))), // drop after progress
            () => ok(nd(cp("c2"), more)),
            () => ok(nd(item("x"))), // drop without progress (resume 1 of 1)
            () => ok(nd(cp("c3"), more)),
            () => ok(nd(done)),
          ][n](),
        1,
      );
      const out = await collect(t.op(REQ));
      expect(out.at(-1)).toEqual(done);
      expect(calls).toHaveLength(5);
    });

    it("gives up with retryable upstream_error after maxContinuations", async () => {
      let c = 0;
      const { t, calls } = setup(() => ok(nd(cp(`c${++c}`), more)), 3, fakeSessions(), 2);
      const out = await collect(t.op(REQ));
      expect(calls).toHaveLength(3);
      expect(out.at(-1)).toEqual({ type: "error", code: "upstream_error", message: "upstream_error", retryable: true });
      expect(out.some((l) => l.type === "done")).toBe(false);
    });

    it("defaults to a cap of 200 continuations", async () => {
      let c = 0;
      const { t, calls } = setup(() => ok(nd(cp(`c${++c}`), more)));
      const out = await collect(t.op(REQ));
      expect(calls).toHaveLength(201);
      expect(out.at(-1)).toMatchObject({ code: "upstream_error", retryable: true });
    });

    it("treats more without a checkpoint in that response as a failure, not a loop", async () => {
      const { t, calls } = setup(() => ok(nd(item("A"), more)));
      const out = await collect(t.op({ ...REQ, cursor: "start" }));
      expect(calls).toHaveLength(1);
      expect(out.at(-1)).toMatchObject({ code: "upstream_error", retryable: true });
    });

    it("passes through a done whose state has no more", async () => {
      const final = { type: "done", state: { syncToken: "s" } };
      const { t, calls } = setup(() => ok(nd(cp("c1"), final)));
      expect((await collect(t.op(REQ))).at(-1)).toEqual(final);
      expect(calls).toHaveLength(1);
    });
  });

  describe("non-idempotent ops", () => {
    it("never resumes after a dropped stream", async () => {
      const { t, calls } = setup(() => ok(nd({ type: "tokens", provider: "amazon", tokens: { a: 1 } })));
      const out = await collect(t.op(REQ, { idempotent: false }));
      expect(calls).toHaveLength(1);
      expect(out.map((l) => l.type)).toEqual(["tokens", "error"]);
      expect(out.at(-1)).toMatchObject({ code: "upstream_error", retryable: true });
    });

    it("never resumes after a network error or a 5xx", async () => {
      for (const responder of [() => Promise.reject(new TypeError("net")), () => jsonRes(502, "x")]) {
        const { t, calls, sleeps } = setup(responder);
        const out = await collect(t.op(REQ, { idempotent: false }));
        expect(calls).toHaveLength(1);
        expect(sleeps).toEqual([]);
        expect(out).toMatchObject([{ code: "upstream_error", retryable: true }]);
      }
    });

    it("never continues after done + state.more", async () => {
      const { t, calls } = setup(() => ok(nd({ type: "checkpoint", cursor: "c1" }, { type: "done", state: { more: true } })));
      const out = await collect(t.op(REQ, { idempotent: false }));
      expect(calls).toHaveLength(1);
      expect(out.at(-1)).toMatchObject({ code: "upstream_error", retryable: true });
    });

    it("still renews the session once on 401, since the op never ran", async () => {
      const { t, calls } = setup((_i, n) => (n === 0 ? jsonRes(401, "session_invalid") : ok(nd(done))));
      expect((await collect(t.op(REQ, { idempotent: false }))).map((l) => l.type)).toEqual(["done"]);
      expect(calls).toHaveLength(2);
    });

    it("still retries a session failure before anything was sent", async () => {
      const { SessionError } = await import("./session");
      let n = 0;
      const getSession = vi.fn(async () => {
        if (n++ === 0) throw new SessionError("unavailable");
        return "s";
      });
      const { t, calls } = setup(() => ok(nd(done)), 3, { getSession } as unknown as SessionManager);
      expect((await collect(t.op(REQ, { idempotent: false }))).map((l) => l.type)).toEqual(["done"]);
      expect(calls).toHaveLength(1);
    });
  });

  it("maps 429 to retryable rate_limited without resuming", async () => {
    const { t, calls, sleeps } = setup(() => jsonRes(429, "rate_limited"));
    const out = await collect(t.op(REQ));
    expect(out).toEqual([{ type: "error", code: "rate_limited", message: "rate_limited", retryable: true }]);
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it("maps the app disabled-gate 503 body to disabled", async () => {
    const { t } = setup(() => new Response(JSON.stringify({ code: "disabled", message: "proxy disabled" }), { status: 503 }));
    expect(await collect(t.op(REQ))).toMatchObject([{ code: "disabled", retryable: false }]);
  });
});

describe("ProxyTransport request size", () => {
  it("refuses a request over the proxy's byte limit without sending it", async () => {
    // Under 65,536 UTF-16 code units but over 65,536 UTF-8 bytes: the proxy would answer 413.
    const big: OpRequest = { ...REQ, args: { books: [{ key: "k", title: "語".repeat(30_000), authors: "" }] } };
    expect(JSON.stringify(big).length).toBeLessThan(65_536);
    const { t, calls } = setup(() => ok(nd(done)));
    const out = await collect(t.op(big));
    expect(calls).toHaveLength(0);
    expect(out).toEqual([{ type: "error", code: "bad_request", message: "bad_request", retryable: false }]);
  });
});
