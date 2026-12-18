import { PROVIDER_RETAILERS } from "../../core";
import type * as C from "../../core";
import type { Connection, ConnectionRepo, ConnectionState, PendingSignIn, ProviderTokens, SyncMarkers } from "../api";
import type { DbContext } from "../context";
import type { Row } from "../driver";
import { VaultError, type EncryptedBlob } from "../vault";

/** Display order: amazon, chirp, librofm, kobo. */
const PROVIDER_ORDER = Object.keys(PROVIDER_RETAILERS) as C.ProviderCode[];

/** The columns a Connection is built from. `tokens` and `pending` are never selected for it. */
const PUBLIC_COLUMNS = "provider, state, label, locale, updated_at, markers";

function toConnection(r: Row): Connection {
  return {
    provider: r.provider as C.ProviderCode,
    state: r.state as ConnectionState,
    label: r.label as string | null,
    locale: r.locale as C.RegionCode | null,
    updatedAt: r.updated_at as number,
    markers: parseMarkers(r.markers),
  };
}

/** A markers cell that is not a JSON object reads as no markers, never an error. */
function parseMarkers(text: unknown): SyncMarkers {
  if (typeof text !== "string") return {};
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as SyncMarkers) : {};
  } catch {
    return {};
  }
}

/** The vault context each blob is bound to: a blob moved to another provider or field does not decrypt. */
const tokensContext = (p: C.ProviderCode): string => `connection:${p}:tokens`;
const pendingContext = (p: C.ProviderCode): string => `connection:${p}:pending`;

/** Stored JSON that does not parse goes to the vault as null, which rejects it as a bad blob. */
function storedBlob(text: string): EncryptedBlob {
  try {
    return JSON.parse(text) as EncryptedBlob;
  } catch {
    return null as unknown as EncryptedBlob;
  }
}

export function createConnectionRepo(ctx: DbContext): ConnectionRepo {
  /** Per-provider promise chains: token and pending calls for one provider run one at a time, in call order. */
  const chains = new Map<C.ProviderCode, Promise<unknown>>();
  /** Bumped by remove() and removeAll(), so a write queued or in flight before the removal never brings the row back. */
  const generations = new Map<C.ProviderCode, number>();
  const generation = (p: C.ProviderCode) => generations.get(p) ?? 0;

  const serial = <T>(p: C.ProviderCode, op: (current: () => boolean) => Promise<T>): Promise<T> => {
    const gen = generation(p);
    const current = () => generation(p) === gen;
    const run = () => op(current);
    const result = (chains.get(p) ?? Promise.resolve()).then(run, run);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    chains.set(p, tail);
    void tail.then(() => {
      if (chains.get(p) === tail) chains.delete(p);
    });
    return result;
  };

  const tokensText = (p: C.ProviderCode): string | null =>
    (ctx.sql.value("SELECT tokens FROM connection WHERE provider = $p", { $p: p }) as string | null | undefined) ?? null;

  /** The key is gone or the bundle is unreadable: drop it and mark the provider expired. */
  const expireTokens = (p: C.ProviderCode): void => {
    ctx.sql.run("UPDATE connection SET tokens = NULL, state = 'expired', updated_at = $now WHERE provider = $p", {
      $p: p,
      $now: ctx.now(),
    });
  };

  /** Clears the pending sign-in; a row left with no tokens is deleted. */
  const clearPending = (p: C.ProviderCode): void => {
    ctx.sql.tx(() => {
      ctx.sql.run("UPDATE connection SET pending = NULL, pending_expires_at = NULL WHERE provider = $p", { $p: p });
      ctx.sql.run("DELETE FROM connection WHERE provider = $p AND tokens IS NULL", { $p: p });
    });
  };

  const writeTokens = (
    p: C.ProviderCode,
    blob: EncryptedBlob,
    meta: { label?: string | null; locale?: C.RegionCode } | undefined,
  ): void => {
    const now = ctx.now();
    ctx.sql.tx(() => {
      const exists = ctx.sql.value("SELECT 1 FROM connection WHERE provider = $p", { $p: p }) !== undefined;
      if (!exists) {
        ctx.sql.run(
          `INSERT INTO connection(provider, state, label, locale, tokens, markers, updated_at)
           VALUES ($p, 'connected', $label, $locale, $tokens, '{}', $now)`,
          { $p: p, $label: meta?.label ?? null, $locale: meta?.locale ?? null, $tokens: JSON.stringify(blob), $now: now },
        );
        return;
      }
      ctx.sql.run("UPDATE connection SET state = 'connected', tokens = $tokens, updated_at = $now WHERE provider = $p", {
        $p: p,
        $tokens: JSON.stringify(blob),
        $now: now,
      });
      if (meta?.label !== undefined) {
        ctx.sql.run("UPDATE connection SET label = $label WHERE provider = $p", { $p: p, $label: meta.label });
      }
      if (meta?.locale !== undefined) {
        ctx.sql.run("UPDATE connection SET locale = $locale WHERE provider = $p", { $p: p, $locale: meta.locale });
      }
    });
  };

  return {
    list() {
      const rows = ctx.sql.all(`SELECT ${PUBLIC_COLUMNS} FROM connection`).map(toConnection);
      return rows.sort((a, b) => PROVIDER_ORDER.indexOf(a.provider) - PROVIDER_ORDER.indexOf(b.provider));
    },

    get(p) {
      const row = ctx.sql.get(`SELECT ${PUBLIC_COLUMNS} FROM connection WHERE provider = $p`, { $p: p });
      return row ? toConnection(row) : null;
    },

    getTokens<P extends C.ProviderCode>(p: P): Promise<ProviderTokens[P] | null> {
      return serial(p, async (current) => {
        try {
          const text = tokensText(p);
          if (text === null) return null;
          try {
            return await ctx.vault.decrypt<ProviderTokens[P]>(storedBlob(text), tokensContext(p));
          } catch (e) {
            if (e instanceof VaultError && current()) expireTokens(p);
            return null;
          }
        } catch {
          // Never throws: a failure here reads as "not connected" (security rule, spec §9).
          return null;
        }
      });
    },

    saveTokens(p, tokens, meta) {
      return serial(p, async (current) => {
        const blob = await ctx.vault.encrypt(tokens, tokensContext(p));
        if (current()) writeTokens(p, blob, meta);
      });
    },

    mergeTokens(p, partial) {
      return serial(p, async (current) => {
        const text = tokensText(p);
        if (text === null) throw new Error("no tokens stored");
        let stored: Record<string, unknown>;
        try {
          stored = await ctx.vault.decrypt<Record<string, unknown>>(storedBlob(text), tokensContext(p));
        } catch (e) {
          if (e instanceof VaultError) {
            if (current()) expireTokens(p);
            throw new Error("no tokens stored", { cause: e }); // a VaultError carries a fixed message only
          }
          throw e;
        }
        const blob = await ctx.vault.encrypt({ ...stored, ...partial }, tokensContext(p));
        if (!current()) return;
        ctx.sql.run("UPDATE connection SET tokens = $tokens, updated_at = $now WHERE provider = $p", {
          $p: p,
          $tokens: JSON.stringify(blob),
          $now: ctx.now(),
        });
      });
    },

    setState(p, state) {
      ctx.sql.run("UPDATE connection SET state = $state, updated_at = $now WHERE provider = $p", {
        $p: p,
        $state: state,
        $now: ctx.now(),
      });
    },

    setMarkers(p, patch) {
      ctx.sql.tx(() => {
        const text = ctx.sql.value("SELECT markers FROM connection WHERE provider = $p", { $p: p });
        if (typeof text !== "string") return;
        const markers = { ...parseMarkers(text), ...patch };
        ctx.sql.run("UPDATE connection SET markers = $markers, updated_at = $now WHERE provider = $p", {
          $p: p,
          $markers: JSON.stringify(markers),
          $now: ctx.now(),
        });
      });
    },

    getPending(p, now) {
      return serial(p, async (current): Promise<PendingSignIn | null> => {
        const row = ctx.sql.get("SELECT pending, pending_expires_at FROM connection WHERE provider = $p", { $p: p });
        if (!row || row.pending === null) return null;
        if ((row.pending_expires_at as number | null) === null || (row.pending_expires_at as number) <= now) {
          clearPending(p);
          return null;
        }
        try {
          return await ctx.vault.decrypt<PendingSignIn>(storedBlob(row.pending as string), pendingContext(p));
        } catch (e) {
          if (e instanceof VaultError && current()) clearPending(p);
          if (e instanceof VaultError) return null;
          throw e;
        }
      });
    },

    setPending(p, pending) {
      return serial(p, async (current) => {
        if (pending === null) {
          clearPending(p);
          return;
        }
        const blob = await ctx.vault.encrypt(pending, pendingContext(p));
        if (!current()) return;
        ctx.sql.run(
          `INSERT INTO connection(provider, state, pending, pending_expires_at, markers, updated_at)
           VALUES ($p, 'disconnected', $pending, $expiresAt, '{}', $now)
           ON CONFLICT(provider) DO UPDATE SET
             pending = excluded.pending, pending_expires_at = excluded.pending_expires_at`,
          { $p: p, $pending: JSON.stringify(blob), $expiresAt: pending.expiresAt, $now: ctx.now() },
        );
      });
    },

    remove(p) {
      generations.set(p, generation(p) + 1);
      ctx.sql.run("DELETE FROM connection WHERE provider = $p", { $p: p });
    },

    removeAll() {
      // The DELETE first: if it throws, no write has been cancelled.
      ctx.sql.run("DELETE FROM connection");
      for (const p of new Set([...PROVIDER_ORDER, ...chains.keys(), ...generations.keys()])) {
        generations.set(p, generation(p) + 1);
      }
    },
  };
}
