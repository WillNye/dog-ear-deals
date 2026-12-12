import type { ProviderCode } from "../../core";
import type { Database } from "../../db";

/**
 * Counts sign-ins per provider, for this page's engine: a sign-in (`saveTokens`) bumps it, a token refresh
 * (`mergeTokens`) doesn't. The op runner reads it when it sends the stored sign-in and again on `auth_expired`, so a late
 * refusal of an older sign-in never expires one the user made while the request was out, and a sibling op's refresh
 * never hides a real expiry. One tab holds the database (the OPFS lock), so an in-memory count sees every sign-in.
 */
export interface SignInGenerations {
  /** The provider's sign-in count so far. */
  of(p: ProviderCode): number;
  /** `db`, with `connections.saveTokens` counted. Give it to everything that signs in. */
  track(db: Database): Database;
}

export function createSignInGenerations(): SignInGenerations {
  const counts = new Map<ProviderCode, number>();
  return {
    of: (p) => counts.get(p) ?? 0,
    track(db) {
      const inner = db.connections;
      const saveTokens: Database["connections"]["saveTokens"] = (p, tokens, meta) => {
        // Counted when the save starts: a refusal that lands while it is being written is already out of date.
        counts.set(p, (counts.get(p) ?? 0) + 1);
        return inner.saveTokens(p, tokens, meta);
      };
      const connections = Object.assign(Object.create(inner) as Database["connections"], { saveTokens });
      return Object.assign(Object.create(db) as Database, { connections });
    },
  };
}
