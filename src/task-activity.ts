import { createHash } from "node:crypto";
import { workById, coordinatorSource } from "./coordinator-source.ts";
import { taskRows, taskLifecycle } from "./task-lifecycle.ts";
import type { Store, ReadStore } from "./store.ts";
import type { T3 } from "./t3.ts";
import type { CoordinatorBinding } from "./provider/coordinator-base.ts";
import type { TotToolArguments } from "./shared/tool-contracts.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export interface TaskActivityReceipt {
  taskId: string;
  revision: number;
  state: "working" | "idle";
  sourceWorkId: string;
  runId: string;
  sourceBasis: string;
  targetBasis: string;
  evidence: string;
  reason: string;
  recordedAt: string;
}
function target(store: ReadStore, taskId: string) {
  if (taskId.startsWith("ordered:")) {
    const item = store.get("ordered-work")?.items.find((item) => `ordered:${item.id}` === taskId);
    if (!item || item.workId) throw new Error("Select the existing canonical task.");
    return { basis: hash(item), held: item.gate !== "continue", finished: false };
  }
  const work = workById(store, taskId);
  if (
    !work ||
    (store.get(`work-goal:${taskId}`) ?? taskId) !== taskId ||
    (!store.get(`task-identity:${taskId}`) && !store.get(`goal:${taskId}`))
  )
    throw new Error("Select the existing canonical task.");
  const rows = taskRows(store, taskId);
  const gates = (store.get("ordered-work")?.items ?? []).filter((item) =>
    rows.some((row) => row.id === item.workId),
  );
  return {
    basis: hash([
      rows.map((row) => [row.id, store.get(`workers:${row.id}`), store.get(`stop:${row.id}`)]),
      gates,
    ]),
    held:
      rows.some((row) => store.get(`stop:${row.id}`)) ||
      gates.some((item) => item.gate !== "continue"),
    finished: ["done", "shipped", "superseded"].includes(
      taskLifecycle(store, taskId)?.status ?? "",
    ),
  };
}
export function taskActivity(store: ReadStore, taskId: string) {
  const receipt = store.get(`task-activity:${taskId}`);
  if (!receipt || receipt.state !== "working") return null;
  try {
    const scope = target(store, taskId),
      source = workById(store, receipt.sourceWorkId);
    const binding = store.get(`work-source:${receipt.sourceWorkId}`);
    const input = store.get(`provider-input:${receipt.sourceWorkId}`);
    const session = binding?.sessionId ? store.get(`chat-session:${binding.sessionId}`) : null;
    if (
      scope.held ||
      scope.finished ||
      scope.basis !== receipt.targetBasis ||
      !source ||
      source.run_id !== receipt.runId ||
      !["running", "waiting"].includes(source.status) ||
      store.get(`stop:${source.id}`) ||
      store.get(`stopped-run:${receipt.runId}`) ||
      hash(binding) !== receipt.sourceBasis ||
      binding?.backend !== "tot-t3" ||
      input?.phase !== "accepted" ||
      input.runId !== receipt.runId ||
      store.get("chat-current-session") !== binding.sessionId ||
      session?.state !== "running" ||
      session.activeRunId !== receipt.runId ||
      session.nativeChildGate ||
      session.epoch !== binding.epoch ||
      session.threadId !== binding.threadId ||
      session.environmentId !== binding.environmentId
    )
      return null;
    return receipt;
  } catch {
    return null;
  }
}
export async function updateTaskActivity(
  store: Store,
  t3: T3,
  binding: CoordinatorBinding,
  input: TotToolArguments["tot_task_activity"],
) {
  const scope = target(store, input.taskId);
  const current = store.get(`task-activity:${input.taskId}`);
  if (!input.action)
    return {
      taskId: input.taskId,
      revision: current?.revision ?? 0,
      activity: taskActivity(store, input.taskId),
      title: store.get(`task-title:${input.taskId}`),
    };
  const sourceWorkId = binding.sourceWorkId ?? binding.workId;
  const source = workById(store, sourceWorkId);
  if (
    !source ||
    store.get(`work-kind:${sourceWorkId}`)?.endsWith("control") ||
    typeof input.evidence !== "string" ||
    !input.evidence.trim() ||
    input.evidence.length > 2000 ||
    !source.request.includes(input.evidence) ||
    typeof input.reason !== "string" ||
    !input.reason.trim() ||
    input.reason.length > 1000 ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(input.requestId ?? "")
  )
    throw new Error(
      "Task activity needs exact current user evidence and a bounded reason and request id.",
    );
  const fingerprint = hash([input, binding]),
    key = `task-activity-command:${input.requestId}` as const;
  const prior = store.get<{ fingerprint: string; receipt: TaskActivityReceipt }>(key);
  if (prior) {
    if (prior.fingerprint !== fingerprint)
      throw new Error("This task request id has different content.");
    return prior.receipt;
  }
  const authority = coordinatorSource(store, t3, { ...binding, workId: sourceWorkId });
  await authority.verify();
  authority.assertCurrent();
  if (
    scope.basis !== target(store, input.taskId).basis ||
    input.revision !== (store.get(`task-activity:${input.taskId}`)?.revision ?? 0)
  )
    throw new Error("The task changed. Read its current revision first.");
  if (input.action === "working" && (scope.held || scope.finished))
    throw new Error("Holds, stops and completed scope cannot become active.");
  if (!["working", "idle", "rename"].includes(input.action))
    throw new Error("Unknown task activity action.");
  if (
    input.action === "rename" &&
    (typeof input.title !== "string" ||
      !input.title.trim() ||
      input.title.length > 100 ||
      /[\r\n]/.test(input.title))
  )
    throw new Error("Use a concise single-line outcome title.");
  const receipt: TaskActivityReceipt = {
    taskId: input.taskId,
    revision: (current?.revision ?? 0) + 1,
    state:
      input.action === "rename"
        ? current?.sourceWorkId === sourceWorkId && taskActivity(store, input.taskId)
          ? "working"
          : "idle"
        : input.action,
    sourceWorkId,
    runId: binding.coordinatorRunId,
    sourceBasis: hash(store.get(`work-source:${sourceWorkId}`)),
    targetBasis: scope.basis,
    evidence: input.evidence,
    reason: input.reason,
    recordedAt: new Date().toISOString(),
  };
  store.transaction(() => {
    if (input.action === "rename")
      store.set(`task-title:${input.taskId}`, {
        title: input.title!.trim(),
        previous:
          store.get(`task-title:${input.taskId}`)?.title ??
          store.get(`task-identity:${input.taskId}`)?.title,
        receipt,
      });
    store.set(`task-activity:${input.taskId}`, receipt);
    store.set(key, { fingerprint, receipt });
  });
  return receipt;
}
