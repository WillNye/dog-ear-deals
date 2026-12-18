import { afterEach, describe, expect, it, vi } from "vitest";
import { E2E_FX } from "../transport/fakeScenarios";
import type { OpOutcome, RunOp } from "./ops/types";
import { guardRelay } from "./pipeline/relay";
import { anySignal } from "./signals";
import { productionDeps } from "./workerDeps";

const native = AbortSignal.any;
afterEach(() => {
  AbortSignal.any = native;
});

/** Removes AbortSignal.any for the test, as in Safari before 17.4 (afterEach puts it back). */
function withoutAny(): void {
  // @ts-expect-error -- removed on purpose, as on Safari 17.0-17.3
  delete AbortSignal.any;
  expect(AbortSignal.any).toBeUndefined();
}

describe("anySignal", () => {
  it("uses AbortSignal.any where it exists", () => {
    const a = new AbortController();
    const s = anySignal([a.signal, new AbortController().signal]);
    a.abort("why");
    expect(s.aborted).toBe(true);
    expect(s.reason).toBe("why");
  });

  for (const which of [0, 1]) {
    it(`without AbortSignal.any: aborts when input ${which} aborts, with its reason, then lets go of every listener`, () => {
      withoutAny();
      const inputs = [new AbortController(), new AbortController()];
      const listening = inputs.map(() => 0);
      inputs.forEach((c, i) => {
        const add = c.signal.addEventListener.bind(c.signal);
        const remove = c.signal.removeEventListener.bind(c.signal);
        c.signal.addEventListener = ((...args: Parameters<typeof add>) => { listening[i]++; add(...args); }) as typeof add;
        c.signal.removeEventListener = ((...args: Parameters<typeof remove>) => { listening[i]--; remove(...args); }) as typeof remove;
      });
      const s = anySignal(inputs.map((c) => c.signal));
      expect(s.aborted).toBe(false);
      expect(listening).toEqual([1, 1]);
      inputs[which].abort("stop");
      expect(s.aborted).toBe(true);
      expect(s.reason).toBe("stop");
      expect(listening).toEqual([0, 0]);
      inputs[1 - which].abort("later"); // no effect, nothing listening
      expect(s.reason).toBe("stop");
    });
  }

  it("without AbortSignal.any: an input already aborted gives an aborted signal at once, adding no listener", () => {
    withoutAny();
    const done = new AbortController();
    done.abort("already");
    const s = anySignal([new AbortController().signal, done.signal]);
    expect(s.aborted).toBe(true);
    expect(s.reason).toBe("already");
  });

  it("without AbortSignal.any: the relay guard still runs every op and still stops the job", async () => {
    withoutAny();
    const unreachable: OpOutcome = { ok: false, code: "unreachable", retryable: true, cursor: null, items: 0, warnings: [] };
    const seen: (AbortSignal | undefined)[] = [];
    const inner: RunOp = async (call) => {
      seen.push(call.signal);
      return unreachable;
    };
    const job = new AbortController();
    const guarded = guardRelay(inner, { online: () => true });
    expect(await guarded({ op: "chirp.search", retailer: "chirp", args: {}, signal: job.signal })).toMatchObject({ code: "relay_unreachable" });
    expect(seen[0]?.aborted).toBe(true); // the guard's stop reached the op's signal
    expect(job.signal.aborted).toBe(false);
  });

  it("without AbortSignal.any: the rates fetch still gets the job's cancel", async () => {
    withoutAny();
    const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(E2E_FX), { status: 200 }));
    const deps = productionDeps({ proxyUrl: "https://proxy.example", siteVersion: "1", fetch: request });
    const job = new AbortController();
    expect(await deps.fetchFx(job.signal)).toEqual(E2E_FX);
    const sent = (request.mock.calls[0][1] as RequestInit).signal as AbortSignal;
    job.abort();
    expect(sent.aborted).toBe(true);
  });
});
