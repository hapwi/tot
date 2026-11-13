import type { Store } from "./store.ts";
import type { WorkerRecord } from "./shared/settings.ts";
import type { WorkRow } from "./shared/records.ts";

const settled = new Set(["completed", "failed", "cancelled", "interrupted"]);
const finishedAt = (worker: WorkerRecord) => Date.parse(worker.completedAt ?? "") || 0;
const STOPPED_GRACE_MS = 60 * 60_000;
const UNREPORTED_GRACE_MS = 24 * 60 * 60_000;

/**
 * The status a task takes from its workers, or null while it still waits on them. Every writer
 * that decides whether a task waits on its workers asks this one rule, like T3's shared
 * auto-settlement candidate check, so no two of them can keep reversing each other's write.
 */
export function toldTaskStatus(store: Store, id: string, now = new Date().toISOString()) {
  if (store.get(`stop:${id}`)) return null;
  const workers = store.get(`workers:${id}`, []);
  if (!workers.length || workers.some((worker) => !settled.has(worker.status))) return null;
  const ran = workers.filter((worker) => ["completed", "failed"].includes(worker.status));
  const latestAt = Math.max(...workers.map(finishedAt));
  // Only stopped runs: a restart continues an interrupted run within minutes. Once the last
  // stop is an hour old, nothing will continue it, so the task takes that stop's status.
  if (!ran.length) {
    if (!latestAt || Date.parse(now) - latestAt < STOPPED_GRACE_MS) return null;
    return [...workers].sort((a, b) => finishedAt(b) - finishedAt(a))[0]!.status;
  }
  const told = ran.every((worker) => {
    const report = store
      .statement(
        `SELECT value FROM settings WHERE key GLOB 'worker-report:*'
         AND json_extract(value,'$.event.environmentId')=? AND json_extract(value,'$.event.threadId')=?
         AND json_extract(value,'$.event.runId')=?
         AND json_extract(value,'$.event.update.kind') IN ('completed','failed') LIMIT 1`,
      )
      .get(worker.environmentId ?? "", worker.threadId, worker.runId ?? "");
    // Results from before worker reports existed have no report to tell; after a day they count.
    if (!report)
      return (
        Boolean(finishedAt(worker)) && Date.parse(now) - finishedAt(worker) >= UNREPORTED_GRACE_MS
      );
    const value = JSON.parse(String(report.value)) as {
      toldAt?: string;
      phase?: string;
      fact?: { phase?: string };
    };
    return Boolean(
      value.toldAt ||
      value.fact?.phase === "visible" ||
      ["delivered", "dismissed"].includes(value.phase ?? ""),
    );
  });
  return told ? [...ran].sort((a, b) => finishedAt(b) - finishedAt(a))[0]!.status : null;
}

/**
 * A task waiting on its workers takes its status from what they did, like a Grok Bot task: once
 * every worker run has ended and the conversation has been told each result, the latest run's
 * result is the task's status. It needs no model bookkeeping. A task whose runs were all stopped
 * takes the last stop's status once no restart can continue it. A stopped task stays stopped, and
 * cleanup still requires its own verified evidence; a later result reopens the task.
 */
export function settleToldTasks(store: Store, now = new Date().toISOString()) {
  const rows = store.all("work", "status='waiting_for_workers' LIMIT 200") as WorkRow[];
  let changed = 0;
  for (const work of rows) {
    const status = toldTaskStatus(store, work.id, now);
    if (!status) continue;
    store.put("work", { ...work, status, updated_at: now });
    changed++;
  }
  return changed;
}
