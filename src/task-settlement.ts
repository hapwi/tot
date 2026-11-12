import type { Store } from "./store.ts";
import type { WorkerRecord } from "./shared/settings.ts";
import type { WorkRow } from "./shared/records.ts";

const settled = new Set(["completed", "failed", "cancelled", "interrupted"]);
const finishedAt = (worker: WorkerRecord) => Date.parse(worker.completedAt ?? "") || 0;

/**
 * A task waiting on its workers takes its status from what they did, like a Grok Bot task: once
 * every worker run has ended and the conversation has been told each result, the latest run's
 * result is the task's status. It needs no model bookkeeping. A stopped task stays stopped, and
 * cleanup still requires its own verified evidence; a later result reopens the task.
 */
export function settleToldTasks(store: Store, now = new Date().toISOString()) {
  const rows = store.all("work", "status='waiting_for_workers' LIMIT 200") as WorkRow[];
  let changed = 0;
  for (const work of rows) {
    const id = work.id;
    if (store.get(`stop:${id}`)) continue;
    const workers = store.get(`workers:${id}`, []);
    if (!workers.length || workers.some((worker) => !settled.has(worker.status))) continue;
    const ran = workers.filter((worker) => ["completed", "failed"].includes(worker.status));
    // Only stopped runs: the task stays as the stop left it.
    if (!ran.length) continue;
    const told = ran.every((worker) => {
      const report = store.db
        .prepare(
          `SELECT value FROM settings WHERE key GLOB 'worker-report:*'
           AND json_extract(value,'$.event.environmentId')=? AND json_extract(value,'$.event.threadId')=?
           AND json_extract(value,'$.event.runId')=?
           AND json_extract(value,'$.event.update.kind') IN ('completed','failed') LIMIT 1`,
        )
        .get(worker.environmentId ?? "", worker.threadId, worker.runId ?? "");
      if (!report) return false;
      const value = JSON.parse(String(report.value)) as {
        toldAt?: string;
        phase?: string;
        fact?: { phase?: string };
      };
      return Boolean(value.toldAt || value.fact?.phase === "visible" || ["delivered", "dismissed"].includes(value.phase ?? ""));
    });
    if (!told) continue;
    const latest = [...ran].sort((a, b) => finishedAt(b) - finishedAt(a))[0]!;
    store.put("work", { ...work, status: latest.status, updated_at: now });
    changed++;
  }
  return changed;
}
