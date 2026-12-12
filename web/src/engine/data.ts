import type { Run } from "../core";
import type { BackupFileV1 } from "../db";
import type { AmazonTokens } from "../schema/generated";
import type { EngineApi } from "./api";
import { ALL_TOPICS, EngineError, type EngineErrorCode, type ServiceEnv } from "./env";

export type DataApi = Pick<EngineApi, "deals" | "wishlist" | "tbrTotals" | "library" | "librarySummary" | "wishlistSyncStatus"
  | "book" | "setMuted" | "runs" | "run" | "exportBackup" | "previewBackup" | "restoreBackup" | "deleteAllData" | "storageInfo">;

/** `dog-ear-deals-backup-YYYY-MM-DD.json`, with the UTC date. */
export function backupFilename(now: number): string {
  return `dog-ear-deals-backup-${new Date(now).toISOString().slice(0, 10)}.json`;
}

function stripResume(r: Run): Omit<Run, "resume"> {
  const rest: Partial<Run> = { ...r };
  delete rest.resume;
  return rest as Omit<Run, "resume">;
}

async function parseBackup(file: File): Promise<unknown> {
  try {
    return JSON.parse(await file.text());
  } catch {
    return undefined;
  }
}

const BACKUP_CODES: readonly EngineErrorCode[] = ["not_backup", "newer_version", "corrupt"];

/** A restore failure as the code that crosses RPC: busy, the database's `backup_<error>` refusal, else restore_failed. */
function restoreError(e: unknown): EngineError {
  if (e instanceof EngineError) return e;
  const refused = e instanceof Error && e.message.startsWith("backup_") ? e.message.slice("backup_".length) : null;
  const code = BACKUP_CODES.find((c) => c === refused);
  return new EngineError(code ?? "restore_failed");
}

export function createDataService(
  env: ServiceEnv,
  o: { deregisterAmazon(tokens: AmazonTokens): void; cancelSignIns(): Promise<void>; estimate?(): Promise<{ usage?: number; quota?: number }> },
): DataApi {
  /** The stored Amazon tokens, or null when there are none or they can't be read (deregistering is best effort). */
  async function amazonTokens(): Promise<AmazonTokens | null> {
    try {
      return await env.db().connections.getTokens("amazon");
    } catch {
      return null;
    }
  }

  async function deregister(): Promise<void> {
    const tokens = await amazonTokens();
    if (tokens) o.deregisterAmazon(tokens);
  }

  return {
    async deals(q) { return env.db().views.deals(q); },
    async wishlist(q) { return env.db().views.wishlist(q); },
    async tbrTotals() { return env.db().views.tbrTotals(); },
    async library(q) { return env.db().views.library(q); },
    async librarySummary() { return env.db().views.librarySummary(); },
    async wishlistSyncStatus() { return env.db().wishlist.syncStatus(); },
    async book(key, opts) { return env.db().views.book(key, opts); },

    async setMuted(key, muted) {
      env.db().prefs.setMuted(key, muted, env.now());
      env.events.data("prefs", "wishlist", "prices");
    },

    async runs(w) {
      const page = env.db().runs.list(w);
      return { ...page, items: page.items.map(stripResume) };
    },
    async run(id) {
      const r = env.db().runs.get(id);
      return r ? stripResume(r) : null;
    },

    async exportBackup() {
      const now = env.now();
      const blob = new Blob([JSON.stringify(env.db().backup.create(now))], { type: "application/json" });
      return { filename: backupFilename(now), blob };
    },

    async previewBackup(file) {
      const json = await parseBackup(file);
      if (json === undefined) return { ok: false, error: "not_backup" };
      return env.db().backup.inspect(json);
    },

    /**
     * Refuses `busy` while a job runs (decision 12). A file that isn't a backup this version can read rejects with
     * its BackupError code (`not_backup`, `newer_version`, `corrupt`); any other failure rejects `restore_failed`,
     * never the database's own error. Once sign-ins have been stopped, a failure tells every screen to read again.
     */
    async restoreBackup(file) {
      if (env.jobs.busy()) throw new EngineError("busy");
      const json = await parseBackup(file);
      const checked = json === undefined ? ({ ok: false, error: "not_backup" } as const) : env.db().backup.inspect(json);
      if (!checked.ok) throw new EngineError(checked.error);
      try {
        await o.cancelSignIns();
        const tokens = await amazonTokens();
        // A job may have started while we awaited. Checked with no await before the first lasting change, so a
        // refused restore has deregistered nothing and restored nothing (stopping a sign-in in progress loses no data).
        if (env.jobs.busy()) throw new EngineError("busy");
        if (tokens) o.deregisterAmazon(tokens);
        await env.db().backup.restore(json as BackupFileV1);
      } catch (e) {
        env.events.data(...ALL_TOPICS);
        throw restoreError(e);
      }
      env.events.data(...ALL_TOPICS);
    },

    /**
     * Cancels and awaits the active job first (contract decision 7), and again just before deleting if one started
     * while sign-ins were stopping. `key_destroy_failed` means every row is gone but the token key wasn't removed: the
     * screens are told, and it rejects with that code so the UI can say so. Any other failure rejects `delete_failed`.
     */
    async deleteAllData() {
      const db = env.db();
      try {
        if (env.jobs.busy()) await env.jobs.cancel();
        await o.cancelSignIns();
        await deregister();
        if (env.jobs.busy()) await env.jobs.cancel();
        await db.maintenance.deleteAll();
      } catch (e) {
        if (e instanceof Error && e.message === "key_destroy_failed") {
          env.events.data(...ALL_TOPICS);
          throw new EngineError("key_destroy_failed");
        }
        // Never the database's own error across RPC: a code the UI words ("We couldn't delete everything…").
        throw new EngineError("delete_failed");
      }
      env.events.data(...ALL_TOPICS);
    },

    async storageInfo() {
      const db = env.db();
      let est: { usage?: number; quota?: number } | undefined;
      try {
        est = o.estimate
          ? await o.estimate()
          : typeof navigator !== "undefined" && navigator.storage?.estimate
            ? await navigator.storage.estimate()
            : undefined;
      } catch {
        est = undefined;
      }
      return { driver: db.driver, usageBytes: est?.usage ?? null, quotaBytes: est?.quota ?? null };
    },
  };
}
