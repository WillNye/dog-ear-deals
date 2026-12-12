import type { Database } from "../../db";
import { openTestDatabase, T0 as DB_T0 } from "../../db/testing/testDb";
import { E2E_FX, scenarios } from "../../transport/fakeScenarios";
import { FakeTransport, type FakeRoute } from "../../transport/fakeTransport";
import type { EngineApi, EngineEvent } from "../api";
import { createEngine, type EngineTuning } from "../engine";

/**
 * A real engine over FakeTransport and an in-memory database, already initialised. `events` records every event from
 * before `init`, in order. Defaults: `openTestDatabase({ now })`, `scenarios.happy`, `E2E_FX` rates, a `sleep` that
 * resolves at once, and synchronous resume saves and job events (`{ resumeSaveMs: 0, jobEventMinMs: 0 }`).
 * Without `now`, the clock is the database's: Plan 4's test T0, never moving.
 */
export async function createTestEngine(o: {
  routes?: Record<string, FakeRoute>; now?: () => number; db?: Database; tuning?: EngineTuning;
}): Promise<{ api: EngineApi; db: Database; transport: FakeTransport; events: EngineEvent[] }> {
  const db = o.db ?? await openTestDatabase(o.now ? { now: o.now } : {});
  const transport = new FakeTransport(o.routes ?? scenarios.happy);
  const events: EngineEvent[] = [];
  const api = createEngine({
    openDb: async () => db,
    transport: () => transport,
    fetchFx: async () => E2E_FX,
    now: o.now ?? (() => DB_T0),
    sleep: () => Promise.resolve(),
    siteVersion: "test",
    tuning: { resumeSaveMs: 0, jobEventMinMs: 0, ...o.tuning },
  });
  await api.subscribe((e) => {
    events.push(e);
  });
  await api.init({ getTurnstileToken: async () => "test" });
  return { api, db, transport, events };
}
