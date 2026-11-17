import type { ChatMethods } from "../shared/chat-contracts.ts";
import { isRecord } from "../shared/json.ts";

export type ChatProjection = ChatMethods["orchestration.getThreadProjection"]["output"];
export type ChatThread = ChatProjection["thread"];
export type ChatRun = ChatProjection["runs"][number];
export type ChatMessage = ChatProjection["messages"][number];
export type ChatSubagent = ChatProjection["subagents"][number];
export type ChatTurnItem = ChatProjection["turnItems"][number];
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
