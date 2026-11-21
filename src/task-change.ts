import { ownerRequestId } from "./request-owner.ts";
import { createHash } from "node:crypto";
import type { ReadStore } from "./store.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export interface TaskChange {
  taskId: string;
  sourceWorkId: string;
  runId: string;
  sourceBasis: string;
  pauseBasis: string;
  scope: string;
  evidence: string;
  recordedAt: string;
}
const root = (store: ReadStore, id: string) => ownerRequestId(store, id);
export function taskPauseBasis(store: ReadStore, taskId: string) {
  const rows = store.all("work").filter((row) => root(store, row.id) === taskId);
  const items = (store.get("ordered-work")?.items ?? []).filter((item) =>
    taskId.startsWith("ordered:")
      ? `ordered:${item.id}` === taskId
      : rows.some((row) => row.id === item.workId),
  );
  if (
    !items.some((item) => item.gate === "deferred") ||
    items.some((item) => !["continue", "deferred"].includes(item.gate)) ||
    rows.some(
      (row) =>
        store.get(`stop:${row.id}`) ||
        ["interrupted", "cancelled", "rolled_back"].includes(row.status) ||
        store
          .get(`workers:${row.id}`, [])
          .some(
            (worker) =>
              store.get(`stopped-run:${worker.runId}`) ||
              ["interrupted", "cancelled", "rolled_back"].includes(worker.status),
          ),
    )
  )
    return null;
  return hash(items.map((item) => [item.id, item.workId, item.gate, item.revision]));
}
/** An exception for one genuine request, never a release of its parent task's manual pause. */
export function taskChangeCurrent(store: ReadStore, sourceWorkId: string, taskId?: string) {
  const change = store.get(`task-change:${sourceWorkId}`);
  if (
    !change ||
    (taskId && change.taskId !== taskId) ||
    change.taskId === sourceWorkId ||
    change.pauseBasis !== taskPauseBasis(store, change.taskId)
  )
    return null;
  const source = store.all("work", "id=?", sourceWorkId)[0];
  const binding = store.get(`work-source:${sourceWorkId}`);
  const input = store.get(`provider-input:${sourceWorkId}`);
  const session = binding?.sessionId ? store.get(`chat-session:${binding.sessionId}`) : null;
  if (
    !source ||
    root(store, sourceWorkId) !== change.taskId ||
    source.run_id !== change.runId ||
    !source.request.includes(change.evidence) ||
    taskChangeBasis(binding) !== change.sourceBasis ||
    binding?.backend !== "tot-t3" ||
    input?.kind !== "user" ||
    input.runId !== change.runId ||
    store.get(`work-kind:${sourceWorkId}`)?.endsWith("control") ||
    store.get("chat-current-session") !== binding.sessionId ||
    session?.epoch !== binding.epoch ||
    session?.threadId !== binding.threadId ||
    session?.environmentId !== binding.environmentId ||
    store.get(`stop:${sourceWorkId}`) ||
    store.get(`stopped-run:${change.runId}`) ||
    store.get(`provider-outcome:${sourceWorkId}`)
  )
    return null;
  const workers = store.get(`workers:${sourceWorkId}`, []);
  if (
    !workers.length &&
    !(
      input.phase === "accepted" &&
      session?.state === "running" &&
      session.activeRunId === change.runId
    )
  )
    return null;
  return change;
}
export function taskChangeActivity(store: ReadStore, taskId: string) {
  for (const row of store.all("work")) {
    const change = taskChangeCurrent(store, row.id, taskId);
    if (!change) continue;
    const workers = store.get(`workers:${row.id}`, []);
    if (
      !workers.length ||
      workers.some((worker) =>
        ["preparing", "queued", "starting", "running", "waiting"].includes(worker.status),
      )
    )
      return change;
  }
  return null;
}
export function taskChangeBasis(value: unknown) {
  const source = value as {
    backend?: string;
    sessionId?: string;
    epoch?: string;
    environmentId?: string;
    threadId?: string;
    runId?: string;
    messageId?: string;
  } | null;
  return hash(
    source
      ? [
          source.backend,
          source.sessionId,
          source.epoch,
          source.environmentId,
          source.threadId,
          source.runId,
          source.messageId,
        ]
      : null,
  );
}
