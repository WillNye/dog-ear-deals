import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

/**
 * Browser storage persistence (navigator.storage.persisted / persist). This is a browser API, not engine state:
 * the engine reports where data lives (StorageInfo.driver), the browser reports whether it may evict it.
 *   true  → protected from automatic clearing
 *   false → may be cleared when the device runs low on space
 *   null  → this browser can't tell us (no StorageManager)
 */
export function usePersistence(): { persisted: boolean | null | undefined; request: () => Promise<boolean> } {
  const [persisted, setPersisted] = useState<boolean | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    const sm = typeof navigator !== "undefined" ? navigator.storage : undefined;
    const check = sm?.persisted ? sm.persisted().catch(() => null) : Promise.resolve(null);
    void check.then((v) => {
      if (alive) setPersisted(v);
    });
    return () => {
      alive = false;
    };
  }, []);
  const request = useCallback(async () => {
    const sm = navigator.storage;
    if (!sm?.persist) return false;
    const granted = await sm.persist().catch(() => false);
    setPersisted(granted);
    return granted;
  }, []);
  return { persisted, request };
}

/**
 * When this device last exported a backup. The engine has no query for it (the sample keeps one internally), so the
 * Data screen records it here when the reader exports. Request for the contract: expose lastBackupAt.
 */
export const LAST_BACKUP_KEY = "dogear.lastBackupAt";
const EVENT = "dogear-last-backup";

function readLastBackup(): number | null {
  try {
    const v = Number(localStorage.getItem(LAST_BACKUP_KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

export function setLastBackup(at: number | null): void {
  try {
    if (at === null) localStorage.removeItem(LAST_BACKUP_KEY);
    else localStorage.setItem(LAST_BACKUP_KEY, String(at));
  } catch {
    // Storage blocked: the date just isn't remembered.
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}

export function useLastBackup(): number | null {
  return useSyncExternalStore(subscribe, readLastBackup, () => null);
}
