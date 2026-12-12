import { describe, expect, it, vi } from "vitest";
import { FAKE_SECRETS, FAKE_TOKENS, FAKE_WRONG_PASSWORD, FakeTransport, line } from "./fakeTransport";

const req = <E extends object = object>(op: string, extra: E = {} as E) => ({ op, v: 1, locale: "us" as const, ...extra });
async function collect(it: AsyncIterable<unknown>) { const out = []; for await (const x of it) out.push(x); return out; }

describe("FakeTransport", () => {
  it("replays a route's lines in order and records a copy of the request", async () => {
    const t = new FakeTransport({ "kobo.library": () => [line.item({ n: 1 }), line.checkpoint("c1"), line.done({ syncToken: "s" })] });
    const r = req("kobo.library", { args: { a: 1 } });
    const out = await collect(t.op(r));
    (r.args as { a: number }).a = 2;
    expect(out).toEqual([line.item({ n: 1 }), line.checkpoint("c1"), line.done({ syncToken: "s" })]);
    expect(t.calls[0].req.args).toEqual({ a: 1 });
  });
  it("passes a per-op call index", async () => {
    const seen: number[] = [];
    const t = new FakeTransport({ x: (_r, i) => { seen.push(i); return [line.done()]; }, y: (_r, i) => { seen.push(i); return [line.done()]; } });
    await collect(t.op(req("x"))); await collect(t.op(req("y"))); await collect(t.op(req("x")));
    expect(seen).toEqual([0, 0, 1]);
  });
  it("yields unknown_op for an op without a route", async () => {
    expect(await collect(new FakeTransport({}).op(req("nope")))).toEqual([line.error("unknown_op")]);
  });
  it("swallows heartbeats and reports them through onEvent", async () => {
    const onEvent = vi.fn();
    const t = new FakeTransport({ x: () => [{ type: "heartbeat" }, line.done()] });
    expect(await collect(t.op(req("x"), { onEvent }))).toEqual([line.done()]);
    expect(onEvent).toHaveBeenCalledWith({ type: "heartbeat" });
  });
  it("stops after done or error", async () => {
    const t = new FakeTransport({ x: () => [line.error("throttled", true), line.item({ late: true })] });
    expect(await collect(t.op(req("x")))).toEqual([line.error("throttled", true)]);
  });
  it("uses the injected sleep for delays", async () => {
    const sleep = vi.fn(async () => {});
    await collect(new FakeTransport({ x: () => [{ delayMs: 700 }, line.done()] }, { sleep }).op(req("x")));
    expect(sleep).toHaveBeenCalledWith(700);
  });
  it("ends quietly when a hang is aborted", async () => {
    const ac = new AbortController();
    const t = new FakeTransport({ x: () => [line.item({ n: 1 }), { hang: true }, line.done()] });
    const p = collect(t.op(req("x"), { signal: ac.signal }));
    setTimeout(() => ac.abort(), 5);
    expect(await p).toEqual([line.item({ n: 1 })]);
  });
  it("ends quietly when the signal is already aborted", async () => {
    const ac = new AbortController(); ac.abort();
    expect(await collect(new FakeTransport({ x: () => [line.done()] }).op(req("x"), { signal: ac.signal }))).toEqual([]);
  });
  it("ends a route without a terminal line with a retryable upstream_error, as ProxyTransport does", async () => {
    const t = new FakeTransport({ x: () => [line.item({ n: 1 }), line.checkpoint("c1")] });
    expect(await collect(t.op(req("x")))).toEqual([line.item({ n: 1 }), line.checkpoint("c1"), line.error("upstream_error", true)]);
  });
  it("refuses a scripted done with state.more, which ProxyTransport never yields", async () => {
    const t = new FakeTransport({ x: () => [line.done({ more: true })] });
    await expect(collect(t.op(req("x")))).rejects.toThrow(/state\.more/);
  });
  it("builds lines with the documented defaults", () => {
    expect(line.warning("partial")).toEqual({ type: "warning", code: "partial", message: "partial" });
    expect(line.error("disabled")).toEqual({ type: "error", code: "disabled", message: "disabled", retryable: false });
    expect(line.done()).toStrictEqual({ type: "done" });
    expect(line.done({ syncToken: "s" }, 500)).toStrictEqual({ type: "done", state: { syncToken: "s" }, retryAfterMs: 500 });
    expect(line.progress(3)).toStrictEqual({ type: "progress", done: 3 });
    expect(line.progress(3, 10)).toStrictEqual({ type: "progress", done: 3, total: 10 });
    expect(line.tokens("kobo", { accessToken: "a" })).toEqual({ type: "tokens", provider: "kobo", tokens: { accessToken: "a" } });
  });
  it("marks every fixture token string (except Amazon's locale code) as a fake secret", () => {
    const strings: string[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === "string") strings.push(v);
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (k !== "locale") walk(x);
    };
    walk(FAKE_TOKENS);
    expect(strings.length).toBeGreaterThan(0);
    for (const s of strings) expect(s).toContain("fake-secret");
    expect(new Set(FAKE_SECRETS)).toEqual(new Set([...strings, "fake-secret-password", FAKE_WRONG_PASSWORD]));
  });
});
