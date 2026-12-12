import { describe, expect, it } from "vitest";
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
});
