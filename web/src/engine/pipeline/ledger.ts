import type { RetailerCode, RetailerRunSummary, RunSummary, RunWarning, SkipReason } from "../../core";
import type { RunOp } from "../ops/types";

export function emptyRetailerSummary(): RetailerRunSummary {
  return {
    status: "ok", skipReason: null, library: null, wishlist: null, priced: 0, unknown: 0, skipped: 0, deals: 0,
    proxyCalls: 0, error: null,
  };
}

export function emptySummary(): RunSummary {
  return { retailers: {}, warnings: [], durationMs: 0, proxyCalls: 0, dealsFound: 0, tbrCount: 0 };
}

const warningKey = (code: string, retailer: RetailerCode | null) => JSON.stringify([code, retailer]);

/** Builds a RunSummary while a check or sync runs: per-retailer outcomes, deduped warnings and proxy call counts. */
export class RunLedger {
  private readonly now: () => number;
  private readonly onWarn: ((w: RunWarning) => void) | undefined;
  private readonly retailers = new Map<RetailerCode, RetailerRunSummary>();
  private readonly warnings: RunWarning[] = [];
  private readonly warned = new Set<string>();
  /** Calls made with `retailer: null` (sign-ins, ping): counted in the total only. */
  private runLevelCalls = 0;

  constructor(o: { now(): number; onWarn?(w: RunWarning): void; initial?: RunSummary | null }) {
    this.now = o.now;
    this.onWarn = o.onWarn;
    const initial = o.initial ? structuredClone(o.initial) : null;
    if (!initial) return;
    let retailerCalls = 0;
    for (const [r, s] of Object.entries(initial.retailers) as [RetailerCode, RetailerRunSummary | undefined][]) {
      if (!s) continue;
      this.retailers.set(r, s);
      retailerCalls += s.proxyCalls;
    }
    for (const w of initial.warnings) {
      this.warnings.push(w);
      this.warned.add(warningKey(w.code, w.retailer));
    }
    this.runLevelCalls = Math.max(0, initial.proxyCalls - retailerCalls);
  }

  /** The retailer's summary, created on first access. Mutable: steps update counts on it directly. */
  retailer(r: RetailerCode): RetailerRunSummary {
    let s = this.retailers.get(r);
    if (!s) {
      s = emptyRetailerSummary();
      this.retailers.set(r, s);
    }
    return s;
  }

  /** Records a warning once per (code, retailer); later ones with the same key are dropped. */
  warn(code: string, message: string, retailer: RetailerCode | null): void {
    const key = warningKey(code, retailer);
    if (this.warned.has(key)) return;
    this.warned.add(key);
    const w: RunWarning = { code, message, retailer, at: this.now() };
    this.warnings.push(w);
    this.onWarn?.(w);
  }

  skip(r: RetailerCode, reason: SkipReason): void {
    const s = this.retailer(r);
    s.status = "skipped";
    s.skipReason = reason;
  }

  /** Overrides any status, and clears `skipReason`. */
  fail(r: RetailerCode, error: { code: string; message: string }): void {
    const s = this.retailer(r);
    s.status = "failed";
    s.skipReason = null;
    s.error = { code: error.code, message: error.message };
  }

  /** Only "ok" becomes "partial"; "failed" and "skipped" stay. */
  partial(r: RetailerCode): void {
    const s = this.retailer(r);
    if (s.status === "ok") s.status = "partial";
  }

  /** Wraps a RunOp so each call adds one proxy call to `call.retailer`, or to the run total only when null. */
  counting(runOp: RunOp): RunOp {
    return (call, h) => {
      if (call.retailer) this.retailer(call.retailer).proxyCalls += 1;
      else this.runLevelCalls += 1;
      return runOp(call, h);
    };
  }

  /** A snapshot; later changes to the ledger don't touch it. `proxyCalls` is the sum over retailers and run level. */
  summary(o: { durationMs: number; tbrCount: number; dealsFound: number }): RunSummary {
    const retailers: RunSummary["retailers"] = {};
    let proxyCalls = this.runLevelCalls;
    for (const [r, s] of this.retailers) {
      retailers[r] = structuredClone(s);
      proxyCalls += s.proxyCalls;
    }
    return {
      retailers, warnings: this.warnings.map((w) => ({ ...w })), durationMs: o.durationMs, proxyCalls,
      dealsFound: o.dealsFound, tbrCount: o.tbrCount,
    };
  }
}
