/**
 * What the UI keeps on this device outside the engine: reminder flags, the share-target inbox, where a sign-in began,
 * and the scroll snapshots of long lists. "Delete all data" and a backup import clear it all, except the theme (a
 * display preference, not data).
 */
import { clearCollectionCache } from "../components/collection";
import { THEME_KEY } from "../theme";
import { clearShareInbox } from "./shareInbox";

const PREFIX = "dogear.";
/**
 * The sample engine keeps its database here too (`dogear.sample.v1`). That is the engine's data, already deleted or
 * replaced by the engine itself, so the UI leaves it alone (clearing it after an import would lose the import).
 */
const ENGINE_PREFIX = "dogear.sample.";

function clearStorage(storage: Storage, keep: readonly string[]): void {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k?.startsWith(PREFIX) && !k.startsWith(ENGINE_PREFIX) && !keep.includes(k)) keys.push(k);
  }
  for (const k of keys) storage.removeItem(k);
}

export async function clearLocalUiState(): Promise<void> {
  try {
    clearStorage(localStorage, [THEME_KEY]);
    clearStorage(sessionStorage, []);
  } catch {
    // Storage blocked: nothing was kept there.
  }
  clearCollectionCache();
  await clearShareInbox().catch(() => {});
}
