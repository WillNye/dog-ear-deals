/**
 * Checks (contract decision 8: the run table holds checks only). At most one run is "running", which the
 * run_single_running unique index also enforces. `resume` is opaque JSON owned by Plan 5 and stored verbatim.
 */
import type * as C from "../../core";
import type { RunRepo } from "../api";
import type { DbContext } from "../context";
import { clampWindow, toRun } from "../rows";

export function createRunRepo(ctx: DbContext): RunRepo {
  const get = (id: number): C.Run | null => {
    const r = ctx.sql.get("SELECT * FROM run WHERE id = ?", [id]);
    return r ? toRun(r) : null;
  };
  const running = (): C.Run | null => {
    const r = ctx.sql.get("SELECT * FROM run WHERE status = 'running' ORDER BY id DESC LIMIT 1");
    return r ? toRun(r) : null;
  };
  const assertRunning = (id: number): void => {
    if (ctx.sql.value("SELECT status FROM run WHERE id = ?", [id]) !== "running") throw new Error("run is not running");
  };

  return {
    start(now) {
      return ctx.sql.tx(() => {
        if (running()) throw new Error("a run is already running");
        const { lastId } = ctx.sql.run("INSERT INTO run(started_at, updated_at, status) VALUES (?, ?, 'running')", [now, now]);
        return get(lastId)!;
      });
    },

    saveProgress(id, patch, now) {
      ctx.sql.tx(() => {
        assertRunning(id);
        const sets = ["updated_at = $now"];
        const params: Record<string, string | number | null> = { $id: id, $now: now };
        if (patch.summary !== undefined) {
          sets.push("summary = $summary");
          params.$summary = JSON.stringify(patch.summary);
        }
        if (patch.resume !== undefined) {
          sets.push("resume = $resume");
          params.$resume = patch.resume;
        }
        ctx.sql.run(`UPDATE run SET ${sets.join(", ")} WHERE id = $id`, params);
      });
    },

    finish(id, r, now) {
      return ctx.sql.tx(() => {
        assertRunning(id);
        ctx.sql.run(
          `UPDATE run SET status = ?, error = ?, summary = ?, finished_at = ?, updated_at = ?, resume = NULL
            WHERE id = ?`,
          [r.status, r.error, JSON.stringify(r.summary), now, now, id],
        );
        return get(id)!;
      });
    },

    get,
    running,

    lastSucceeded() {
      const r = ctx.sql.get("SELECT * FROM run WHERE status = 'succeeded' ORDER BY id DESC LIMIT 1");
      return r ? toRun(r) : null;
    },

    list(w) {
      const { offset, limit } = clampWindow(w);
      const items = ctx.sql
        .all("SELECT * FROM run ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?", [limit, offset])
        .map(toRun);
      return { items, total: ctx.sql.value<number>("SELECT count(*) FROM run") ?? 0, offset };
    },
  };
}
