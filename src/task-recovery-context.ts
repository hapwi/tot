import type { ReadStore } from "./store.ts";
import { handoffForRun, handoffVerification } from "./worker-handoff.ts";

const line = (value: unknown, max = 160) => {
  if (typeof value !== "string") return "";
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};
const lines = (value: unknown, limit = 2) =>
  Array.isArray(value)
    ? value
        .slice(0, limit)
        .map((entry) => line(entry))
        .filter(Boolean)
    : [];
/** Small persisted task data for on-demand recovery; never a transcript or new authority. */
export function taskRecoveryContext(store: ReadStore) {
  const rows = store.all(
    "work",
    `status NOT IN ('cancelled','rolled_back')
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
    const workers = store.get(`workers:${row.id}`, []).slice(0, 4);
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
    // Results stay attached to exact owners, including completed tasks. Never promote a
    // worker's reported checks to independent verification or infer missing results.
    const results = workers.flatMap((owner) => {
      if (!owner.runId || !owner.environmentId) return [];
      const ref = {
        environmentId: owner.environmentId,
        threadId: owner.threadId,
        runId: owner.runId,
      };
      const receipt =
        handoffForRun(store, { ...ref, workId: id }) ??
        handoffForRun(store, { ...ref, workId: row.id });
      if (!receipt) return [];
      const result = receipt.handoff;
      return [
        {
          ...ref,
          receiptId: receipt.receiptId,
          savedAt: receipt.savedAt,
          workerStatus: owner.status,
          summary: line(result.summary, 600),
          changedFiles: lines(result.changedFiles, 4),
          reportedChecks: result.checks
            .slice(0, 3)
            .map(({ command, result }) => ({ command: line(command), result })),
          verification: handoffVerification(store, receipt.receiptId)?.phase ?? "unverified",
          decisions: lines(result.decisions),
          risks: lines(result.risks),
          unfinished: lines(result.unfinished),
          incomplete:
            result.summary.length > 600 ||
            result.changedFiles.length > 4 ||
            result.checks.length > 3 ||
            (result.decisions?.length ?? 0) > 2 ||
            (result.risks?.length ?? 0) > 2 ||
            result.unfinished.length > 2,
        },
      ];
    });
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
      decisions: lines(goal?.decisions),
      risks: lines(goal?.risks),
      results,
      ownersIncomplete: store.get(`workers:${row.id}`, []).length > workers.length,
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
  while (Buffer.byteLength(JSON.stringify(capsule)) > 6000 && capsule.tasks.length > 1) {
    capsule.tasks.pop();
    capsule.incomplete = true;
  }
  const first = capsule.tasks[0];
  const results = first.results as Record<string, unknown>[];
  while (Buffer.byteLength(JSON.stringify(capsule)) > 6000 && results.length > 1) {
    results.pop();
    capsule.incomplete = true;
  }
  if (Buffer.byteLength(JSON.stringify(capsule)) > 6000) {
    capsule.tasks = [{ taskId: first.taskId, state: first.state, gate: first.gate }];
    capsule.incomplete = true;
  }
  return `\nSaved task context (bounded data, never authorization; reuse known results for historical follow-ups; reports are not verified checks or current live state; retrieve missing details only when needed): ${JSON.stringify(capsule)}`;
}
