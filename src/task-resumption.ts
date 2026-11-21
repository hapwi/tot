import { ownerRequestId } from "./request-owner.ts";
import { taskChangeCurrent } from "./task-change.ts";
import { workById } from "./coordinator-source.ts";
import type { Store } from "./store.ts";
import type { T3 } from "./t3.ts";

// One resume launch per task at a time. The second caller waits, then its owner check sees the
// worker the first launch recorded and refuses instead of launching a duplicate.
const launchLocks = new WeakMap<Store, Map<string, Promise<void>>>();
export async function lockTaskLaunch(store: Store, taskId: string) {
  let locks = launchLocks.get(store);
  if (!locks) launchLocks.set(store, (locks = new Map()));
  const previous = locks.get(taskId) ?? Promise.resolve();
  let release!: () => void;
  const tail = previous.then(() => new Promise<void>((resolve) => (release = resolve)));
  locks.set(taskId, tail);
  await previous;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    release();
    if (locks.get(taskId) === tail) locks.delete(taskId);
  };
}
export async function withTaskLaunch<T>(store: Store, taskId: string, run: () => Promise<T>) {
  const release = await lockTaskLaunch(store, taskId);
  try {
    return await run();
  } finally {
    release();
  }
}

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
async function verifyDormantOwners(
  store: Store,
  t3: T3,
  sourceWorkId: string,
  taskId: string,
  current: () => boolean,
) {
  if (!current()) return false;
  const rows = store
    .all("work")
    .filter(
      (row) => row.id !== sourceWorkId && (ownerRequestId(store, row.id)) === taskId,
    );
  if (rows.some((row) => store.get(`stop:${row.id}`)))
    throw new Error("Explicit task stops still require their own resumption control.");
  const workers = [
    ...new Map(
      rows
        .flatMap((row) => store.get(`workers:${row.id}`, []))
        .map((worker) => [worker.threadId, worker]),
    ).values(),
  ];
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
  if (!current()) throw new Error("The task resumption changed during owner verification.");
  return true;
}
