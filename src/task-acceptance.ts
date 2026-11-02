import { createHash } from "node:crypto";
import type { ReadStore } from "./store.ts";

export type UserTaskDismissal = {
  taskId: string;
  scopeBasis: string;
  sourceWorkId: string;
  runId: string;
  evidence: string;
  reason: string;
  recordedAt: string;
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
const root = (store: ReadStore, id: string) => store.get(`work-goal:${id}`) ?? id;
const active = new Set(["preparing", "queued", "starting", "running", "waiting"]);
export function taskAcceptanceScope(store: ReadStore, taskId: string) {
  const rows = store
    .all("work")
    .filter(
      (row) =>
        root(store, row.id) === taskId && !store.get(`work-kind:${row.id}`)?.endsWith("control"),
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
          store
            .get(`workers:${row.id}`, [])
            .map((worker) => [worker.environmentId, worker.threadId, worker.runId]),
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
  return store
    .all("work")
    .some(
      (row) =>
        root(store, row.id) === taskId &&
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
