import type { JobControl } from "./env";
import { JobTracker } from "./progress";
import type { EventBus } from "./progress";

export interface JobHandle {
  id: string; kind: "check" | "sync"; tracker: JobTracker; signal: AbortSignal; done: Promise<void>;
}

const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);

export class JobRunner implements JobControl {
  private cur: JobHandle | null = null;
  /** The running job's abort controller (one job at a time). */
  private ac: AbortController | null = null;
  private readonly bus: EventBus;
  private readonly newId: () => string;

  constructor(o: { bus: EventBus; newId?(): string }) {
    this.bus = o.bus;
    this.newId = o.newId ?? (() => crypto.randomUUID());
  }

  current(): JobHandle | null { return this.cur; }
  busy(): boolean { return this.cur !== null; }

  /**
   * null when busy. The job always ends finished: a body that rejects, or returns without finishing it, ends it
   * `cancelled` when it was aborted, else `failed`. The rejection never escapes. `done` is set before the body runs, so
   * even a body that cancels or awaits its own job before its first await sees the real one.
   */
  start(
    init: Omit<ConstructorParameters<typeof JobTracker>[1], "id">,
    body: (h: JobHandle) => Promise<void>,
  ): JobHandle | null {
    if (this.cur) return null;
    const id = this.newId();
    const tracker = new JobTracker(this.bus, { ...init, id });
    const ac = new AbortController();
    let settle!: () => void;
    const h: JobHandle = { id, kind: init.kind, tracker, signal: ac.signal, done: new Promise<void>((r) => { settle = r; }) };
    this.cur = h;
    this.ac = ac;
    const endUnfinished = () => {
      if (!TERMINAL.has(tracker.snapshot().status)) tracker.finish(ac.signal.aborted ? "cancelled" : "failed", null);
    };
    void (async () => {
      try {
        await body(h);
      } catch {
        // ended below
      } finally {
        endUnfinished();
        if (this.cur === h) {
          this.cur = null;
          this.ac = null;
        }
        settle();
      }
    })();
    return h;
  }

  async cancel(reason?: string): Promise<void> {
    const h = this.cur;
    if (!h) return;
    if (!TERMINAL.has(h.tracker.snapshot().status)) h.tracker.setStatus("cancelling");
    this.ac?.abort(reason ?? "cancelled");
    await h.done;
  }
}
