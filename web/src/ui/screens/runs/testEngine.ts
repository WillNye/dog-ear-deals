import { vi } from "vitest";
import type { EngineApi, EngineEvent, EngineListener, JobSnapshot, RunGate } from "../../../engine/api";

/** A minimal fake engine for run tests: emit() pushes events to every subscriber. */
export function fakeRunEngine(over: Partial<EngineApi> = {}) {
  const listeners = new Map<number, EngineListener>();
  let n = 0;
  const gate: RunGate = { state: "ready", nextCheckAt: null, lastSucceededAt: null, retailers: [] };
  const engine = {
    init: vi.fn(async () => ({ ready: true, driver: "memory", schemaVersion: 1, proxyDisabled: false, job: null, error: null })),
    status: vi.fn(async () => ({ ready: true, driver: "memory", schemaVersion: 1, proxyDisabled: false, job: null as JobSnapshot | null, error: null })),
    getRunGate: vi.fn(async () => gate),
    subscribe: vi.fn(async (l: EngineListener) => {
      listeners.set(++n, l);
      return n;
    }),
    unsubscribe: vi.fn(async (id: number) => void listeners.delete(id)),
    setVisible: vi.fn(async () => {}),
    startCheck: vi.fn(async () => ({ ok: true as const, jobId: "j1" })),
    cancelJob: vi.fn(async () => {}),
    runs: vi.fn(async () => ({ items: [], total: 0, offset: 0 })),
    deals: vi.fn(async () => ({ items: [], total: 8, offset: 0, facets: { customDealTypes: [], retailers: [], formats: [] }, empty: null, latestRunId: null, ratesDate: null })),
    ...over,
  } as unknown as EngineApi;
  const emit = (e: EngineEvent) => listeners.forEach((l) => l(e));
  return { engine, emit, listeners };
}

export function snap(over: Partial<JobSnapshot> = {}): JobSnapshot {
  return {
    id: "j1",
    kind: "check",
    runId: 1,
    startedAt: Date.now() - 134_000,
    status: "running",
    retailers: [
      { retailer: "audible", phase: "done", done: 142, total: 142, deals: 2, note: null },
      { retailer: "kindle", phase: "prices", done: 84, total: 142, deals: 0, note: "Kindle is busy, so we're going slower to avoid errors." },
      { retailer: "kobo_ebook", phase: "library", done: 1240, total: null, deals: 0, note: null },
      { retailer: "kobo_audiobook", phase: "waiting", done: 0, total: null, deals: 0, note: null },
    ],
    warnings: [],
    dealsFound: 2,
    summary: null,
    ...over,
  };
}
