import type { ReadStore } from "./store.ts";
import type { WorkerRecord } from "./shared/settings.ts";

export interface RunReference {
  environmentId?: string;
  threadId: string;
  runId: string;
}
const same = (a: Pick<WorkerRecord, "environmentId" | "threadId">, b: Partial<WorkerRecord>) =>
  a.threadId === b.threadId && a.environmentId === b.environmentId;

/**
 * A worker thread advances in place, so a task keeps one record per thread. The run it advanced
 * from stays accepted as the immutable record it was; this keeps that record when it is replaced.
 */
export function supersededRuns(previous: WorkerRecord[], next: WorkerRecord[]): WorkerRecord[] {
  return previous.filter(
    (old) =>
      old.runId &&
      !next.some((now) => same(now, old) && now.runId === old.runId) &&
      next.some((now) => same(now, old)),
  );
}
export function mergeRetained(retained: WorkerRecord[], added: WorkerRecord[]): WorkerRecord[] {
  const merged = [...retained];
  for (const record of added)
    if (!merged.some((saved) => same(saved, record) && saved.runId === record.runId))
      merged.push(record);
  return merged.slice(-64);
}

/**
 * The accepted record for one exact run of a task's worker: the current record, a run the worker
 * has since advanced past, or a run Tot already captured a report for. Later runs of the same
 * thread are never borrowed, and a thread the task no longer tracks accepts nothing.
 */
export function acceptedRun(
  store: ReadStore,
  workIds: string | string[],
  ref: RunReference,
  { allowReportFallback = true } = {},
): WorkerRecord | null {
  for (const workId of [workIds].flat()) {
    const current = store.get<WorkerRecord[]>(`workers:${workId}`, []) ?? [];
    const exact = current.find((worker) => same(worker, ref) && worker.runId === ref.runId);
    if (exact) return exact;
    const retained = (store.get<WorkerRecord[]>(`accepted-runs:${workId}`, []) ?? []).find(
      (worker) => same(worker, ref) && worker.runId === ref.runId,
    );
    if (retained) return retained;
    if (!allowReportFallback) continue;
    const tracked = current.find((worker) => same(worker, ref));
    const report = store.db
      .prepare(
        "SELECT json_extract(value,'$.event.status') AS status FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.event.workId')=? AND json_extract(value,'$.event.threadId')=? AND json_extract(value,'$.event.runId')=? AND json_extract(value,'$.event.environmentId')=? LIMIT 1",
      )
      .get(workId, ref.threadId, ref.runId, ref.environmentId ?? "");
    if (tracked && report)
      return { ...tracked, runId: ref.runId, status: String(report.status ?? tracked.status) };
  }
  return null;
}
