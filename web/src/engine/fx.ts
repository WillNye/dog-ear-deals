import { FX_REFRESH_MS, fxFromResponse } from "../core";
import type { Database } from "../db";
import type { FxResponse } from "../schema/generated";

/** `p`, unless `signal` aborts first: then it rejects at once (a fetch that ignores its signal is never waited on). */
function untilAborted<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p;
  p.catch(() => undefined);
  if (signal.aborted) return Promise.reject(new Error("aborted"));
  return Promise.race([
    p,
    new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })),
  ]);
}

/**
 * Fetches the day's rates when the stored ones are stale (or `force`). `signal` (the job's) is handed to the fetch,
 * and its abort ends the wait at once, so cancelling a check or Delete all never waits on the rates. Any failure keeps
 * the stored rates and reports `fx_unavailable`.
 */
export async function refreshFx(o: {
  db: Database; fetchFx(signal?: AbortSignal): Promise<FxResponse>; now: number; force?: boolean; signal?: AbortSignal;
}): Promise<{ refreshed: boolean; ratesDate: string | null; error: string | null }> {
  const last = o.db.fx.lastFetchedAt();
  const stale = o.force === true || last === null || o.now - last >= FX_REFRESH_MS;
  if (!stale) return { refreshed: false, ratesDate: o.db.fx.latest()?.date ?? null, error: null };
  try {
    const set = fxFromResponse(await untilAborted(o.fetchFx(o.signal), o.signal));
    o.db.fx.upsert(set, o.now);
    return { refreshed: true, ratesDate: set.date, error: null };
  } catch {
    return { refreshed: false, ratesDate: o.db.fx.latest()?.date ?? null, error: "fx_unavailable" };
  }
}
