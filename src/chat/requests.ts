import { REQUEST_LIFECYCLE_ACTIONS, requestCommandProperties } from "../request-command-schema.ts";
import { ownerRequestId, requestProgress } from "../request-owner.ts";
import { createHash } from "node:crypto";
import { taskLifecycle } from "../task-lifecycle.ts";
import type { ReadStore } from "../store.ts";
import type { Store } from "../store.ts";
import type { ChatProviderSession } from "../shared/settings.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import {
  taskHasLiveWorker,
  taskRows,
  userTaskAcceptance,
  userTaskDismissal,
} from "../task-acceptance.ts";
import { toldTaskStatus } from "../task-settlement.ts";

export interface RetainedRequest {
  workId: string;
  sessionId: string;
  epoch: string;
  threadId: string;
  runId: string;
  retained: boolean;
  retention?: "explicit" | "delegated" | "task";
  waitingForCheckout?: { blockingWorkId: string; briefId: string };
  deliveryMessageId?: string;
  pendingWorkerDelivery?: { threadId: string };
  status: "pending" | "addressed" | "blocked" | "cancelled";
  reason: string | null;
  revision: number;
}
export interface RequestReview {
  revision?: number;
  retryAt?: number;
  sessionId: string;
  epoch: string;
  runId: string;
  workIds: string[];
  phase: "pending" | "dispatching" | "sent" | "failed";
  error?: string;
}
export const requestTool = {
  name: "tot_requests",
  description:
    "Retain unfinished genuine user requests independently of model turns. Current tools already bind their request; accepted child dispatch retains it automatically. Omit workId and revision to update that exact bound request. Read/focus only to switch owners or recover unfinished work, not before ordinary chat or current-request dispatch. Explicit revisions are checked; switching to another request requires its current revision. focus does not resume blocked work: when the current user resolves a blocker, use resume with their exact words and a next step, then focus the returned revision. A verified task wake or completion may reconcile only its original requests. read includes retained child task IDs, background reconciliation results and the original reply for blocked follow-ups. Queued/running reconciliation keeps its request pending; never poll it or retry its action. For a stale blocked request or an unaccepted follow-up whose outcome was delivered directly or in later work, use addressed with reason explaining how the entire request was met and evidence quoting the matching delivered assistant result in this conversation. A merged implementation satisfies a code-delivery request. Additional checks apply when requested or required. addressed needs a concrete delivered result and never completes worker tasks, assessment, shipments or approvals. blocked retains its next step. cancelled/resume need the current user's exact words and preserve all task gates. New messages never cancel older requests. order reads the ordered follow-through plan (offset, or workId for one item) or changes one item's gate with workId/gate/version and exact current user evidence; items replaces the plan only after paging every item, keeping each ID and cancelling rather than deleting; continue is authorized, check/stopped ask once, deferred stays held, and a shipment needs a verified receipt. Lifecycle actions need a stable commandId, the current user's exact words as evidence and a reason: close-out only on an explicit request to close selected work and delete its history (removes its records and idle exclusively owned native threads; rejects active work, holds, stops, questions, shared threads and unfinished cleanup; transcripts and event journals remain, so say so); supersede transfers remaining contributions to accepted owners; assign-cleanup keeps release cleanup with its accepted owner; bind-hold binds an existing deferred item without resuming it; authorize-resume verifies a usage-limited provider/run (threadId, runId, providerInstanceId) and queues its continuation only without holds or stops.",
  inputSchema: {
    type: "object",
    properties: {
      action: {
        enum: [
          "read",
          "retain",
          "focus",
          "addressed",
          "blocked",
          "cancelled",
          "resume",
          "order",
          ...REQUEST_LIFECYCLE_ACTIONS,
        ],
      },
      workId: { type: "string" },
      revision: { type: "integer", minimum: 0 },
      reason: {
        type: "string",
        description:
          "Concrete delivered result or unfinished next step, 1–2000 characters. Required for state updates; addressed also accepts evidence.",
      },
      evidence: {
        type: "string",
        description:
          "Exact current user words for cancelled/resume. For addressed, quote the matching result from a final assistant message when reconciling an older blocker or failed handoff.",
      },
      offset: { type: "integer", minimum: 0 },
      ...requestCommandProperties,
    },
    required: ["action"],
    additionalProperties: false,
  },
};

export function requests(store: Store, session: ChatProviderSession) {
  return store.db
    .prepare("SELECT value FROM settings WHERE key LIKE 'chat-retained-request:%' ORDER BY rowid")
    .all()
    .map((row) => JSON.parse(String(row.value)) as RetainedRequest)
    .filter(
      (row) =>
        row.sessionId === session.id &&
        row.epoch === session.epoch &&
        row.threadId === session.threadId,
    );
}

/** Keep attempted user steering durable until the exact worker accepts it. */
export function retainWorkerDelivery(
  store: Store,
  session: ChatProviderSession,
  workId: string,
  runId: string,
  threadId: string,
) {
  const row = store.get(`chat-retained-request:${workId}`);
  const input = store.get(`provider-input:${workId}`);
  if (
    !row ||
    row.status !== "pending" ||
    row.runId !== runId ||
    row.sessionId !== session.id ||
    row.epoch !== session.epoch ||
    row.threadId !== session.threadId ||
    !input?.nativeClient ||
    input.kind !== "user" ||
    input.runId !== runId ||
    requestGate(store, session, row)
  )
    return;
  if (row.pendingWorkerDelivery?.threadId === threadId) return;
  store.transaction(() => {
    store.set(`chat-retained-request:${workId}`, {
      ...row,
      retained: true,
      retention: "explicit",
      pendingWorkerDelivery: { threadId },
      revision: row.revision + 1,
      reason:
        "The worker has not yet accepted this follow-up. Reconcile its exact owner and dispatch receipt, then deliver the pending instruction without duplicating uncertain sends.",
    });
    const focus = store.get(`chat-request-focus:${workId}`);
    if (focus?.workId === workId && focus.revision === row.revision)
      store.set(`chat-request-focus:${workId}`, { ...focus, revision: row.revision + 1 });
  });
}

/** The accepted run's acting-for binding is recorded by the dispatcher in the same transaction. */
export function acceptWorkerDelivery(store: Store, workId: string, threadId: string) {
  const row = store.get(`chat-retained-request:${workId}`);
  if (!row || row.pendingWorkerDelivery?.threadId !== threadId) return;
  const { pendingWorkerDelivery: _, ...rest } = row;
  store.transaction(() => {
    store.set(`chat-retained-request:${workId}`, {
      ...rest,
      revision: row.revision + 1,
      reason: "Worker follow-up accepted; awaiting its result.",
    });
    const focus = store.get(`chat-request-focus:${workId}`);
    if (focus?.workId === workId && focus.revision === row.revision)
      store.set(`chat-request-focus:${workId}`, { ...focus, revision: row.revision + 1 });
  });
}

// Only newly observed, nonterminal native inputs enroll. Replaying terminal history never rearms it.
export function observeRequest(
  store: Store,
  session: ChatProviderSession,
  workId: string,
  runId: string,
) {
  const key = `chat-retained-request:${workId}` as const;
  if (store.get(key)) return;
  store.set(key, {
    workId,
    sessionId: session.id,
    epoch: session.epoch,
    threadId: session.threadId,
    runId,
    retained: false,
    status: "pending",
    reason: null,
    revision: 0,
  });
  // Native steering keeps messages in one turn. Overlap alone is not accepted background work.
}

/** An accepted child is unfinished work even if its parent turn ends with one message. */
export function retainDelegatedRequest(store: Store, session: ChatProviderSession, workId: string) {
  const row = store.get(`chat-retained-request:${workId}`);
  if (
    !row ||
    (row.retained && (row.retention || row.reason)) ||
    row.status !== "pending" ||
    row.sessionId !== session.id ||
    row.epoch !== session.epoch ||
    row.threadId !== session.threadId
  )
    return;
  store.set(`chat-retained-request:${workId}`, {
    ...row,
    retained: true,
    retention: "delegated",
    revision: row.revision + 1,
    reason: "Background work accepted; awaiting its result.",
  });
}

export function requestGate(store: ReadStore, session: ChatProviderSession, row: RetainedRequest) {
  if (store.get(`task-closed:${row.workId}`)) return "The task was removed.";
  const source = store.get(`work-source:${row.workId}`);
  if (
    row.sessionId !== session.id ||
    row.epoch !== session.epoch ||
    row.threadId !== session.threadId ||
    source?.sessionId !== session.id ||
    source.epoch !== session.epoch ||
    source.environmentId !== session.environmentId ||
    source.threadId !== session.threadId
  )
    return "The original request belongs to another conversation or session.";
  return (
    continuationGate(store, row.workId) ||
    (store.get(`stopped-run:${row.runId}`) ? "The original turn was stopped." : null)
  );
}

/** The user's quoted words explicitly cover every task, as in "Reconcile all the tasks". */
export const coversAllTasks = (text: string) =>
  /^\s*(?:(?:please|(?:can|could|would|will) you|i (?:need|want) you to)\s+)*(?:reconcile|(?:clean|tidy) up)\s+(?:everything|(?:(?:the|my|our)\s+)?(?:tasks|task list|tasks bar)|(?:(?:status|statuses)\s+(?:for|of)\s+)?(?:all|every|each)\b(?:\s+(?:of|the|my|our|these|those|open|current|remaining|visible))*\s+(?:tasks?|todos?|requests?))\b/i.test(
    text,
  ) && !/\b(?:don['’]?t|do not|never)\s+(?:reconcile|clean up|tidy up)\b/i.test(text);

/**
 * The genuine user request that a child-result or request-check turn continues. The turn itself
 * grants nothing; it may act only under that request's exact words while it stays pending, retained
 * and ungated in this conversation.
 */
export function continuedUserRequest(
  store: ReadStore,
  session: ChatProviderSession | null,
  sourceWorkId: string,
) {
  if (!session) return null;
  const kind = store.get(`work-kind:${sourceWorkId}`);
  const control = kind === "request-control" && store.get(`chat-request-control:${sourceWorkId}`);
  const reviewed = control
    ? (store.get(`chat-request-review:${session.id}:${control}`)?.workIds ?? [])
    : [];
  const originId =
    kind === "native-child-result"
      ? store.get(`chat-native-completion:${sourceWorkId}`)?.sourceWorkId
      : kind === "request-control"
        ? (store.get(`chat-request-focus:${sourceWorkId}`)?.workId ??
          (reviewed.length === 1 ? reviewed[0] : undefined))
        : undefined;
  if (!originId) return null;
  const input = store.get(`provider-input:${originId}`);
  const row = store.get(`chat-retained-request:${originId}`);
  if (
    input?.kind !== "user" ||
    !input.nativeClient ||
    store.get(`work-kind:${originId}`)?.endsWith("control") ||
    !row?.retained ||
    row.status !== "pending" ||
    store.get(`stop:${originId}`) ||
    requestGate(store, session, row)
  )
    return null;
  return originId;
}

/** Include the original turn's reply when Tot revisits an unresolved request. */
export function originalRequestReply(
  store: Store,
  session: ChatProviderSession,
  row: RetainedRequest,
) {
  if (row.status !== "blocked" && !row.pendingWorkerDelivery) return;
  const result = store
    .statement(`
    SELECT m.text FROM messages m
    JOIN work w ON w.id = m.work_id
    JOIN settings s ON s.key = 'message-source:' || m.id
    WHERE w.run_id = ? AND m.role = 'assistant' AND length(trim(m.text)) > 0
      AND json_extract(s.value,'$.runId') = ? AND json_extract(s.value,'$.streaming') = 0
      AND json_extract(s.value,'$.sessionId') = ? AND json_extract(s.value,'$.environmentId') = ?
      AND json_extract(s.value,'$.threadId') = ?
    ORDER BY m.created_at DESC LIMIT 1
  `)
    .get(row.runId, row.runId, session.id, session.environmentId, session.threadId);
  return typeof result?.text === "string" ? result.text.slice(0, 1500) : undefined;
}

/** Tot assesses scope; this lookup ties its reconciliation to a result actually delivered in this conversation. */
export function deliveredRequestMessage(
  store: Store,
  session: ChatProviderSession,
  workId: string,
  evidence: unknown,
) {
  if (typeof evidence !== "string" || !evidence.trim() || evidence.length > 2000) return;
  return store
    .statement(`
    SELECT m.id FROM messages m
    JOIN settings s ON s.key = 'message-source:' || m.id
    JOIN work w ON w.id = ?
    WHERE m.role = 'assistant' AND m.created_at >= w.created_at
      AND json_extract(s.value,'$.sessionId') = ? AND json_extract(s.value,'$.environmentId') = ?
      AND json_extract(s.value,'$.threadId') = ? AND json_extract(s.value,'$.streaming') = 0
      AND instr(m.text, ?) > 0 ORDER BY m.created_at DESC LIMIT 1
  `)
    .get(workId, session.id, session.environmentId, session.threadId, evidence.trim())?.id as
    | string
    | undefined;
}

export function requestReconciliations(store: Store, workId: string) {
  return store.db
    .prepare(
      "SELECT key,value FROM settings WHERE key GLOB 'task-lifecycle-command:*' AND json_extract(value,'$.receipt.authority.workId')=? ORDER BY rowid DESC LIMIT 21",
    )
    .all(workId)
    .map((row) => {
      // This row is JSON-encoded by the private store; malformed saved data must fail through the caller boundary.
      // react-doctor-disable-next-line react-doctor/no-unsafe-json-parse
      const { receipt } = JSON.parse(String(row.value));
      return {
        requestId: String(row.key).slice("task-lifecycle-command:".length),
        workId: receipt.workId,
        status: receipt.status,
        reason: receipt.reason,
      };
    });
}
export function pendingReconciliation(store: Store, workId: string) {
  return !!store.db
    .prepare(
      "SELECT 1 FROM settings WHERE key GLOB 'task-lifecycle-command:*' AND json_extract(value,'$.receipt.authority.workId')=? AND json_extract(value,'$.receipt.status') IN ('queued','running') LIMIT 1",
    )
    .get(workId);
}
export function pendingChildren(store: Store, session: ChatProviderSession, workId: string) {
  const wait = store.get(`chat-retained-request:${workId}`)?.waitingForCheckout;
  if (
    wait &&
    taskHasLiveWorker(store, ownerRequestId(store, wait.blockingWorkId))
  )
    return true;
  if (pendingReconciliation(store, workId)) return true;
  const taskId = ownerRequestId(store, workId);
  if (
    [
      ...store.get(`workers:${workId}`, []),
      ...(taskId !== workId ? store.get(`workers:${taskId}`, []) : []),
    ].some((worker) =>
      [
        "preparing",
        "queued",
        "starting",
        "running",
        "waiting",
        "unverified",
        "recovering",
      ].includes(worker.status ?? ""),
    )
  )
    return true;
  const receipts = store.db
    .prepare(
      "SELECT value FROM settings WHERE key LIKE 'chat-child-receipt:%' AND json_extract(value, '$.sourceWorkId')=? AND json_extract(value, '$.sessionId')=? AND json_extract(value, '$.environmentId')=? AND json_extract(value, '$.threadId')=?",
    )
    .all(workId, session.id, session.environmentId, session.threadId);
  return receipts.some((row) => {
    const receipt = JSON.parse(String(row.value));
    const child = store.get<{ status: string }>(
      `chat-native-child:${session.id}:${receipt.taskId}`,
    );
    const status = child?.status ?? receipt.result?.structuredContent?.status;
    return (
      receipt.projectionResult === undefined &&
      !["completed", "failed", "interrupted", "cancelled"].includes(status)
    );
  });
}

/** Durable work needs follow-through; chat intake does not need a second model to prove its reply. */
function acceptedRequestWork(store: Store, session: ChatProviderSession, row: RetainedRequest) {
  if (row.retention || (row.retained && row.reason?.trim())) return true;
  const taskId = ownerRequestId(store, row.workId);
  if (
    store.get(`workers:${row.workId}`, []).length ||
    store.get(`workers:${taskId}`, []).length ||
    requestProgress(store, taskId) ||
    store.get(`task-identity:${taskId}`) ||
    pendingReconciliation(store, row.workId)
  )
    return true;
  if (
    store
      .get("ordered-work")
      ?.items.some((item) => item.workId === row.workId || item.workId === taskId)
  )
    return true;
  // A terminal child still belongs to its parent until its result has been handled.
  return Boolean(
    store.db
      .prepare(
        "SELECT 1 FROM settings WHERE key GLOB 'chat-child-receipt:*' AND json_extract(value,'$.sourceWorkId')=? AND json_extract(value,'$.sessionId')=? AND json_extract(value,'$.environmentId')=? AND json_extract(value,'$.threadId')=? LIMIT 1",
      )
      .get(row.workId, session.id, session.environmentId, session.threadId),
  );
}

function finishConversationInput(store: Store, row: RetainedRequest) {
  store.set(`chat-retained-request:${row.workId}`, {
    ...row,
    retained: false,
    status: "addressed",
    reason: "Conversation response ended.",
    revision: row.revision + 1,
  });
  releaseAddressedWork(store, row.workId);
}
/** An addressed request no longer awaits review; its row must not keep showing it does. */
function releaseAddressedWork(store: Store, workId: string) {
  const work = store.all("work", "id=?", workId)[0];
  if (work?.status === "awaiting_request_review")
    store.put("work", { ...work, status: "completed" });
}

export function settleRequests(
  store: Store,
  session: ChatProviderSession,
  runId: string,
  status: string,
  newUserTurn = false,
  workerResultDelivered = false,
) {
  const group = requests(store, session).filter((row) => row.runId === runId);
  for (let row of group) {
    if (status !== "completed") continue;
    const accepted = acceptedRequestWork(store, session, row);
    if (row.status === "pending" && accepted && !row.retained) {
      row = { ...row, retained: true, retention: "task", revision: row.revision + 1 };
      store.set(`chat-retained-request:${row.workId}`, row);
    }
    if (row.pendingWorkerDelivery) continue;
    const workers = store.get(`workers:${row.workId}`, []),
      outcome = store.get(`provider-outcome:${row.workId}`);
    const acceptance = userTaskAcceptance(
      store,
      ownerRequestId(store, row.workId),
    );
    if (row.status === "pending" && acceptance) {
      store.set(`chat-retained-request:${row.workId}`, {
        ...row,
        status: "addressed",
        reason: acceptance.reason,
        revision: row.revision + 1,
      });
      releaseAddressedWork(store, row.workId);
      continue;
    }
    if (
      status === "completed" &&
      row.status === "pending" &&
      workers.length &&
      outcome?.status === "completed" &&
      outcome.source?.runId === runId &&
      workers.every((worker) =>
        ["completed", "failed", "interrupted", "cancelled"].includes(worker.status),
      )
    ) {
      store.set(`chat-retained-request:${row.workId}`, {
        ...row,
        status: "addressed",
        reason: outcome.evidence.slice(0, 2000),
        revision: row.revision + 1,
      });
      releaseAddressedWork(store, row.workId);
      continue;
    }
    if (!accepted && row.status === "pending") {
      // Also retire legacy implicit-overlap intake, without touching task/worker evidence.
      finishConversationInput(store, row);
    }
  }
  if (status !== "completed") return;
  // A fresh genuine user turn gives unfinished requests one new continuation opportunity.
  // Replayed terminal events and internal-only turns cannot generate a self-sustaining loop.
  // A verified worker-result turn can unblock a separately retained next step. Queue one
  // request check in that step's own scope; the result notification never gains its authority.
  const carryPending = (newUserTurn && group.length > 0) || workerResultDelivered;
  const pending = requests(store, session)
    .filter((row) => row.runId === runId || carryPending)
    .filter((row) => {
      if (!row.retained || row.status !== "pending") return false;
      // An older stopped, held or foreign request cannot be continued by a check, so carrying it
      // never wakes one. This run's own rows are still settling and are gated at dispatch.
      if (row.runId !== runId && requestGate(store, session, row)) return false;
      // A later chat turn must not re-arm implicit intake left behind by an older build.
      if (
        !acceptedRequestWork(store, session, row) &&
        store.get(`chat-run:${session.id}:${row.runId}`)?.status === "completed"
      ) {
        finishConversationInput(store, row);
        return false;
      }
      return true;
    });
  // Do not wake solely to wait on children. When another request needs a check,
  // keep the original pending owners in scope as their children may finish meanwhile.
  if (!pending.some((row) => !pendingChildren(store, session, row.workId))) return;
  const key = `chat-request-review:${session.id}:${runId}` as const;
  if (pending.length && !store.get(key))
    store.set(key, {
      sessionId: session.id,
      epoch: session.epoch,
      runId,
      workIds: pending.map((row) => row.workId),
      phase: "pending",
    });
}

/** Settle verified outcomes and queue one assessment per distinct set of delivered worker results. */
export function settleFinishedTaskRequests(store: Store) {
  const pending = store.db
    .prepare(
      "SELECT value FROM settings WHERE key GLOB 'chat-retained-request:*' AND json_extract(value,'$.status') IN ('pending','blocked') AND json_extract(value,'$.retained')",
    )
    .all()
    .map((row) => JSON.parse(String(row.value)) as RetainedRequest);
  // Decide from one read generation, then write once: interleaved writes would rebuild task reads per request.
  const finished = pending.flatMap((row) => {
    const taskId = ownerRequestId(store, row.workId);
    const receipt = userTaskDismissal(store, taskId) ?? userTaskAcceptance(store, taskId);
    if (receipt) return [{ row, reason: `Task closed by the user: ${receipt.reason}` }];
    // A task's completion cannot answer an additional instruction the worker never received.
    // Tot can address that follow-up separately when its requested result has been delivered.
    if (row.pendingWorkerDelivery) return [];
    const lifecycle = taskLifecycle(store, taskId);
    if (
      lifecycle &&
      ["done", "shipped", "superseded"].includes(lifecycle.status) &&
      !taskHasLiveWorker(store, taskId) &&
      !continuationGate(store, row.workId) &&
      !pendingReconciliation(store, row.workId) &&
      !store.get(`stopped-run:${row.runId}`)
    )
      return [{ row, reason: lifecycle.reason }];
    const ran = taskRows(store, taskId).filter(
      (work) => store.get(`workers:${work.id}`, []).length,
    );
    if (
      !ran.length ||
      taskHasLiveWorker(store, taskId) ||
      !ran.every((work) => toldTaskStatus(store, work.id))
    )
      return [];
    // A blocked request may have acquired a verified result since it was blocked.
    // Only pending requests should schedule new work.
    if (
      row.status === "blocked" ||
      continuationGate(store, row.workId) ||
      pendingReconciliation(store, row.workId)
    )
      return [];
    const runs = ran
      .flatMap((work) =>
        store
          .get(`workers:${work.id}`, [])
          .map((worker) => JSON.stringify([worker.environmentId, worker.threadId, worker.runId])),
      )
      .sort();
    const basis = createHash("sha256")
      .update(JSON.stringify([row.epoch, row.workId, runs]))
      .digest("hex");
    const runId = `task-result-${basis}`;
    const key = `chat-request-review:${row.sessionId}:${runId}` as const;
    if (!store.get(key))
      store.set(key, {
        sessionId: row.sessionId,
        epoch: row.epoch,
        runId,
        workIds: [row.workId],
        phase: "pending",
      });
    return [];
  });
  if (finished.length)
    store.transaction(() => {
      for (const { row, reason } of finished) {
        const { pendingWorkerDelivery: _, ...resolved } = row;
        store.set(`chat-retained-request:${row.workId}`, {
          ...resolved,
          status: "addressed",
          reason: reason.slice(0, 2000),
          revision: row.revision + 1,
        });
        releaseAddressedWork(store, row.workId);
      }
    });
  return finished.length;
}

export function retainedStatus(store: Store, workId: string, runStatus: string) {
  const row = store.get(`chat-retained-request:${workId}`);
  return runStatus === "completed" && row?.retained && row.status !== "addressed"
    ? row.status === "cancelled"
      ? "cancelled"
      : "awaiting_request_review"
    : runStatus;
}
