export interface OpfsWorkerReply {
  ok: boolean;
  vfs: string;
  counter: number;
  error?: string;
}

export interface OpfsResult extends OpfsWorkerReply {
  persisted: boolean | null;
}

const TIMEOUT_MS = 30_000;

function runWorker(): Promise<OpfsWorkerReply> {
  if (typeof Worker === "undefined") {
    return Promise.resolve({ ok: false, vfs: "opfs-sahpool", counter: 0, error: "Workers are not supported" });
  }
  const worker = new Worker(new URL("./opfsWorker.ts", import.meta.url), { type: "module" });
  return new Promise<OpfsWorkerReply>((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, vfs: "opfs-sahpool", counter: 0, error: "timed out" }), TIMEOUT_MS);
    worker.onmessage = (e: MessageEvent<OpfsWorkerReply>) => {
      clearTimeout(timer);
      resolve(e.data);
    };
    worker.onerror = (e) => {
      clearTimeout(timer);
      resolve({ ok: false, vfs: "opfs-sahpool", counter: 0, error: e.message || "worker failed to start" });
    };
    worker.postMessage("run");
  }).finally(() => worker.terminate());
}

/** Asks for persistent storage (Window-only API), then reports `persisted()`; null when unsupported. */
async function persistStorage(): Promise<boolean | null> {
  const storage = typeof navigator !== "undefined" ? navigator.storage : undefined;
  if (!storage?.persist || !storage.persisted) return null;
  try {
    await storage.persist();
    return await storage.persisted();
  } catch {
    return null;
  }
}

/** Runs the SQLite-on-OPFS probe in a module worker and reports whether storage is persisted. */
export async function opfsCheck(): Promise<OpfsResult> {
  const [reply, persisted] = await Promise.all([runWorker(), persistStorage()]);
  return { ...reply, persisted };
}
