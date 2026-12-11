/// <reference lib="webworker" />
/**
 * OPFS probe (module worker): SQLite WASM on the `opfs-sahpool` VFS, which needs no COOP/COEP headers. Each run
 * adds a row, so the count going up across reloads proves the database persists.
 */
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import type { OpfsWorkerReply } from "./opfsCheck";

declare const self: DedicatedWorkerGlobalScope;

const VFS = "opfs-sahpool";

async function probe(): Promise<OpfsWorkerReply> {
  try {
    const sqlite3 = await sqlite3InitModule();
    // A lab-only pool directory so the real app's database (Plan 4) never shares it.
    const pool = await sqlite3.installOpfsSAHPoolVfs({ name: VFS, directory: ".dogear-lab-sahpool" });
    const db = new pool.OpfsSAHPoolDb("/lab-probe.sqlite3");
    try {
      db.exec("CREATE TABLE IF NOT EXISTS probe(n INTEGER)");
      db.exec({ sql: "INSERT INTO probe(n) VALUES (?)", bind: [Date.now()] });
      const counter = Number(db.selectValue("SELECT count(*) FROM probe") ?? 0);
      return { ok: true, vfs: pool.vfsName, counter };
    } finally {
      db.close();
    }
  } catch (e) {
    return { ok: false, vfs: VFS, counter: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

self.onmessage = () => {
  void probe().then((reply) => self.postMessage(reply));
};
