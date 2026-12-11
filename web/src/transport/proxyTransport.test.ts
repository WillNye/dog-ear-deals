import { describe, expect, it, vi } from "vitest";
import type { OpRequest, StreamLine } from "../schema/generated";
import { sha256Hex } from "./contentHash";
import { streamOf } from "./testStreams";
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
function setup(responder: Responder, maxResumes?: number) {
  const calls: RequestInit[] = [];
  const f = vi.fn(async (_u: unknown, init?: RequestInit) => {
    calls.push(init!);
    return responder(init!, calls.length - 1);
  });
  const sessions = fakeSessions();
  const t = new ProxyTransport({ proxyUrl: "https://p", sessions, fetch: f as typeof fetch, maxResumes });
  const bodies = () => calls.map((c) => JSON.parse(c.body as string) as OpRequest);
  return { t, calls, bodies, sessions };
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
});
