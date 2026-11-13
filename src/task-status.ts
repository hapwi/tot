import { controlScope } from "./chat/control-scope.ts";
import { createHash } from "node:crypto";
import type { CoordinatorBinding, SourceAuthority } from "./provider/coordinator-base.ts";
import type { ReadStore, Store } from "./store.ts";
import type { TotToolArguments } from "./shared/tool-contracts.ts";
import type { WorkSummaryItem, WorkSummaryState } from "../web/src/lib/api.ts";

const labels: Record<WorkSummaryState, string> = {
  "needs-input": "Waiting for you",
  working: "Working",
  checking: "Checking",
  queued: "Queued",
  "ready-to-test": "In review",
  blocked: "Blocked",
  failed: "Failed",
  partial: "In progress",
  held: "On hold",
  done: "Done",
  shipped: "Shipped",
  "budget-wait": "Waiting for budget reset",
};
export interface TaskStatusOverride {
  taskId: string;
  revision: number;
  state: WorkSummaryState | null;
  sourceWorkId: string;
  userWorkId: string;
  evidence: string;
  reason: string;
  recordedAt: string;
  requestId: string;
  fingerprint: string;
}
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Display status is user-owned metadata, never execution ownership or a completion receipt. */
export async function updateTaskStatus(
  store: Store,
  binding: CoordinatorBinding,
  input: TotToolArguments["tot_task_activity"],
  authority: SourceAuthority,
) {
  const key = `task-status:${input.taskId}` as const;
  const sourceId = binding.sourceWorkId ?? binding.workId;
  const validate = () => {
    const direct =
      input.taskId.startsWith("ordered:") &&
      store
        .get("ordered-work")
        ?.items.some((item) => `ordered:${item.id}` === input.taskId && !item.workId);
    const work = store.all("work", "id=?", input.taskId)[0];
    if (
      !direct &&
      (!work ||
        (store.get(`work-goal:${input.taskId}`) ?? input.taskId) !== input.taskId ||
        !(
          store.get(`task-identity:${input.taskId}`) ||
          store.get(`goal:${input.taskId}`) ||
          store.get(`workers:${input.taskId}`, []).length
        ))
    )
      throw new Error("Choose an existing canonical task from Tot's task UI.");
    const scope = controlScope(store, sourceId);
    const userId = input.userWorkId ?? sourceId;
    const user = store.all("work", "id=?", userId)[0];
    const receipt = store.get(`provider-input:${userId}`);
    const source = store.get(`work-source:${userId}`);
    const currentSource = store.get(`work-source:${sourceId}`);
    const parentId = scope?.parentSessionId ?? currentSource?.sessionId;
    const parentEpoch = scope?.parentEpoch ?? currentSource?.epoch;
    const parent = parentId && store.get(`chat-session:${parentId}`);
    if (
      (!scope && userId !== sourceId) ||
      (scope && !scope.workIds.includes(userId)) ||
      receipt?.kind !== "user" ||
      !receipt.nativeClient ||
      !(
        receipt.phase === "accepted" ||
        (scope && receipt.phase === "terminal" && receipt.status === "completed")
      ) ||
      source?.backend !== "tot-t3" ||
      source.sessionId !== parentId ||
      source.epoch !== parentEpoch ||
      !parent ||
      parent.epoch !== parentEpoch ||
      source.environmentId !== parent.environmentId ||
      source.threadId !== parent.threadId ||
      store.get(`stop:${userId}`) ||
      store.get(`stopped-run:${receipt.runId}`) ||
      typeof input.evidence !== "string" ||
      !input.evidence.trim() ||
      input.evidence.length > 2000 ||
      !user?.request.includes(input.evidence) ||
      typeof input.reason !== "string" ||
      !input.reason.trim() ||
      input.reason.length > 1000 ||
      !/^[\w-]{1,100}$/.test(input.requestId ?? "") ||
      !["override-status", "clear-status"].includes(input.action ?? "") ||
      (input.action === "override-status" && !Object.hasOwn(labels, input.status ?? ""))
    )
      throw new Error(
        "A task status override needs the exact genuine user instruction in this conversation or delegated private scope.",
      );
    return { userId, basis: hash([user.request, receipt, source, scope]) };
  };
  authority.assertCurrent();
  const user = validate();
  const fingerprint = hash([binding, input]);
  const prior = store.get(key);
  if (prior && prior.requestId === input.requestId) {
    if (prior.fingerprint !== fingerprint)
      throw new Error("This status request id has different content.");
    return prior;
  }
  if (input.revision !== (prior?.revision ?? 0))
    throw new Error(
      'Read the current override revision with tot_task_activity action:"read"; pass statusRevision as revision for this status change.',
    );
  await authority.verify();
  authority.assertCurrent();
  if (validate().basis !== user.basis || store.get(key)?.revision !== prior?.revision)
    throw new Error("The task or user instruction changed while recording its status.");
  const result: TaskStatusOverride = {
    taskId: input.taskId,
    revision: (prior?.revision ?? 0) + 1,
    state: input.action === "clear-status" ? null : input.status!,
    sourceWorkId: sourceId,
    userWorkId: user.userId,
    evidence: input.evidence!,
    reason: input.reason!.trim(),
    recordedAt: new Date().toISOString(),
    requestId: input.requestId!,
    fingerprint,
  };
  store.set(key, result);
  return result;
}

export function applyTaskStatus(store: Pick<ReadStore, "get" | "db">, item: WorkSummaryItem) {
  const override = store.get(`task-status:${item.id}`);
  if (!override?.state) return;
  // A status the user set describes the task as it was. Asking for more work on it afterwards makes
  // it stale, so the task shows what is actually happening instead.
  if (newerRequest(store, item.workIds, override.recordedAt)) return;
  item.observedStatus = {
    state: item.state,
    label: item.label,
    reason: item.reason,
    next: item.next,
  };
  item.state = override.state;
  item.label = labels[override.state];
  item.statusOverride = { reason: override.reason, recordedAt: override.recordedAt };
  item.blocked = ["blocked", "failed", "needs-input", "budget-wait"].includes(override.state);
  item.reason = override.reason;
  item.next = null;
  item.review = null;
  item.userAcceptedAt = null;
  item.updatedAt = override.recordedAt;
  item.finishedAt = ["done", "shipped"].includes(override.state) ? override.recordedAt : null;
  // isWorking, workers, receipts, holds and pending approvals retain their actual state.
}

function newerRequest(store: Pick<ReadStore, "db">, workIds: readonly string[], since: string) {
  if (!workIds.length) return false;
  const row = store.db
    .prepare(
      `SELECT 1 FROM work WHERE id IN (${workIds.map(() => "?").join(",")}) AND created_at > ? AND request != '' LIMIT 1`,
    )
    .get(...workIds, since);
  return Boolean(row);
}
