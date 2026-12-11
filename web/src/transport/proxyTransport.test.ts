import { describe, expect, it, vi } from "vitest";
import type { OpRequest, StreamLine } from "../schema/generated";
import { sha256Hex } from "./contentHash";
import { streamOf } from "../test/streams";
import { ProxyTransport } from "./proxyTransport";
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
function setup(responder: Responder, maxResumes?: number, sessions: SessionManager = fakeSessions()) {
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
    for (const status of [401, 503, 400]) {
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({ start() {}, cancel });
      const { t } = setup(() => new Response(body, { status }));
      await collect(t.op(REQ));
      expect(cancel).toHaveBeenCalled();
    }
  });
});
