import { describe, expect, it, vi } from "vitest";
import type { OpCall, OpOutcome, RunOp } from "../ops/types";
import { throwIfFatal } from "../ops/types";
import { guardRelay } from "./relay";

const ok: OpOutcome = { ok: true, cursor: null, items: 0, warnings: [] };
const fail = (code: Extract<OpOutcome, { ok: false }>["code"], retryable = true): OpOutcome =>
  ({ ok: false, code, retryable, cursor: null, items: 0, warnings: [] });
const call = (op: OpCall["op"] = "chirp.search"): OpCall => ({ op, retailer: "chirp", args: {} });

/** A runOp whose calls each wait for `answer(i, outcome)`; an aborted call ends `aborted`, like production. */
function parked() {
  const pending: { call: OpCall; resolve(o: OpOutcome): void }[] = [];
  const run: RunOp = (c) => new Promise((resolve) => {
    pending.push({ call: c, resolve });
    c.signal?.addEventListener("abort", () => resolve(fail("aborted", false)), { once: true });
  });
  return { run, pending };
}

describe("guardRelay", () => {
  it("stops the job once the first op can't reach the relay and nothing has reached it yet", async () => {
    const p = parked();
    const guarded = guardRelay(p.run, { online: () => true });
    const first = guarded(call());
    const second = guarded(call());
    await Promise.resolve();
    p.pending[0].resolve(fail("unreachable"));
    expect(await first).toMatchObject({ ok: false, code: "relay_unreachable", retryable: false });
    // The op still in flight is aborted and ends the same way, and later ops never run.
    expect(p.pending[1].call.signal?.aborted).toBe(true);
    expect(await second).toMatchObject({ ok: false, code: "relay_unreachable" });
    expect(await guarded(call())).toMatchObject({ ok: false, code: "relay_unreachable" });
    expect(p.pending).toHaveLength(2);
    expect(() => throwIfFatal(fail("relay_unreachable", false))).toThrow(/^relay_unreachable$/);
  });

  it("says offline when the browser reports no network", async () => {
    const guarded = guardRelay(async () => fail("unreachable"), { online: () => false });
    const out = await guarded(call());
    expect(out).toMatchObject({ ok: false, code: "offline", retryable: false });
    expect(() => throwIfFatal(out)).toThrow(/^offline$/);
  });

  it("after any op reached the relay, an unreachable op is an ordinary failure of that op", async () => {
    for (const first of [ok, fail("auth_expired", false), fail("upstream_error")]) {
      const answers = [first, fail("unreachable"), ok];
      let i = 0;
      const guarded = guardRelay(async () => answers[i++], { online: () => true });
      await guarded(call());
      const out = await guarded(call());
      expect(out).toMatchObject({ ok: false, code: "unreachable", retryable: true });
      expect(() => throwIfFatal(out)).not.toThrow();
      expect(await guarded(call())).toEqual(ok);
    }
  });

  it("an aborted or not-connected op says nothing about the relay", async () => {
    const answers = [fail("aborted", false), fail("not_connected", false), fail("unreachable")];
    let i = 0;
    const guarded = guardRelay(async () => answers[i++], { online: () => true });
    await guarded(call());
    await guarded(call());
    expect(await guarded(call())).toMatchObject({ code: "relay_unreachable" });
  });

  it("passes the caller's own abort through and keeps its outcome", async () => {
    const p = parked();
    const guarded = guardRelay(p.run, { online: () => true });
    const ac = new AbortController();
    const out = guarded({ ...call(), signal: ac.signal });
    await Promise.resolve();
    ac.abort();
    expect(await out).toMatchObject({ ok: false, code: "aborted" });
    expect(p.pending[0].call.signal?.aborted).toBe(true);
  });

  it("a first Turnstile failure fails its op; a second one in the job stops it with verification_failed", async () => {
    let n = 0;
    const answers = [fail("challenge_failed", false), fail("challenge_failed", false)];
    const guarded = guardRelay(async () => answers[n++] ?? ok, { online: () => true });
    expect(await guarded(call())).toMatchObject({ ok: false, code: "challenge_failed" });
    const second = await guarded(call());
    expect(second).toMatchObject({ ok: false, code: "verification_failed", retryable: false });
    expect(() => throwIfFatal(second)).toThrow(/^verification_failed$/);
    expect(await guarded(call())).toMatchObject({ code: "verification_failed" });
    expect(n).toBe(2); // nothing asks again
  });

  it("Turnstile failures count even after the relay was reached (a later renewal needs a token too)", async () => {
    let n = 0;
    const answers = [ok, fail("challenge_failed", false), fail("challenge_failed", false)];
    const guarded = guardRelay(async () => answers[n++], { online: () => true });
    await guarded(call());
    await guarded(call());
    expect(await guarded(call())).toMatchObject({ code: "verification_failed" });
  });

  describe("telling a refusal from a network failure (the relay probe)", () => {
    const probing = (answer: (signal: AbortSignal) => Promise<boolean>) => {
      const probe = vi.fn(answer);
      return { probe, o: { online: () => true, probe, probeTimeoutMs: 50 } };
    };

    it("a probe the relay answers means it turned us away: relay_refused, which stops the job", async () => {
      const t = probing(async () => true);
      const guarded = guardRelay(async () => fail("unreachable"), t.o);
      const out = await guarded(call());
      expect(out).toMatchObject({ ok: false, code: "relay_refused", retryable: false });
      expect(() => throwIfFatal(out)).toThrow(/^relay_refused$/);
      expect(await guarded(call())).toMatchObject({ code: "relay_refused" });
    });

    it("a probe that fails means the relay can't be reached", async () => {
      const t = probing(async () => false);
      expect(await guardRelay(async () => fail("unreachable"), t.o)(call())).toMatchObject({ code: "relay_unreachable" });
      const rejects = probing(async () => { throw new TypeError("Failed to fetch"); });
      expect(await guardRelay(async () => fail("unreachable"), rejects.o)(call())).toMatchObject({ code: "relay_unreachable" });
    });

    it("offline is offline, without probing", async () => {
      const t = probing(async () => true);
      const out = await guardRelay(async () => fail("unreachable"), { ...t.o, online: () => false })(call());
      expect(out).toMatchObject({ code: "offline" });
      expect(t.probe).not.toHaveBeenCalled();
    });

    it("a probe that never answers times out as unreachable", async () => {
      const t = probing(() => new Promise<boolean>(() => {}));
      const out = await guardRelay(async () => fail("unreachable"), t.o)(call());
      expect(out).toMatchObject({ code: "relay_unreachable" });
    });

    it("a caller's abort during the probe is respected: the op keeps its outcome and the job isn't stopped", async () => {
      let probeSignal: AbortSignal | undefined;
      const t = probing((signal) => new Promise<boolean>(() => { probeSignal = signal; }));
      const ac = new AbortController();
      let n = 0;
      const answers = [fail("unreachable"), ok];
      const guarded = guardRelay(async () => answers[n++], t.o);
      const out = guarded({ ...call(), signal: ac.signal });
      await new Promise((r) => setTimeout(r, 5));
      ac.abort();
      expect(await out).toMatchObject({ ok: false, code: "unreachable" });
      expect(probeSignal?.aborted).toBe(true);
      expect(await guarded(call())).toEqual(ok);
    });

    it("probes once for ops failing together, not once per op", async () => {
      const t = probing(async () => true);
      const p = parked();
      const guarded = guardRelay(p.run, t.o);
      const a = guarded(call());
      const b = guarded(call());
      await Promise.resolve();
      p.pending[0].resolve(fail("unreachable"));
      p.pending[1].resolve(fail("unreachable"));
      expect(await a).toMatchObject({ code: "relay_refused" });
      expect(await b).toMatchObject({ code: "relay_refused" });
      expect(t.probe).toHaveBeenCalledTimes(1);
    });

    it("once an op reached the relay nothing is probed and the failure stays ordinary", async () => {
      const t = probing(async () => true);
      const answers = [ok, fail("unreachable")];
      let i = 0;
      const guarded = guardRelay(async () => answers[i++], t.o);
      await guarded(call());
      expect(await guarded(call())).toMatchObject({ code: "unreachable", retryable: true });
      expect(t.probe).not.toHaveBeenCalled();
    });
  });
});
