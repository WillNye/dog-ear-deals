import { PROVIDER_RETAILERS, type ProviderCode } from "../../core";
import type { Database } from "../../db";
import type { ConnectionView } from "../api";
import type { ServiceEnv } from "../env";
import { PROVIDERS } from "../ops/catalog";

/** One provider's card. The pending sign-in exposes only what the UI shows: never the verifier, serial or poll URL. */
export async function connectionView(db: Database, p: ProviderCode, now: number): Promise<ConnectionView> {
  const c = db.connections.get(p);
  let pending: ConnectionView["pending"] = null;
  if (p === "amazon" || p === "kobo") {
    const stored = await db.connections.getPending(p, now);
    if (stored?.provider === "amazon") pending = { kind: "amazon", expiresAt: stored.expiresAt };
    else if (stored?.provider === "kobo") {
      pending = { kind: "kobo", code: stored.code, activationUrl: stored.activationUrl, expiresAt: stored.expiresAt };
    }
  }
  return {
    provider: p,
    retailers: [...PROVIDER_RETAILERS[p]],
    state: c?.state ?? "disconnected",
    label: c?.label ?? null,
    pending,
  };
}

/** Every provider, in PROVIDERS order. */
export async function listConnections(env: ServiceEnv): Promise<ConnectionView[]> {
  const db = env.db();
  const now = env.now();
  const views: ConnectionView[] = [];
  for (const p of PROVIDERS) views.push(await connectionView(db, p, now));
  return views;
}

/** Removes tokens, markers and any pending sign-in, locally only. */
export function removeConnection(env: ServiceEnv, p: ProviderCode): void {
  env.db().connections.remove(p);
  env.events.data("connections");
}
