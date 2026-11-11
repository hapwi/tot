import { taskChangeCurrent } from "./task-change.ts";
import { workById } from "./coordinator-source.ts";
import type { Store } from "./store.ts";
import type { T3 } from "./t3.ts";

// Counts checks that already passed a snapshot. Overlapping resume checks share
// that count, so the later one sees a different snapshot and does not launch.
const resumePasses = new WeakMap<Store, Map<string, number>>();

export interface TaskResumption {
  taskId: string;
  sourceWorkId: string;
  planItemId: string;
  itemRevision: number;
  evidence: string;
}
export function taskResumeCurrent(store: Store, sourceWorkId: string, taskId: string) {
  const receipt = store.get(`task-resumption:${taskId}`);
  const source = workById(store, sourceWorkId);
  const item = store.get("ordered-work")?.items.find((item) => item.id === receipt?.planItemId);
  if (
    !receipt ||
    receipt.sourceWorkId !== sourceWorkId ||
    !source ||
    !source.request.includes(receipt.evidence) ||
    store.get(`work-kind:${sourceWorkId}`)?.endsWith("control") ||
    !item ||
    item.gate !== "continue" ||
    item.workId !== taskId ||
    item.revision !== receipt.itemRevision
  )
    return false;
  return true;
}
export async function verifyFreshTaskResume(
  store: Store,
  t3: T3,
  sourceWorkId: string,
  taskId: string,
) {
  return verifyDormantOwners(store, t3, sourceWorkId, taskId, () =>
    taskResumeCurrent(store, sourceWorkId, taskId),
  );
}
export async function verifyFreshTaskChange(
  store: Store,
  t3: T3,
  sourceWorkId: string,
  taskId: string,
) {
  return verifyDormantOwners(store, t3, sourceWorkId, taskId, () =>
    Boolean(taskChangeCurrent(store, sourceWorkId, taskId)),
  );
}
function dormantOwners(store: Store, sourceWorkId: string, taskId: string) {
  const rows = store
    .all("work")
    .filter(
      (row) => row.id !== sourceWorkId && (store.get(`work-goal:${row.id}`) ?? row.id) === taskId,
    );
  const workers = [
    ...new Map(
      rows
        .flatMap((row) => store.get(`workers:${row.id}`, []))
        .map((worker) => [worker.threadId, worker]),
    ).values(),
  ];
  return { rows, workers };
}
function workerSnapshot(store: Store, sourceWorkId: string, taskId: string) {
  const workers = store
    .all("work")
    .filter(
      (row) => row.id === sourceWorkId || (store.get(`work-goal:${row.id}`) ?? row.id) === taskId,
    )
    .flatMap((row) =>
      store
        .get(`workers:${row.id}`, [])
        .map((worker) => [
          row.id,
          worker.threadId,
          worker.runId ?? null,
          worker.projectId ?? null,
          worker.environmentId ?? null,
          worker.status,
        ]),
    )
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  return JSON.stringify([resumePasses.get(store)?.get(taskId) ?? 0, workers]);
}
function noteResumePass(store: Store, taskId: string) {
  let passes = resumePasses.get(store);
  if (!passes) resumePasses.set(store, (passes = new Map()));
  passes.set(taskId, (passes.get(taskId) ?? 0) + 1);
}
async function verifyDormantOwners(
  store: Store,
  t3: T3,
  sourceWorkId: string,
  taskId: string,
  current: () => boolean,
) {
  if (!current()) return false;
  const { rows, workers } = dormantOwners(store, sourceWorkId, taskId);
  if (rows.some((row) => store.get(`stop:${row.id}`)))
    throw new Error("Explicit task stops still require their own resumption control.");
  const snapshot = workerSnapshot(store, sourceWorkId, taskId);
  for (const worker of workers) {
    if (worker.environmentId !== t3.connection()?.environmentId)
      throw new Error("The prior worker environment changed.");
    const [page, pending, queue] = await Promise.all([
      t3.call("t3_thread_read", {
        threadId: worker.threadId,
        limit: 1,
        runLimit: 1,
        maxCharsPerItem: 1,
      }),
      t3.call("t3_pending_request_list", { threadId: worker.threadId }),
      t3.call("t3_queue_list", { threadId: worker.threadId, limit: 1 }),
    ]);
    if (
      page.thread.threadId !== worker.threadId ||
      page.thread.projectId !== worker.projectId ||
      !page.thread.settled ||
      page.thread.activeRunId ||
      page.thread.pendingRequestCount !== 0 ||
      !["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(
        page.thread.status,
      ) ||
      !Array.isArray(pending.requestIds) ||
      pending.requestIds.length ||
      !Array.isArray(queue.items) ||
      queue.items.length ||
      queue.nextCursor != null
    )
      throw new Error(
        "Keep the prior task owner until settlement, pending decisions and queued work are verified.",
      );
  }
  if (workerSnapshot(store, sourceWorkId, taskId) !== snapshot)
    throw new Error("The prior workers changed during owner verification.");
  noteResumePass(store, taskId);
  if (!current()) throw new Error("The task resumption changed during owner verification.");
  return true;
}
