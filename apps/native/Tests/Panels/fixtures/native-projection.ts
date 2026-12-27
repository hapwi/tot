import type { ChatProjection, ChatRun } from "../../../Panels/model/chat-contracts.ts";

const at = "2026-10-20T00:00:00Z";
/** Synthetic native RPC data with all fields from the pinned supported contract. */
export function nativeThread(
  id: string,
  overrides: Partial<ChatProjection["thread"]> = {},
): ChatProjection["thread"] {
  return {
    id,
    projectId: "project",
    title: "Fixture thread",
    createdBy: "user",
    creationSource: "web",
    providerInstanceId: "fixture-provider",
    modelSelection: { instanceId: "fixture-provider", model: "fixture-model" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    forkedFrom: null,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    deletedAt: null,
    ...overrides,
  };
}
export function nativeRun(
  id: string,
  threadId: string,
  status: ChatRun["status"],
  overrides: Partial<ChatRun> = {},
): ChatRun {
  return {
    id,
    threadId,
    status,
    ordinal: 1,
    providerInstanceId: "fixture-provider",
    modelSelection: { instanceId: "fixture-provider", model: "fixture-model" },
    providerThreadId: null,
    userMessageId: `user:${id}`,
    rootNodeId: null,
    activeAttemptId: null,
    requestedAt: at,
    startedAt: at,
    completedAt: status === "completed" ? at : null,
    checkpointId: null,
    contextHandoffId: null,
    ...overrides,
  };
}
export function nativeProjection(overrides: Partial<ChatProjection> = {}): ChatProjection {
  return {
    thread: nativeThread("thread"),
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: at,
    ...overrides,
  };
}

export function nativeProviderThread(
  id: string,
  overrides: Partial<ChatProjection["providerThreads"][number]> = {},
): ChatProjection["providerThreads"][number] {
  return {
    id,
    driver: "codex",
    providerInstanceId: "fixture-provider",
    providerSessionId: null,
    appThreadId: "thread",
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 1,
    handoffIds: [],
    forkedFrom: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

export function nativeMessage(
  id: string,
  overrides: Partial<ChatProjection["messages"][number]> = {},
): ChatProjection["messages"][number] {
  return {
    id,
    threadId: "thread",
    runId: null,
    nodeId: null,
    role: "user",
    text: "Fixture input",
    attachments: [],
    streaming: false,
    createdBy: "user",
    creationSource: "web",
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}
export function nativeAttempt(
  id: string,
  runId: string,
  overrides: Partial<ChatProjection["attempts"][number]> = {},
): ChatProjection["attempts"][number] {
  return {
    id,
    runId,
    attemptOrdinal: 1,
    rootNodeId: "root",
    providerInstanceId: "fixture-provider",
    providerThreadId: "provider-thread",
    providerTurnId: null,
    reason: "initial",
    status: "pending",
    startedAt: null,
    completedAt: null,
    ...overrides,
  };
}
