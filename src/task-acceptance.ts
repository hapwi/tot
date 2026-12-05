import { ownerRequestId, requestProgress } from "./request-owner.ts";
import { createHash } from "node:crypto";
import type { ReadStore } from "./store.ts";
import type { WorkRow } from "./shared/records.ts";
import { researchTasks } from "./chat/research-tasks.ts";
import { generationCache } from "./generation-cache.ts";

export type UserTaskDismissal = {
  taskId: string;
  scopeBasis: string;
  sourceWorkId: string | null;
  runId: string | null;
  evidence: string;
  reason: string;
  recordedAt: string;
  attention?: { environmentId: string; revision: string };
};
export type UserTaskAcceptance = {
  taskId: string;
  scopeBasis: string;
  source: "conversation" | "host-user";
  sourceWorkId: string | null;
  runId: string | null;
  evidence: string;
  reason: string;
  recordedAt: string;
};
const root = (store: ReadStore, id: string) => ownerRequestId(store, id);
const active = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const researchByWork = generationCache<ReturnType<typeof researchTasks>>();
const taskResearch = (store: ReadStore) => researchByWork(store, () => researchTasks(store));
const taskGroups = generationCache<Map<string, WorkRow[]>>();
/** The task's work rows, in the store's order. One grouping per store generation, not one scan of every row per task. */
export function taskRows(store: ReadStore, taskId: string) {
  return (
    taskGroups(store, () => {
      const value = new Map<string, WorkRow[]>();
      for (const row of store.all("work")) {
        const id = root(store, row.id);
        const group = value.get(id);
        if (group) group.push(row);
        else value.set(id, [row]);
      }
      return value;
    }).get(taskId) ?? []
  );
}
/** Match the accepted records shown in Tasks, including research and retained follow-ups. */
export function isCanonicalTask(store: ReadStore, taskId: string) {
  if (root(store, taskId) !== taskId) return false;
  const rows = taskRows(store, taskId);
  if (!rows.some((row) => row.id === taskId)) return false;
  const research = taskResearch(store);
  return Boolean(
    store.get(`task-identity:${taskId}`) ||
    (requestProgress(store, taskId)?.version ?? 0) > 0 ||
    rows.some(
      (row) =>
        store.get(`workers:${row.id}`, []).length ||
        research.children.get(row.id)?.length ||
        research.retained.has(row.id),
    ),
  );
}
export function taskAcceptanceScope(store: ReadStore, taskId: string) {
  const rows = taskRows(store, taskId).filter(
    (row) => !store.get(`work-kind:${row.id}`)?.endsWith("control"),
  );
  const ids = new Set(rows.map((row) => row.id));
  const plan = (store.get("ordered-work")?.items ?? []).filter((item) =>
    taskId.startsWith("ordered:")
      ? `ordered:${item.id}` === taskId
      : item.workId && ids.has(item.workId),
  );
  return createHash("sha256")
    .update(
      JSON.stringify([
        taskId,
        rows.map((row) => [
          row.id,
          row.request,
          [
            ...store
              .get(`workers:${row.id}`, [])
              .map((worker) => [worker.environmentId, worker.threadId, worker.runId]),
            ...(taskResearch(store).children.get(row.id) ?? []).map((child) => [
              child.environmentId,
              child.threadId,
            ]),
          ],
        ]),
        plan.map((item) => [
          item.id,
          item.request,
          item.finishCriteria,
          item.completion,
          item.revision,
        ]),
      ]),
    )
    .digest("hex");
}
export function taskHasLiveWorker(store: ReadStore, taskId: string) {
  const research = taskResearch(store).children;
  return taskRows(store, taskId).some(
    (row) =>
      (research.get(row.id) ?? []).some((child) => active.has(child.status)) ||
      store.get(`workers:${row.id}`, []).some((worker) => active.has(worker.status)),
  );
}
/** User acceptance survives housekeeping; a new task scope, run or explicit reopening invalidates it. */
export function userTaskAcceptance(store: ReadStore, taskId: string) {
  const receipt = store.get(`task-user-acceptance:${taskId}`);
  return receipt &&
    receipt.scopeBasis === taskAcceptanceScope(store, taskId) &&
    !taskHasLiveWorker(store, taskId)
    ? receipt
    : null;
}
/**
 * The user asked to clear this task from the Tasks bar. It completes nothing and changes no workers,
 * holds or approvals; new scope or a live worker brings the task back.
 */
export function userTaskDismissal(store: ReadStore, taskId: string) {
  const receipt = store.get(`task-dismissal:${taskId}`);
  return receipt &&
    receipt.scopeBasis === taskAcceptanceScope(store, taskId) &&
    !taskHasLiveWorker(store, taskId)
    ? receipt
    : null;
}
