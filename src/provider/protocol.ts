import type { InitializeParams } from "./generated/InitializeParams.ts";
import type { InitializeResponse } from "./generated/InitializeResponse.ts";
import type { GetAccountParams } from "./generated/v2/GetAccountParams.ts";
import type { GetAccountResponse } from "./generated/v2/GetAccountResponse.ts";
import type { LoginAccountParams } from "./generated/v2/LoginAccountParams.ts";
import type { LoginAccountResponse } from "./generated/v2/LoginAccountResponse.ts";
import type { ModelListParams } from "./generated/v2/ModelListParams.ts";
import type { ModelListResponse } from "./generated/v2/ModelListResponse.ts";
import type { ThreadReadParams } from "./generated/v2/ThreadReadParams.ts";
import type { ThreadReadResponse } from "./generated/v2/ThreadReadResponse.ts";
import type { ThreadStartParams } from "./generated/v2/ThreadStartParams.ts";
import type { ThreadStartResponse } from "./generated/v2/ThreadStartResponse.ts";
import type { ThreadResumeParams } from "./generated/v2/ThreadResumeParams.ts";
import type { ThreadResumeResponse } from "./generated/v2/ThreadResumeResponse.ts";
import type { TurnStartParams } from "./generated/v2/TurnStartParams.ts";
import type { TurnStartResponse } from "./generated/v2/TurnStartResponse.ts";
import type { TurnSteerParams } from "./generated/v2/TurnSteerParams.ts";
import type { TurnSteerResponse } from "./generated/v2/TurnSteerResponse.ts";
import type { TurnInterruptParams } from "./generated/v2/TurnInterruptParams.ts";
import type { TurnInterruptResponse } from "./generated/v2/TurnInterruptResponse.ts";
import type { UserInput } from "./generated/v2/UserInput.ts";
import type { TurnToolOutput } from "./generated/v2/TurnToolOutput.ts";
import type { ModelReroutedNotification } from "./generated/v2/ModelReroutedNotification.ts";
import type { ServerRequestResolvedNotification } from "./generated/v2/ServerRequestResolvedNotification.ts";
import type { TurnStartedNotification } from "./generated/v2/TurnStartedNotification.ts";
import type { ItemStartedNotification } from "./generated/v2/ItemStartedNotification.ts";
import type { ItemCompletedNotification } from "./generated/v2/ItemCompletedNotification.ts";
import type { AgentMessageDeltaNotification } from "./generated/v2/AgentMessageDeltaNotification.ts";
import type { TurnPlanUpdatedNotification } from "./generated/v2/TurnPlanUpdatedNotification.ts";
import type { TurnCompletedNotification } from "./generated/v2/TurnCompletedNotification.ts";
import type { CommandExecutionRequestApprovalParams } from "./generated/v2/CommandExecutionRequestApprovalParams.ts";
import type { FileChangeRequestApprovalParams } from "./generated/v2/FileChangeRequestApprovalParams.ts";
import type { ToolRequestUserInputParams } from "./generated/v2/ToolRequestUserInputParams.ts";
import { isRecord } from "../shared/json.ts";

type NotificationParams = {
  "model/rerouted": ModelReroutedNotification;
  "serverRequest/resolved": ServerRequestResolvedNotification;
  "turn/started": TurnStartedNotification;
  "item/started": ItemStartedNotification;
  "item/completed": ItemCompletedNotification;
  "item/agentMessage/delta": AgentMessageDeltaNotification;
  "turn/plan/updated": TurnPlanUpdatedNotification;
  "turn/completed": TurnCompletedNotification;
};
export type CodexNotification = {
  [K in keyof NotificationParams]: { method: K; params: NotificationParams[K] };
}[keyof NotificationParams];
const notifications = new Set<keyof NotificationParams>([
  "model/rerouted",
  "serverRequest/resolved",
  "turn/started",
  "item/started",
  "item/completed",
  "item/agentMessage/delta",
  "turn/plan/updated",
  "turn/completed",
]);
export function codexNotification(value: unknown): CodexNotification | null {
  if (
    !isRecord(value) ||
    typeof value.method !== "string" ||
    !notifications.has(value.method as keyof NotificationParams)
  )
    return null;
  if (!isRecord(value.params) || typeof value.params.threadId !== "string")
    throw new Error("Invalid provider notification envelope.");
  return value as CodexNotification;
}
type RequestParams = {
  "item/commandExecution/requestApproval": CommandExecutionRequestApprovalParams;
  "item/fileChange/requestApproval": FileChangeRequestApprovalParams;
  "item/tool/requestUserInput": ToolRequestUserInputParams;
};
export type CodexServerRequest = {
  [K in keyof RequestParams]: { id: string | number; method: K; params: RequestParams[K] };
}[keyof RequestParams];
export function codexServerRequest(value: unknown): CodexServerRequest | null {
  if (
    !isRecord(value) ||
    (typeof value.id !== "string" && typeof value.id !== "number") ||
    ![
      "item/commandExecution/requestApproval",
      "item/fileChange/requestApproval",
      "item/tool/requestUserInput",
    ].includes(String(value.method))
  )
    return null;
  if (
    !isRecord(value.params) ||
    typeof value.params.threadId !== "string" ||
    typeof value.params.turnId !== "string"
  )
    return null;
  return value as CodexServerRequest;
}

// The pinned JSON schema defaults text_elements to [], although generate-ts requires it.
export type CodexUserInput =
  | Exclude<UserInput, { type: "text" }>
  | (Omit<Extract<UserInput, { type: "text" }>, "text_elements"> & {
      text_elements?: Extract<UserInput, { type: "text" }>["text_elements"];
    });
// namespace is nullable and absent from the pinned JSON schema's required fields.
type WireTurnToolOutput = Omit<TurnToolOutput, "namespace"> & {
  namespace?: TurnToolOutput["namespace"];
};

export type CodexMethods = {
  initialize: [
    Omit<InitializeParams, "capabilities"> & Partial<Pick<InitializeParams, "capabilities">>,
    InitializeResponse,
  ];
  "account/read": [GetAccountParams, GetAccountResponse];
  "account/login/start": [LoginAccountParams, LoginAccountResponse];
  "model/list": [ModelListParams, ModelListResponse];
  "thread/read": [ThreadReadParams, ThreadReadResponse];
  "thread/start": [ThreadStartParams, ThreadStartResponse];
  "thread/resume": [ThreadResumeParams, ThreadResumeResponse];
  "turn/start": [
    Omit<TurnStartParams, "input" | "toolOutput"> & {
      input: CodexUserInput[];
      toolOutput?: WireTurnToolOutput | null;
    },
    TurnStartResponse,
  ];
  "turn/steer": [Omit<TurnSteerParams, "input"> & { input: CodexUserInput[] }, TurnSteerResponse];
  "turn/interrupt": [TurnInterruptParams, TurnInterruptResponse];
};
export type CodexMethod = keyof CodexMethods;
