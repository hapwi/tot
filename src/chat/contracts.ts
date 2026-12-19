import type { ChatMethods } from "../shared/chat-contracts.ts";
import { isRecord } from "../shared/json.ts";

export type ChatProjection = ChatMethods["orchestration.getThreadProjection"]["output"];
export type ChatThread = ChatProjection["thread"];
export type ChatRun = ChatProjection["runs"][number];
export type ChatMessage = ChatProjection["messages"][number];
export type ChatSubagent = ChatProjection["subagents"][number];
export type ChatTurnItem = ChatProjection["turnItems"][number];

// Forward-compatible RPC events also admit unknown item shapes.
export function isUserMessageItem(item: ChatTurnItem): item is Extract<ChatTurnItem, { type: "user_message" }> {
  return item.type === "user_message" && typeof item.messageId === "string" &&
    typeof item.ordinal === "number";
}
type KnownItem<T> = T extends { type: infer K } ? (string extends K ? never : T) : never;
export function coordinatorTurnItem(value: ChatTurnItem): KnownItem<ChatTurnItem> | null {
  return [
    "error",
    "subagent",
    "assistant_message",
    "approval_request",
    "user_input_request",
    "command_execution",
    "file_change",
    "dynamic_tool",
    "mcp_tool_call",
    "reasoning",
    "todo_list",
    "proposed_plan",
  ].includes(value.type)
    ? (value as KnownItem<ChatTurnItem>)
    : null;
}
/** A saved follow-up waiting on this exact startup is still part of the current reply. */
export function awaitingStartupSteer(run: ChatRun, target: ChatRun | undefined) {
  return run.status === "queued" && !run.queueHeld && target !== undefined &&
    (target.status === "preparing" || target.status === "starting") &&
    run.steerWhenReady?.runId === target.id && run.steerWhenReady.attemptId === target.activeAttemptId;
}

// The full projection carries run history. The latestRunId shortcut is only on thread shells.
export function latestExecutedRun(runs: ChatRun[]) {
  let latest: ChatRun | undefined;
  let latestEnd = -Infinity;
  for (const run of runs) {
    if (run.status === "queued" || (run.status === "cancelled" && !run.startedAt)) continue;
    const end = run.completedAt ? Date.parse(run.completedAt) : Infinity;
    if (!latest || end > latestEnd || (end === latestEnd && run.ordinal > latest.ordinal)) {
      latest = run;
      latestEnd = end;
    }
  }
  return latest;
}

export function rootProviderFailure(projection: ChatProjection, run: ChatRun) {
  let latest: Extract<KnownItem<ChatTurnItem>, { type: "error" }> | undefined;
  for (const raw of projection.turnItems) {
    if (
      raw.type !== "error" ||
      raw.runId !== run.id ||
      raw.nodeId !== run.rootNodeId ||
      raw.status !== "failed"
    )
      continue;
    const item = coordinatorTurnItem(raw);
    if (item?.type !== "error") continue;
    const order =
      latest &&
      (Date.parse(item.updatedAt) - Date.parse(latest.updatedAt) ||
        item.ordinal - latest.ordinal ||
        item.id.localeCompare(latest.id));
    if (!latest || (order ?? 0) > 0) latest = item;
  }
  return latest?.failure;
}

export function missingWorktreePath(
  thread: Pick<ChatThread, "worktreePath" | "branch">,
  failure: ReturnType<typeof rootProviderFailure> | null,
) {
  const { worktreePath, branch } = thread;
  return worktreePath && branch && failure?.code === "t3_workspace_missing" &&
    failure.message === `Worktree folder is missing: ${worktreePath}`
    ? worktreePath
    : null;
}

export type ChatRuntimeRequest = ChatProjection["runtimeRequests"][number];
export type ChatThreadEvent = ChatMethods["orchestration.subscribeThread"]["event"];
export type ChatCommand = ChatMethods["orchestration.dispatchCommand"]["input"];
export type PublicChatMessage = Pick<
  ChatMessage,
  "id" | "threadId" | "runId" | "role" | "text" | "streaming" | "createdAt"
> &
  Partial<ChatMessage>;
type CoordinatorEvent =
  | { type: "thread.updated"; payload: ChatThread }
  | { type: "subagent.updated"; payload: ChatSubagent }
  | { type: "run.created" | "run.updated"; payload: ChatRun }
  | { type: "message.updated"; payload: PublicChatMessage }
  | { type: "runtime-request.updated"; payload: ChatRuntimeRequest }
  | { type: "turn-item.updated"; payload: ChatTurnItem };

export function coordinatorEvent(value: unknown): CoordinatorEvent | null {
  if (
    !isRecord(value) ||
    ![
      "thread.updated",
      "subagent.updated",
      "run.created",
      "run.updated",
      "message.updated",
      "runtime-request.updated",
      "turn-item.updated",
    ].includes(String(value.type))
  )
    return null;
  // The native stream also permits future event kinds. Narrow only supported
  // envelopes here; their payload contracts come from the pinned RPC schemas.
  if (!isRecord(value.payload)) throw new Error("Invalid Tot Chat event envelope.");
  return value as CoordinatorEvent;
}
export type ChatCatalog = {
  environmentId?: string;
  checkedAt: string;
  providers: NonNullable<ChatMethods["server.getConfig"]["output"]["providers"][number]>[];
  sourceError: string | null;
  hostSetupNotice: string | null;
};
export type SavedChatRequest = ChatRuntimeRequest & {
  sessionId: string;
  threadId: string;
  publicPrompt?: string;
  sourceWorkId?: string;
  questions?: Extract<ChatTurnItem, { type: "user_input_request" }>["questions"];
};

export function nativeModelSelection(value: unknown) {
  if (!isRecord(value) || typeof value.instanceId !== "string" || typeof value.model !== "string")
    throw new Error("The native model selection has no exact provider/model identity.");
  const options: { id: string; value: string | boolean }[] = [];
  if (value.options != null) {
    if (!Array.isArray(value.options)) throw new Error("The native model options are invalid.");
    for (const option of value.options) {
      if (
        !isRecord(option) ||
        typeof option.id !== "string" ||
        (typeof option.value !== "string" && typeof option.value !== "boolean")
      )
        throw new Error("The native model options are invalid.");
      options.push({ id: option.id, value: option.value });
    }
  }
  return { instanceId: value.instanceId, model: value.model, options };
}
