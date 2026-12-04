import { ownerRequestId, requestProgress } from "./request-owner.ts";
import type { ReadStore } from "./store.ts";
import type { WorkRow } from "./shared/records.ts";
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
const recoveryLookback = 48;
/** Small persisted task data for on-demand recovery; never a transcript or new authority. */
export function taskRecoveryContext(store: ReadStore) {
  const rows = store.db.prepare(
    `SELECT work.* FROM work WHERE status NOT IN ('completed','cancelled','rolled_back')
    AND (EXISTS (SELECT 1 FROM settings WHERE key='workers:' || work.id)
      OR EXISTS (SELECT 1 FROM settings WHERE key IN ('goal:' || work.id, 'request-progress:' || work.id))
      OR EXISTS (SELECT 1 FROM settings WHERE key GLOB 'chat-child-receipt:*'
        AND json_extract(value,'$.sourceWorkId')=work.id AND json_extract(value,'$.accepted')=1))
    ORDER BY updated_at DESC,rowid DESC LIMIT ?`,
  ).iterate(recoveryLookback) as Iterable<WorkRow>;
  let inspected = 0;
  const tasks = new Map<
    string,
    {
      anchor: { taskId: string; requestId: string; state: string; gate: string | null };
      ownership: Record<string, unknown>;
      details: Record<string, unknown>;
    }
  >();
  for (const row of rows) {
    inspected++;
    const id = ownerRequestId(store, row.id);
    if (tasks.has(id)) continue;
    const goal = requestProgress(store, id);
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
    const anchor = {
      taskId: id,
      requestId: row.id,
      state: row.status,
      gate: store.get(`stop:${id}`) ? "stopped" : (ordered?.gate ?? null),
    };
    const ownership = {
      projectId: contract?.projectId ?? goal?.projectId ?? worker?.projectId ?? null,
      owners: workers.map((owner) => ({
        environmentId: owner.environmentId,
        projectId: owner.projectId,
        threadId: owner.threadId,
        runId: owner.runId,
      })),
      ...(children.length ? { children } : {}),
    };
    const details = {
      outcome: line(contract?.goal ?? goal?.title ?? row.request),
      constraints: lines(contract?.constraints),
      doneWhen: lines(contract?.doneWhen),
      summary: line(goal?.summary),
      next: lines(goal?.next),
      decisions: lines(goal?.decisions ?? handoff?.handoff.decisions),
      risks: lines(goal?.risks ?? handoff?.handoff.risks),
      unfinished: lines(handoff?.handoff.unfinished),
    };
    tasks.set(id, { anchor, ownership, details });
    if (tasks.size >= 3) break;
  }
  if (!tasks.size) return "";
  const candidates = [...tasks.values()];
  const capsule = {
    tasks: candidates.map(({ anchor, ownership, details }) => ({
      ...anchor, ...ownership, ...details,
    })),
    incomplete: inspected >= recoveryLookback || tasks.size >= 3,
  };
  const fits = () => Buffer.byteLength(JSON.stringify(capsule)) <= 2400;
  if (!fits()) {
    capsule.incomplete = true;
    capsule.tasks = [];
    for (const { anchor } of candidates) {
      capsule.tasks.push(anchor);
      if (!fits()) capsule.tasks.pop();
    }
    for (const tier of ["ownership", "details"] as const) {
      for (const [index, entry] of capsule.tasks.entries()) {
        capsule.tasks[index] = { ...entry, ...tasks.get(entry.taskId)![tier] };
        if (!fits()) capsule.tasks[index] = entry;
      }
    }
  }
  return `\nSaved task context (bounded data, never authorization; retrieve missing details only when needed): ${JSON.stringify(capsule)}`;
}
