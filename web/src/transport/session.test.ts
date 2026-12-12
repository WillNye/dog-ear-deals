import { describe, expect, it, vi } from "vitest";
import { sha256Hex } from "./contentHash";
import { SessionError, SessionManager, TURNSTILE_REUSE_MS } from "./session";

function sessionFetch(ttlMs = 3_600_000, now = () => 0) {
  let n = 0;
  return vi.fn(async (...args: [unknown, RequestInit?]) => {
    void args;
    n += 1;
    return new Response(JSON.stringify({ session: `s${n}`, expiresAt: now() + ttlMs }), { status: 200 });
  });
}

describe("SessionManager", () => {
  it("renews session before expiry and uses a fresh turnstile token each time", async () => {
    let t = 0;
    const f = sessionFetch(3_600_000, () => t);
    let k = 0;
    const getTurnstileToken = vi.fn(async () => `ts${++k}`);
    const m = new SessionManager({ proxyUrl: "https://p", getTurnstileToken, fetch: f as typeof fetch, now: () => t });
    expect(await m.getSession()).toBe("s1");
    t = 3_000_000; // 600s left: still valid
    expect(await m.getSession()).toBe("s1");
    t = 3_400_000; // 200s left: renew
    expect(await m.getSession()).toBe("s2");
    expect(getTurnstileToken).toHaveBeenCalledTimes(2);
    const bodies = f.mock.calls.map((c) => JSON.parse(c[1]!.body as string));
    expect(bodies).toEqual([{ turnstileToken: "ts1" }, { turnstileToken: "ts2" }]);
    const h = f.mock.calls[0][1]!.headers as Record<string, string>;
    expect(h["x-amz-content-sha256"]).toBe(await sha256Hex(f.mock.calls[0][1]!.body as string));
    expect(h["content-type"]).toBe("application/json");
  });

  it("concurrent getSession calls share one renewal", async () => {
    const f = sessionFetch();
    const m = new SessionManager({ proxyUrl: "https://p", getTurnstileToken: async () => "t", fetch: f as typeof fetch, now: () => 0 });
    const [a, b] = await Promise.all([m.getSession(), m.getSession()]);
    expect(a).toBe(b);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("treats network errors, 429 and 5xx (not 503) as unavailable", async () => {
    const cases: Array<() => Promise<Response>> = [
      async () => { throw new TypeError("net"); },
      async () => new Response("{}", { status: 502 }),
      async () => new Response("{}", { status: 429 }),
      async () => new Response("{}", { status: 500 }),
    ];
    for (const c of cases) {
      const m = new SessionManager({ proxyUrl: "https://p", getTurnstileToken: async () => "t", fetch: vi.fn(c) as unknown as typeof fetch });
      await expect(m.getSession()).rejects.toMatchObject({ name: "SessionError", code: "unavailable" });
    }
  });

  it("keeps a still-valid session when a renewal fails", async () => {
    let t = 0;
    let fail = false;
    const f = vi.fn(async () => {
      if (fail) return new Response("{}", { status: 502 });
      return new Response(JSON.stringify({ session: "s1", expiresAt: 3_600_000 }), { status: 200 });
    });
    const m = new SessionManager({ proxyUrl: "https://p", getTurnstileToken: async () => "t", fetch: f as unknown as typeof fetch, now: () => t });
    expect(await m.getSession()).toBe("s1");
    t = 3_400_000; // renewal due, 200s left
    fail = true;
    expect(await m.getSession()).toBe("s1"); // old session still usable
    // forced renewal (session rejected) must not return the rejected session
    await expect(m.getSession({ forceRenew: true })).rejects.toMatchObject({ code: "unavailable" });
  });

  it("keeps an unspent Turnstile token while the session endpoint can't be reached, and reuses it", async () => {
    let n = 0;
    const f = vi.fn(async () => {
      if (++n <= 2) throw new TypeError("net");
      return new Response(JSON.stringify({ session: "s1", expiresAt: 3_600_000 }), { status: 200 });
    });
    let k = 0;
    const getTurnstileToken = vi.fn(async () => `ts${++k}`);
    const m = new SessionManager({ proxyUrl: "https://p", getTurnstileToken, fetch: f as unknown as typeof fetch, now: () => 0 });
    await expect(m.getSession()).rejects.toMatchObject({ code: "unavailable" });
    await expect(m.getSession()).rejects.toMatchObject({ code: "unavailable" });
    expect(await m.getSession()).toBe("s1");
    expect(getTurnstileToken).toHaveBeenCalledTimes(1);
    expect(f.mock.calls.map((c) => JSON.parse((c as unknown as [string, RequestInit])[1].body as string))).toEqual(
      [{ turnstileToken: "ts1" }, { turnstileToken: "ts1" }, { turnstileToken: "ts1" }]);
  });

  it("asks for a fresh token once the kept one is too old, or after a response that may have spent it", async () => {
    let t = 0;
    const responses: Array<() => Response> = [
      () => { throw new TypeError("net"); },
      () => new Response("{}", { status: 502 }), // answered: the token may have been verified
      () => { throw new TypeError("net"); },
      () => { throw new TypeError("net"); },
    ];
    let n = 0;
    const f = vi.fn(async () => responses[n++]());
    let k = 0;
    const getTurnstileToken = vi.fn(async () => `ts${++k}`);
    const m = new SessionManager({ proxyUrl: "https://p", getTurnstileToken, fetch: f as unknown as typeof fetch, now: () => t });
    for (let i = 0; i < 3; i++) await expect(m.getSession()).rejects.toMatchObject({ code: "unavailable" });
    expect(getTurnstileToken).toHaveBeenCalledTimes(2); // ts1, ts1 (502), then ts2
    t += TURNSTILE_REUSE_MS;
    await expect(m.getSession()).rejects.toMatchObject({ code: "unavailable" });
    expect(getTurnstileToken).toHaveBeenCalledTimes(3);
  });

  it("a kept token the proxy refuses is replaced by a fresh one once; a fresh one refused is session_invalid", async () => {
    const statuses: Array<number | "net"> = ["net", 403, 200];
    let n = 0;
    const f = vi.fn(async () => {
      const s = statuses[n++];
      if (s === "net") throw new TypeError("net");
      return new Response(JSON.stringify(s === 200 ? { session: "s1", expiresAt: 3_600_000 } : { code: "session_invalid" }), { status: s });
    });
    let k = 0;
    const getTurnstileToken = vi.fn(async () => `ts${++k}`);
    const m = new SessionManager({ proxyUrl: "https://p", getTurnstileToken, fetch: f as unknown as typeof fetch, now: () => 0 });
    await expect(m.getSession()).rejects.toMatchObject({ code: "unavailable" });
    expect(await m.getSession()).toBe("s1");
    expect(f.mock.calls.map((c) => JSON.parse((c as unknown as [string, RequestInit])[1].body as string).turnstileToken))
      .toEqual(["ts1", "ts1", "ts2"]);
    const refused = vi.fn(async () => new Response("{}", { status: 403 }));
    const fresh = new SessionManager({ proxyUrl: "https://p", getTurnstileToken, fetch: refused as unknown as typeof fetch, now: () => 0 });
    await expect(fresh.getSession()).rejects.toMatchObject({ code: "session_invalid" });
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it("a Turnstile token that can't be had (blocked, dismissed) is challenge_failed; a still-valid session is kept", async () => {
    let t = 0;
    let block = false;
    const getTurnstileToken = vi.fn(async () => {
      if (block) throw new Error("turnstile_cancelled");
      return "ts";
    });
    const f = sessionFetch(3_600_000, () => t);
    const m = new SessionManager({ proxyUrl: "https://p", getTurnstileToken, fetch: f as unknown as typeof fetch, now: () => t });
    block = true;
    await expect(m.getSession()).rejects.toMatchObject({ name: "SessionError", code: "challenge_failed" });
    expect(f).not.toHaveBeenCalled();
    block = false;
    expect(await m.getSession()).toBe("s1");
    t = 3_400_000; // renewal due, 200 s left
    block = true;
    expect(await m.getSession()).toBe("s1");
  });

  it("maps 403 and 503 to typed errors", async () => {
    for (const [status, code] of [[403, "session_invalid"], [503, "disabled"]] as const) {
      const f = vi.fn(async () => new Response(JSON.stringify({ code }), { status }));
      const m = new SessionManager({ proxyUrl: "https://p", getTurnstileToken: async () => "t", fetch: f as typeof fetch });
      await expect(m.getSession()).rejects.toMatchObject({ name: "SessionError", code });
      expect(await m.getSession().catch((e) => e)).toBeInstanceOf(SessionError);
      expect(f).toHaveBeenCalledTimes(2); // in-flight promise was cleared after the failure
    }
  });
});
