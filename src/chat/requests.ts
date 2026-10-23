import type { Store } from "../store.ts";
import type { ChatProviderSession } from "../shared/settings.ts";
import { continuationGate } from "../autonomous-coordination.ts";

export interface RetainedRequest {
  workId: string;
  sessionId: string;
  epoch: string;
  threadId: string;
  runId: string;
  retained: boolean;
  status: "pending" | "addressed" | "blocked" | "cancelled";
  reason: string | null;
  revision: number;
}
export interface RequestReview {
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
    "Retain unfinished genuine user requests independently of model turns. Read when messages overlap or earlier work is unfinished, not for ordinary chat. retain records a promise before starting work. focus selects one pending request as the owner of subsequent tools; after accepted background delegation, leave it pending and focus the next request. read includes retained child task IDs; do not launch duplicates after context loss. addressed requires a concrete answer/result, never a promise, and does not complete worker tasks, shipments or approvals. blocked retains the next step without automatic retry. cancelled and resume require exact words from the current user; resume only reopens a blocked intake request and preserves all task gates. Each update needs the revision returned by read. New messages never cancel older requests. This creates no threads or assignments.",
  inputSchema: {
    type: "object",
    properties: {
      action: { enum: ["read", "retain", "focus", "addressed", "blocked", "cancelled", "resume"] },
      workId: { type: "string" },
      revision: { type: "integer", minimum: 0 },
      reason: { type: "string" },
      evidence: { type: "string" },
      offset: { type: "integer", minimum: 0 },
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
  const group = requests(store, session).filter((row) => row.runId === runId);
  if (group.length < 2) return;
  for (const row of group)
    if (!row.retained)
      store.set(`chat-retained-request:${row.workId}`, {
        ...row,
        retained: true,
        ...(row.status === "addressed" && row.reason === "Single-message response ended."
          ? { status: "pending" as const, reason: null }
          : {}),
        revision: row.revision + 1,
      });
}

/** An accepted child is unfinished work even if its parent turn ends with one message. */
export function retainDelegatedRequest(store: Store, session: ChatProviderSession, workId: string) {
  const row = store.get(`chat-retained-request:${workId}`);
  if (
    !row ||
    row.retained ||
    row.status !== "pending" ||
    row.sessionId !== session.id ||
    row.epoch !== session.epoch ||
    row.threadId !== session.threadId
  )
    return;
  store.set(`chat-retained-request:${workId}`, {
    ...row,
    retained: true,
    revision: row.revision + 1,
    reason: "Background work accepted; awaiting its result.",
  });
}

export function requestGate(store: Store, session: ChatProviderSession, row: RetainedRequest) {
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

function pendingChildren(store: Store, session: ChatProviderSession, workId: string) {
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

export function settleRequests(
  store: Store,
  session: ChatProviderSession,
  runId: string,
  status: string,
  newUserTurn = false,
) {
  const group = requests(store, session).filter((row) => row.runId === runId);
  for (const row of group) {
    const workers = store.get(`workers:${row.workId}`, []),
      outcome = store.get(`provider-outcome:${row.workId}`);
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
      continue;
    }
    if (!row.retained && row.status === "pending" && status === "completed")
      store.set(`chat-retained-request:${row.workId}`, {
        ...row,
        status: "addressed",
        reason: "Single-message response ended.",
        revision: row.revision + 1,
      });
  }
  if (status !== "completed") return;
  // A fresh genuine user turn gives unfinished requests one new continuation opportunity.
  // Replayed terminal events and internal-only turns cannot generate a self-sustaining loop.
  const carryPending = newUserTurn && group.length > 0;
  const workIds = requests(store, session)
    .filter((row) => row.runId === runId || carryPending)
    .filter(
      (row) =>
        row.retained && row.status === "pending" && !pendingChildren(store, session, row.workId),
    )
    .map((row) => row.workId);
  const key = `chat-request-review:${session.id}:${runId}` as const;
  if (workIds.length && !store.get(key))
    store.set(key, {
      sessionId: session.id,
      epoch: session.epoch,
      runId,
      workIds,
      phase: "pending",
    });
}

export function retainedStatus(store: Store, workId: string, runStatus: string) {
  const row = store.get(`chat-retained-request:${workId}`);
  return runStatus === "completed" && row?.retained && row.status !== "addressed"
    ? row.status === "cancelled"
      ? "cancelled"
      : "awaiting_request_review"
    : runStatus;
}
