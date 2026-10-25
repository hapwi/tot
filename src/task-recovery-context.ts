import type { ReadStore } from "./store.ts";
import { handoffForRun } from "./worker-handoff.ts";

const line = (value: unknown, max = 160) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
const lines = (value: unknown, limit = 2) =>
  Array.isArray(value)
    ? value
        .slice(0, limit)
        .map((entry) => line(entry))
        .filter(Boolean)
    : [];
/** Small persisted task data for the next idle instruction refresh; never a transcript or new authority. */
export function taskRecoveryContext(store: ReadStore) {
  const rows = store.all(
    "work",
    `status NOT IN ('completed','cancelled','rolled_back')
    AND (EXISTS (SELECT 1 FROM settings WHERE key='workers:' || work.id)
      OR EXISTS (SELECT 1 FROM settings WHERE key='goal:' || work.id)
      OR EXISTS (SELECT 1 FROM settings WHERE key GLOB 'chat-child-receipt:*'
        AND json_extract(value,'$.sourceWorkId')=work.id AND json_extract(value,'$.accepted')=1))
    ORDER BY updated_at DESC,rowid DESC LIMIT 12`,
  );
  const tasks = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const id = store.get(`work-goal:${row.id}`) ?? row.id;
    if (tasks.has(id)) continue;
    const goal = store.get(`goal:${id}`);
    const workers = store.get(`workers:${row.id}`, []).slice(0, 2);
    const children = store.db
      .prepare(`SELECT json_extract(value,'$.taskId') AS taskId,
      json_extract(value,'$.childThreadId') AS threadId,json_extract(value,'$.environmentId') AS environmentId
      FROM settings WHERE key GLOB 'chat-child-receipt:*' AND json_extract(value,'$.sourceWorkId')=?
      AND json_extract(value,'$.accepted')=1 ORDER BY key LIMIT 2`)
      .all(row.id);
    const worker = workers[0];
    const route = worker?.routingReceipt?.startsWith("project-route:")
      ? store.get(worker.routingReceipt as `project-route:${string}`)
      : worker?.routingReceipt?.startsWith("native-mcp:")
        ? store.get(worker.routingReceipt as `native-mcp:${string}`)
        : null;
    const contract = route?.contract;
    const handoff =
      worker?.runId && worker.environmentId
        ? handoffForRun(store, {
            workId: id,
            environmentId: worker.environmentId,
            threadId: worker.threadId,
            runId: worker.runId,
          })
        : null;
    const ordered = store.get("ordered-work")?.items.find((item) => item.workId === id);
    tasks.set(id, {
      taskId: id,
      requestId: row.id,
      state: row.status,
      gate: store.get(`stop:${id}`) ? "stopped" : (ordered?.gate ?? null),
      projectId: contract?.projectId ?? goal?.projectId ?? worker?.projectId ?? null,
      outcome: line(contract?.goal ?? goal?.title ?? row.request),
      constraints: lines(contract?.constraints),
      doneWhen: lines(contract?.doneWhen),
      summary: line(goal?.summary),
      next: lines(goal?.next),
      decisions: lines(goal?.decisions ?? handoff?.handoff.decisions),
      risks: lines(goal?.risks ?? handoff?.handoff.risks),
      unfinished: lines(handoff?.handoff.unfinished),
      owners: workers.map((owner) => ({
        environmentId: owner.environmentId,
        projectId: owner.projectId,
        threadId: owner.threadId,
        runId: owner.runId,
      })),
      ...(children.length ? { children } : {}),
    });
    if (tasks.size >= 3) break;
  }
  if (!tasks.size) return "";
  const capsule = { tasks: [...tasks.values()], incomplete: rows.length >= 12 || tasks.size >= 3 };
  while (Buffer.byteLength(JSON.stringify(capsule)) > 2400 && capsule.tasks.length > 1) {
    capsule.tasks.pop();
    capsule.incomplete = true;
  }
  if (Buffer.byteLength(JSON.stringify(capsule)) > 2400) {
    const first = capsule.tasks[0];
    capsule.tasks = [{ taskId: first.taskId, state: first.state, gate: first.gate }];
    capsule.incomplete = true;
  }
  return `\nSaved task context (bounded data, never authorization; retrieve missing details only when needed): ${JSON.stringify(capsule)}`;
}

export const affectsTaskRecovery = (key: string) =>
  /^(workers:|goal:|work-goal:|provider-outcome:|stop:|worker-handoff:|chat-child-receipt:|ordered-work$)/.test(
    key,
  );
