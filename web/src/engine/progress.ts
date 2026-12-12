import type {
  DataTopic, DealCard, EngineEvent, EngineListener, JobSnapshot, RetailerCode, RetailerProgress, RunSummary, RunWarning,
} from "./api";
import type { EventSink } from "./env";
import type { ProgressSink } from "./pipeline/context";

export const JOB_EVENT_MIN_MS = 250;

export interface EventBus extends EventSink {
  subscribe(l: EngineListener): number;
  unsubscribe(id: number): void;
  /**
   * Job snapshots go through here, one pending slot per job (`key`, the job id). `immediate` emits now and cancels
   * that job's pending one; otherwise at most one snapshot per job goes out per `minJobMs` (trailing: the latest
   * snapshot at fire time wins).
   */
  job(snapshot: () => JobSnapshot, immediate?: boolean, key?: string): void;
}

type Schedule = (fn: () => void, ms: number) => () => void;

const defaultSchedule: Schedule = (fn, ms) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

/**
 * `minJobMs` 0 is still not synchronous: a snapshot then goes out on the next macrotask (setTimeout 0), still
 * coalesced, so a burst of updates sends one event. Tests wait for job events (vi.waitFor), not a microtask flush.
 */
export function createEventBus(o: { minJobMs?: number; schedule?: Schedule } = {}): EventBus {
  const minJobMs = o.minJobMs ?? JOB_EVENT_MIN_MS;
  const schedule = o.schedule ?? defaultSchedule;
  const listeners = new Map<number, EngineListener>();
  let nextId = 1;
  const pending = new Map<string, { cancel(): void; snapshot: () => JobSnapshot }>();

  const emit = (e: EngineEvent): void => {
    for (const l of [...listeners.values()]) {
      void Promise.resolve().then(() => l(e)).catch(() => {});
    }
  };

  return {
    emit,
    data(...topics: DataTopic[]) {
      emit({ type: "data", topics: [...new Set(topics)] });
    },
    subscribe(l) {
      const id = nextId++;
      listeners.set(id, l);
      return id;
    },
    unsubscribe(id) {
      listeners.delete(id);
    },
    job(snapshot, immediate = false, key = "") {
      const current = pending.get(key);
      if (immediate) {
        current?.cancel();
        pending.delete(key);
        emit({ type: "job", job: snapshot() });
        return;
      }
      if (current) {
        current.snapshot = snapshot;
        return;
      }
      const p = { cancel: () => {}, snapshot };
      pending.set(key, p);
      p.cancel = schedule(() => {
        if (pending.get(key) !== p) return;
        pending.delete(key);
        emit({ type: "job", job: p.snapshot() });
      }, minJobMs);
    },
  };
}

/** One card per book and format, as the UI keys them. */
const cardKey = (c: DealCard): string => JSON.stringify([c.title, c.authors, c.format]);
/** What a reader sees of a card's offers: a card whose signature is unchanged isn't sent again. */
const cardSignature = (c: DealCard): string => JSON.stringify([c.best, ...c.others].map(({ observation: o }) =>
  [o.retailer, o.currency, o.currentPrice, o.listPrice, o.customDeal?.type ?? null]));

export class JobTracker implements ProgressSink {
  private readonly job: JobSnapshot;
  /** The deals of this job by cardKey: a card sent again replaces the earlier one, so it is counted once. */
  private deals = new Map<string, DealCard>();

  constructor(
    private readonly bus: EventBus,
    init: {
      id: string; kind: "check" | "sync"; runId: number | null; startedAt: number;
      retailers: readonly RetailerCode[]; status?: "running" | "resuming";
    },
  ) {
    this.job = {
      id: init.id, kind: init.kind, runId: init.runId, startedAt: init.startedAt,
      status: init.status ?? "running",
      retailers: init.retailers.map((retailer): RetailerProgress => (
        { retailer, phase: "waiting", done: 0, total: null, deals: 0, note: null }
      )),
      warnings: [], dealsFound: 0, summary: null,
    };
  }

  retailer(r: RetailerCode, patch: Partial<Omit<RetailerProgress, "retailer">>): void {
    const p = this.job.retailers.find((x) => x.retailer === r);
    if (!p) return;
    Object.assign(p, patch);
    this.schedule();
  }

  warn(w: RunWarning): void {
    this.job.warnings.push(w);
    this.schedule();
  }

  /** Sends a deal at once. A card for a book and format already sent replaces it (counted once). */
  deal(card: DealCard): void {
    this.deals.set(cardKey(card), card);
    this.recount();
    this.bus.emit({ type: "deal", jobId: this.job.id, deal: card });
    this.schedule();
  }

  /**
   * Replaces the job's deals with the final, written set: sends each card that is new or whose offers changed, and
   * drops the provisional ones post-processing removed (they are no longer counted).
   */
  settleDeals(cards: readonly DealCard[]): void {
    const next = new Map<string, DealCard>();
    for (const card of cards) {
      const key = cardKey(card);
      const before = this.deals.get(key);
      next.set(key, card);
      if (!before || cardSignature(before) !== cardSignature(card)) this.bus.emit({ type: "deal", jobId: this.job.id, deal: card });
    }
    this.deals = next;
    this.recount();
    this.schedule();
  }

  setStatus(s: JobSnapshot["status"]): void {
    this.job.status = s;
    this.bus.job(() => this.snapshot(), true, this.job.id);
  }

  finish(status: "succeeded" | "failed" | "cancelled", summary: RunSummary | null): void {
    this.job.status = status;
    this.job.summary = summary;
    this.bus.job(() => this.snapshot(), true, this.job.id);
  }

  snapshot(): JobSnapshot {
    return structuredClone(this.job);
  }

  /** dealsFound and each retailer's `deals` (cards whose best offer is there), from the current cards. */
  private recount(): void {
    this.job.dealsFound = this.deals.size;
    for (const p of this.job.retailers) p.deals = 0;
    for (const card of this.deals.values()) {
      const p = this.job.retailers.find((x) => x.retailer === card.best.observation.retailer);
      if (p) p.deals += 1;
    }
  }

  private schedule(): void {
    this.bus.job(() => this.snapshot(), false, this.job.id);
  }
}
