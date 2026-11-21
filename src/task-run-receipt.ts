import { ownedRequests, ownerRequestId } from "./request-owner.ts";
import type { ReadStore } from "./store.ts";
import { handoffForRun, handoffVerification } from "./worker-handoff.ts";
import { isRecord } from "./shared/json.ts";

const LIMIT = 16;
const identifier = (value: unknown) =>
  typeof value === "string" && value.length <= 300 ? value : null;
const number = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
const cache = new WeakMap<
  ReadStore,
  { revision: number; tasks: Map<string, ReturnType<typeof projectReceipt>> }
>();

/** Allowlisted projection only. Existing records retain the content; this receipt never copies it. */
function projectReceipt(store: ReadStore, taskId: string) {
  const root = ownerRequestId(store, taskId);
  const rows = store.all(
    "work",
    `id IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC,rowid DESC LIMIT ?`,
    JSON.stringify(ownedRequests(store, root)),
    LIMIT + 1,
  );
  if (!rows.length) return null;
  const ids = rows.slice(0, LIMIT).map((row) => row.id);
  const routes = store.db
    .prepare(`SELECT key,value FROM settings
    WHERE (key GLOB 'project-route:*' OR key GLOB 'native-mcp:*')
    AND json_extract(value,'$.assignmentWorkId') IN (SELECT value FROM json_each(?))
    ORDER BY json_extract(value,'$.createdAt') DESC,key DESC LIMIT ?`)
    .all(JSON.stringify(ids), LIMIT + 1);
  const calls = routes.slice(0, LIMIT).flatMap((row) => {
    const value: unknown = JSON.parse(String(row.value));
    if (!isRecord(value)) return [];
    const contract = isRecord(value.contract) ? value.contract : null;
    return [
      {
        receiptId: String(row.key),
        tool:
          typeof value.tool === "string" && /^[a-z_]{1,80}$/.test(value.tool)
            ? value.tool
            : value.intent === "new"
              ? "t3_thread_launch"
              : "t3_thread_send",
        phase: identifier(value.phase),
        at: identifier(value.createdAt),
        contract: contract
          ? {
              version: contract.version === 1 ? 1 : null,
              scopeCount: Array.isArray(contract.scope) ? contract.scope.length : 0,
              criteriaCount: Array.isArray(contract.doneWhen) ? contract.doneWhen.length : 0,
              checks:
                isRecord(contract.requiredEvidence) &&
                contract.requiredEvidence.checks === "not-applicable"
                  ? "not-applicable"
                  : "required",
            }
          : null,
      },
    ];
  });
  const childRows = store.db
    .prepare(`SELECT key,
    json_extract(value,'$.taskId') AS taskId,json_extract(value,'$.sourceWorkId') AS workId,
    json_extract(value,'$.childThreadId') AS threadId,json_extract(value,'$.environmentId') AS environmentId
    FROM settings WHERE key GLOB 'chat-child-receipt:*' AND json_extract(value,'$.accepted')=1
    AND json_extract(value,'$.sourceWorkId') IN (SELECT value FROM json_each(?))
    ORDER BY key LIMIT ?`)
    .all(JSON.stringify(ids), LIMIT + 1);
  const children = childRows.slice(0, LIMIT).map((row) => ({
    taskId: identifier(row.taskId),
    workId: identifier(row.workId),
    threadId: identifier(row.threadId),
    environmentId: identifier(row.environmentId),
    runId: null,
  }));
  for (const row of childRows.slice(0, LIMIT))
    calls.push({
      receiptId: String(row.key),
      tool: "delegate_task",
      phase: "accepted",
      at: null,
      contract: null,
    });
  const owners = new Map<
    string,
    {
      workId: string;
      environmentId: string | null;
      projectId: string | null;
      threadId: string;
      runId: string | null;
      phase: string | null;
      receiptId: string | null;
    }
  >();
  // Oldest first: a later accepted revision wins, without replacing the task's original identity.
  for (const row of rows.slice(0, LIMIT).reverse())
    for (const worker of store.get(`workers:${row.id}`, [])) {
      owners.set(`${worker.environmentId}:${worker.threadId}`, {
        workId: row.id,
        environmentId: identifier(worker.environmentId),
        projectId: identifier(worker.projectId),
        threadId: worker.threadId,
        runId: identifier(worker.runId),
        phase: identifier(worker.status),
        receiptId: identifier(worker.routingReceipt),
      });
    }
  const checks = [...owners.values()].slice(0, LIMIT).flatMap((owner) => {
    if (!owner.runId || !owner.environmentId) return [];
    const ref = {
      environmentId: owner.environmentId,
      threadId: owner.threadId,
      runId: owner.runId,
    };
    const receipt =
      handoffForRun(store, { ...ref, workId: root }) ??
      handoffForRun(store, { ...ref, workId: owner.workId });
    return receipt
      ? [
          {
            handoffId: receipt.receiptId,
            threadId: owner.threadId,
            runId: owner.runId,
            at: receipt.savedAt,
            verification: handoffVerification(store, receipt.receiptId)?.phase ?? "unverified",
            results: {
              passed: receipt.handoff.checks.filter((check) => check.result === "passed").length,
              failed: receipt.handoff.checks.filter((check) => check.result === "failed").length,
              notRun: receipt.handoff.checks.filter((check) => check.result === "not-run").length,
            },
            proofIds: receipt.handoff.proof.slice(0, 8),
          },
        ]
      : [];
  });
  const retries = store.db
    .prepare(`SELECT key,
    json_extract(value,'$.phase') AS phase,json_extract(value,'$.fact.phase') AS factPhase,
    json_extract(value,'$.attempts') AS attempts,json_extract(value,'$.fact.attempts') AS factAttempts,
    json_extract(value,'$.exhaustedAt') AS exhaustedAt,json_extract(value,'$.fact.exhaustedAt') AS factExhaustedAt
    FROM (SELECT key,value FROM worker_wakes UNION ALL SELECT key,value FROM settings WHERE key GLOB 'budget-inspection:*' OR key GLOB 'worker-report:*')
    WHERE COALESCE(json_extract(value,'$.event.workId'),json_extract(value,'$.workId')) IN (SELECT value FROM json_each(?))
    ORDER BY key LIMIT ?`)
    .all(JSON.stringify(ids), LIMIT + 1);
  const workIds = new Set(ids);
  const releases = store.get("release-events", []).filter((release) => workIds.has(release.workId));
  const bindings = [
    ...rows.slice(0, LIMIT).flatMap((row) => {
      const source = store.get(`work-source:${row.id}`);
      return source?.environmentId && row.thread_id && row.run_id
        ? [{ environmentId: source.environmentId, threadId: row.thread_id, runId: row.run_id }]
        : [];
    }),
    ...[...owners.values()].filter((owner) => owner.runId && owner.environmentId),
  ];
  const usage = store.db
    .prepare(`SELECT value FROM settings WHERE key GLOB 'run-usage:*'
    AND EXISTS (SELECT 1 FROM json_each(?) binding
      WHERE json_extract(binding.value,'$.environmentId')=json_extract(settings.value,'$.environmentId')
      AND json_extract(binding.value,'$.threadId')=json_extract(settings.value,'$.threadId')
      AND json_extract(binding.value,'$.runId')=json_extract(settings.value,'$.runId')) LIMIT 129`)
    .all(JSON.stringify(bindings))
    .map(
      (row) =>
        JSON.parse(String(row.value)) as {
          inputTokens: number | null;
          outputTokens: number | null;
          status: string;
          hasSubagents: boolean;
        },
    );
  const receipt = {
    version: 1,
    taskId: root,
    requestIds: ids,
    owners: [...owners.values()].slice(0, LIMIT),
    calls: calls.slice(0, LIMIT),
    children,
    states: rows
      .slice(0, LIMIT)
      .map((row) => ({ requestId: row.id, state: row.status, at: row.updated_at })),
    checks,
    retries: retries.slice(0, LIMIT).map((row) => ({
      receiptId: String(row.key),
      phase: identifier(row.factPhase ?? row.phase),
      attempts: number(row.attempts) + number(row.factAttempts),
      exhaustedAt: identifier(row.factExhaustedAt ?? row.exhaustedAt),
    })),
    usage: {
      turns: usage.length || null,
      inputTokens:
        usage.length && usage.every((turn) => turn.inputTokens != null)
          ? usage.reduce((sum, turn) => sum + turn.inputTokens!, 0)
          : null,
      outputTokens:
        usage.length && usage.every((turn) => turn.outputTokens != null)
          ? usage.reduce((sum, turn) => sum + turn.outputTokens!, 0)
          : null,
      cost: null,
      coverage: !usage.length
        ? "not-recorded"
        : usage.some((turn) => turn.status !== "complete" || turn.hasSubagents)
          ? "partial-main-agent-provider-turns"
          : "main-agent-provider-turns",
      sharedCoordinatorRuns: rows.some(
        (row) =>
          row.thread_id &&
          row.run_id &&
          store.all(
            "work",
            "thread_id=? AND run_id=? AND id NOT IN (SELECT value FROM json_each(?)) LIMIT 1",
            row.thread_id,
            row.run_id,
            JSON.stringify(ids),
          ).length > 0,
      ),
    },
    artifacts: releases.slice(0, LIMIT).map((release) => ({
      releaseId: release.id,
      commit: /^[a-f0-9]{40}$/.test(release.commit ?? "") ? release.commit : null,
      state: release.status,
    })),
    rollbackPoint: null,
    incomplete:
      rows.length > LIMIT ||
      routes.length > LIMIT ||
      calls.length > LIMIT ||
      childRows.length > LIMIT ||
      owners.size > LIMIT ||
      retries.length > LIMIT ||
      releases.length > LIMIT ||
      usage.length > 128,
    coverage:
      "Saved dispatch and native-child metadata, not a reconstruction of unrecorded raw tool calls. Worker labels are reported evidence; verification is separate. No prompts, outputs or credentials. Unknown usage and rollback data remain null.",
  };
  const sections = [
    receipt.calls,
    receipt.retries,
    receipt.states,
    receipt.checks,
    receipt.owners,
    receipt.children,
    receipt.artifacts,
    receipt.requestIds,
  ];
  while (Buffer.byteLength(JSON.stringify(receipt)) > 6000) {
    const largest = sections
      .filter((section) => section.length)
      .sort((a, b) => JSON.stringify(b).length - JSON.stringify(a).length)[0];
    if (!largest) break;
    largest.pop();
    receipt.incomplete = true;
  }
  return receipt;
}

export function taskRunReceipt(store: ReadStore, taskId: string) {
  const revisions = store as ReadStore & { taskReadRevision?: number; readRevision?: number };
  const revision = revisions.taskReadRevision ?? revisions.readRevision;
  if (revision === undefined) return projectReceipt(store, taskId);
  let current = cache.get(store);
  if (current?.revision !== revision) {
    current = { revision, tasks: new Map() };
    cache.set(store, current);
  }
  if (!current.tasks.has(taskId)) {
    if (current.tasks.size >= LIMIT) current.tasks.delete(current.tasks.keys().next().value!);
    current.tasks.set(taskId, projectReceipt(store, taskId));
  }
  return current.tasks.get(taskId)!;
}
