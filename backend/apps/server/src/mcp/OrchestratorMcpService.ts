import { resolveProjectProviderInstanceEnabled, type OrchestrationV2ContextTransfer, type TotWorkerDelivery } from "@t3tools/contracts";
import { isWorkerProgressItem, workerProgressDescription, workerProgressDetail } from "../orchestration-v2/workerProgress.ts";
import { projectWorkerMessage } from "./projectWorkerMessage.ts";
import { getProviderAttachmentLimitError, type ChatAttachment, PROJECT_UPDATE_PREFIX, projectWorkerUpdateKind } from "@t3tools/contracts";
import { isGroupProjectPath } from "@t3tools/shared/repositoryGroup";
import { assignedOutcome } from "../../../../packages/shared/src/totOutcome.ts";
import { workerUserEvidence } from "../../../../packages/shared/src/totProjectGuidance.ts";
import { legacyProjectBotMessageText } from "@t3tools/shared/totProjectMessage";
import { repositoryGroupPreparer } from "../project/RepositoryGroupFolder.ts";
import { CommandId, type RunId, isProviderAvailable, MessageId, type ModelSelection, NodeId, TurnItemId, type OrchestrationV2Run, type OrchestrationV2Subagent, type OrchestrationV2ThreadProjection, type OrchestrationV2ThreadShell, type OrchestrationV2ThreadLaunchWorkspaceStrategy, type OrchestrationV2TurnItem, OrchestratorMcpFailure, type OrchestratorMcpCapabilitiesResult, type OrchestratorMcpCreateThreadsInput, type OrchestratorMcpCreateThreadsResult, type OrchestratorMcpCreatedThread, type OrchestratorMcpDelegateTaskInput, type OrchestratorMcpDelegateTaskResult, type OrchestratorMcpInteractionMode, type OrchestratorMcpDeleteScheduledTaskInput, type OrchestratorMcpRequestSecretInput, type OrchestratorMcpRequestSecretResult, type OrchestratorMcpDeleteScheduledTaskResult, type OrchestratorMcpListScheduledTasksResult, type OrchestratorMcpRuntimeMode, type OrchestratorMcpScheduledTask, type OrchestratorMcpScheduleTaskInput, type OrchestratorMcpScheduleTaskResult, type OrchestratorMcpTarget, type OrchestratorMcpTaskCancelInput, type OrchestratorMcpTaskCancelResult, type OrchestratorMcpUpdateScheduledTaskInput, type OrchestratorMcpListScheduledTasksInput, type ProjectId, type OrchestratorMcpThreadDetail, type OrchestratorMcpThreadInterruptInput, type OrchestratorMcpThreadInterruptResult, type OrchestratorMcpThreadListInput, type OrchestratorMcpThreadListItem, type OrchestratorMcpThreadListResult, type OrchestratorMcpThreadReadInput, type OrchestratorMcpThreadReadResult, type OrchestratorMcpThreadRun, type OrchestratorMcpThreadSendInput, type OrchestratorMcpThreadSendResult, type OrchestratorMcpThreadTimelineItem, type OrchestratorMcpThreadWaitInput, type OrchestratorMcpThreadWaitResult, type ProviderInteractionMode, type ProviderInstanceId, type ProviderOptionDescriptor, type ProviderOptionSelection, type RuntimeMode, type ScheduledTask, type ScheduledTaskUpsertInput, type ServerProvider, ThreadId } from "@t3tools/contracts";
import { latestRootProviderFailure, runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import * as FileSystem from "effect/FileSystem";
import * as ServerConfig from "../config.ts";
import type { AttachmentClaimError } from "../orchestration-v2/AttachmentClaims.ts";
import { forwardWorkerFiles } from "../orchestration-v2/ThreadMessageIntake.ts";
import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Crypto from "@t3tools/shared/crypto";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import {
  subagentResultForRun,
  delegatedTaskProgress,
} from "@t3tools/provider-core/server/subagentProjection";
import {
  DispatchModeLimit,
  type DispatchModeRefusal,
} from "../orchestration-v2/DispatchModeLimit.ts";
import { runOutcome } from "../orchestration-v2/RestartBackgroundNote.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { isSnoozed } from "../orchestration-v2/ThreadSettlementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  clientRuntimeModeCeiling,
  type McpInvocationScope,
  type McpThreadInvocationScope,
  requireThreadScope,
} from "./McpInvocationContext.ts";
import { derive as deriveId } from "@t3tools/provider-core/server/IdAllocator";
import * as Metrics from "../observability/Metrics.ts";
import { isMergeNotice, mergedPullRequests } from "./threadMergeEvents.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";

const DEFAULT_WAIT_TIMEOUT_MS = 10 * 60 * 1_000;
const MAX_WAIT_TIMEOUT_MS = 60 * 60 * 1_000;
const TASK_WAKE_EVENTS = [
  { thread: "parent", eventType: "subagent.updated" },
  { thread: "child", eventType: "run.updated" },
  { thread: "child", eventType: "subagent.updated" },
  { thread: "child", eventType: "provider-thread.updated" },
  { thread: "child", eventType: "runtime-request.updated" },
] as const;
const SECRET_REQUEST_POLL_INTERVAL_MS = 500;
const DEFAULT_THREAD_LIST_LIMIT = 50;
const DEFAULT_THREAD_READ_LIMIT = 50;
const DEFAULT_THREAD_RUN_LIMIT = 10;
const DEFAULT_THREAD_ITEM_MAX_CHARS = 20_000;

interface ResolvedTarget {
  readonly modelSelection: ModelSelection;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
}

type TerminalTaskStatus = Extract<
  OrchestratorMcpDelegateTaskResult["status"],
  "completed" | "failed" | "cancelled" | "interrupted"
>;

export interface OrchestratorMcpServiceShape {
  readonly capabilities: (
    scope: McpInvocationScope,
  ) => Effect.Effect<OrchestratorMcpCapabilitiesResult, OrchestratorMcpFailure>;
  readonly delegateTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpDelegateTaskInput,
  ) => Effect.Effect<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure>;
  readonly taskStatus: (
    scope: McpInvocationScope,
    taskId: NodeId,
  ) => Effect.Effect<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure>;
  readonly cancelTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpTaskCancelInput,
  ) => Effect.Effect<OrchestratorMcpTaskCancelResult, OrchestratorMcpFailure>;
  readonly createThreads: (
    scope: McpInvocationScope,
    input: OrchestratorMcpCreateThreadsInput,
  ) => Effect.Effect<OrchestratorMcpCreateThreadsResult, OrchestratorMcpFailure>;
  readonly scheduleTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpScheduleTaskInput,
  ) => Effect.Effect<OrchestratorMcpScheduleTaskResult, OrchestratorMcpFailure>;
  readonly listScheduledTasks: (
    scope: McpInvocationScope,
    input: OrchestratorMcpListScheduledTasksInput,
  ) => Effect.Effect<OrchestratorMcpListScheduledTasksResult, OrchestratorMcpFailure>;
  readonly updateScheduledTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpUpdateScheduledTaskInput,
  ) => Effect.Effect<OrchestratorMcpScheduleTaskResult, OrchestratorMcpFailure>;
  readonly deleteScheduledTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpDeleteScheduledTaskInput,
  ) => Effect.Effect<OrchestratorMcpDeleteScheduledTaskResult, OrchestratorMcpFailure>;
  /**
   * The value never reaches the agent: the result is a status.
   */
  readonly requestSecret: (
    scope: McpInvocationScope,
    input: OrchestratorMcpRequestSecretInput,
  ) => Effect.Effect<OrchestratorMcpRequestSecretResult, OrchestratorMcpFailure>;
  readonly listThreads: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadListInput,
  ) => Effect.Effect<OrchestratorMcpThreadListResult, OrchestratorMcpFailure>;
  readonly readThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadReadInput,
  ) => Effect.Effect<OrchestratorMcpThreadReadResult, OrchestratorMcpFailure>;
  readonly sendToThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadSendInput,
  ) => Effect.Effect<OrchestratorMcpThreadSendResult, OrchestratorMcpFailure>;
  readonly waitForThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadWaitInput,
  ) => Effect.Effect<OrchestratorMcpThreadWaitResult, OrchestratorMcpFailure>;
  readonly interruptThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadInterruptInput,
  ) => Effect.Effect<OrchestratorMcpThreadInterruptResult, OrchestratorMcpFailure>;
}

export class OrchestratorMcpService extends Context.Service<
  OrchestratorMcpService,
  OrchestratorMcpServiceShape
>()("t3/mcp/OrchestratorMcpService") {}

const isThreadManagementError = Schema.is(ThreadManagementService.ThreadManagementError);

function failure(code: OrchestratorMcpFailure["code"], message: string): OrchestratorMcpFailure {
  return new OrchestratorMcpFailure({ code, message });
}

/**
 * A caller's thread is live while it is not archived, runs on the caller's
 * provider instance, and has an active run or a background subagent that
 * instance started. A background subagent outlives its run and calls tools
 * with its thread's credential, which is revoked when the provider process
 * goes away.
 */
export const isLiveCallerShell = (
  shell: Pick<
    OrchestrationV2ThreadShell,
    "archivedAt" | "activeRunId" | "providerInstanceId" | "pendingBackgroundTasks"
  > | null,
  providerInstanceId: ProviderInstanceId | undefined,
) =>
  shell !== null &&
  shell.archivedAt === null &&
  shell.providerInstanceId === providerInstanceId &&
  (shell.activeRunId !== null ||
    (shell.pendingBackgroundTasks?.some(
      (task) => task.kind === "subagent" && task.providerInstanceId === providerInstanceId,
    ) ??
      false));

function threadManagementFailure(error: unknown): OrchestratorMcpFailure {
  if (!isThreadManagementError(error)) return failure("orchestration_error", errorMessage(error));
  switch (error._tag) {
    case "ThreadManagementThreadNotFoundError":
      return failure("thread_not_found", error.message);
    case "ThreadManagementRunNotFoundError":
      return failure("run_not_found", error.message);
    case "ThreadManagementThreadArchivedError":
    case "ThreadManagementNoSteerableRunError":
      return failure("thread_not_sendable", error.message);
    case "ThreadManagementThreadNotInterruptibleError":
      return failure("thread_not_interruptible", error.message);
    case "ThreadManagementProjectionLoadError":
    case "ThreadManagementProjectThreadsListError":
    case "ThreadManagementDurableRunProjectionError":
      return failure("orchestration_error", error.message);
    case "ThreadManagementProviderInstanceDisabledError":
      return failure("invalid_request", error.message);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function scheduledTaskWorkspaceStrategy(
  boundToThread: boolean,
): ScheduledTask["workspaceStrategy"] {
  return boundToThread
    ? { type: "root" }
    : { type: "worktree", baseRef: "main", startFromOrigin: true };
}

function scheduledTaskSummary(task: ScheduledTask, mayRun: boolean): OrchestratorMcpScheduledTask {
  return {
    scheduledTaskId: task.id,
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    projectId: task.projectId,
    boundThreadId: task.threadId,
    schedule: task.schedule,
    nextRunAt: task.nextRunAt,
    lastRunStatus: task.lastRunStatus,
    ...(task.webhook?.url == null || !mayRun ? {} : { webhookUrl: task.webhook.url }),
    ...(task.webhook === undefined
      ? {}
      : { webhookSignature: task.webhook.hasSecret ? "set" : "none" }),
  };
}

function providerConstraints(
  provider: ServerProvider | undefined,
  supportsOrchestrationV2: boolean,
): ReadonlyArray<string> {
  const constraints: Array<string> = [];
  if (!supportsOrchestrationV2) {
    constraints.push("No V2 provider adapter is registered.");
  }
  if (provider === undefined) return constraints;
  if (!provider.enabled) constraints.push("Provider instance is disabled.");
  if (!provider.installed) constraints.push("Provider executable is not installed.");
  if (!isProviderAvailable(provider)) {
    constraints.push(provider.unavailableReason ?? "Provider driver is unavailable.");
  }
  if (provider.status === "error" || provider.status === "disabled") {
    constraints.push(provider.message ?? `Provider status is ${provider.status}.`);
  }
  if (provider.auth.status === "unauthenticated") {
    constraints.push("Provider is not authenticated.");
  }
  return constraints;
}

/**
 * Models without descriptors skip the descriptor checks (mirroring how model slugs are only
 * validated when the provider advertises models), but duplicate ids always fail: downstream
 * consumers disagree on whether the first or last value of a duplicated id wins.
 */
function invalidOptionSelections(
  selections: ReadonlyArray<ProviderOptionSelection>,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  const seen = new Set<string>();
  const descriptorsById = new Map([...(descriptors ?? [])].reverse().map(candidate => [candidate.id, candidate]));
  for (const selection of selections) {
    if (seen.has(selection.id)) {
      problems.push(`Option ${selection.id} was specified more than once.`);
      continue;
    }
    seen.add(selection.id);
    if (descriptors === undefined) continue;
    const descriptor = descriptorsById.get(selection.id);
    if (descriptor === undefined) {
      const known = descriptors.map((candidate) => candidate.id).join(", ");
      problems.push(`Unknown option ${selection.id}; supported options: ${known || "none"}.`);
      continue;
    }
    if (descriptor.type === "boolean" && typeof selection.value !== "boolean") {
      problems.push(`Option ${selection.id} expects a boolean value.`);
      continue;
    }
    if (
      descriptor.type === "select" &&
      !descriptor.options.some((choice) => choice.id === selection.value)
    ) {
      const choices = descriptor.options.map((choice) => choice.id).join(", ");
      problems.push(`Option ${selection.id} must be one of: ${choices}.`);
    }
  }
  return problems;
}

function taskStatusForRun(
  run: Pick<OrchestrationV2Run, "status" | "restartCancelledBackgroundWork"> | undefined,
): OrchestratorMcpDelegateTaskResult["status"] {
  switch (run === undefined ? undefined : runOutcome(run)) {
    case "queued":
      return "queued";
    case "waiting":
      return "waiting";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "rolled_back":
      return "cancelled";
    case "interrupted":
      return "interrupted";
    case "preparing":
    case "starting":
    case "running":
    case undefined:
      return "running";
  }
}

export function delegatedTaskRun(
  childProjection: Pick<OrchestrationV2ThreadProjection, "runs" | "contextTransfers">,
  task: OrchestrationV2Subagent,
): OrchestrationV2Run | undefined {
  const taskRun = childProjection.runs.find((run) => run.delegatedTaskId === task.id);
  if (taskRun !== undefined) return taskRun;
  const spawnTransfer = childProjection.contextTransfers.find(
    (transfer) =>
      transfer.type === "subagent_spawn" &&
      transfer.sourceThreadId === task.threadId &&
      transfer.targetThreadId === task.childThreadId,
  );
  if (spawnTransfer === undefined) {
    return childProjection.runs[0];
  }
  return spawnTransfer.targetRunId === null
    ? undefined
    : childProjection.runs.find((run) => run.id === spawnTransfer.targetRunId);
}

export function hasPendingChildRuns(
  childProjection: Pick<OrchestrationV2ThreadProjection, "runs">,
  delegatedRun: OrchestrationV2Run | undefined,
): boolean {
  return childProjection.runs.some(
    (run) =>
      !ThreadManagementService.isTerminalRunStatus(run.status) &&
      !(run.status === "queued" && run.queueHeld === true) &&
      (delegatedRun === undefined || run.ordinal > delegatedRun.ordinal),
  );
}

function isTerminalTaskStatus(
  status: OrchestratorMcpDelegateTaskResult["status"],
): status is TerminalTaskStatus {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
  );
}

function directAppOwnedChildTasks(
  parent: Pick<OrchestrationV2ThreadProjection, "thread" | "subagents">,
  target: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
  returnedRunIds: ReadonlySet<RunId | null>,
): ReadonlyArray<OrchestrationV2Subagent> {
  if (
    target.thread.lineage.parentThreadId !== parent.thread.id ||
    target.thread.lineage.relationshipToParent !== "subagent"
  ) {
    return [];
  }
  const original = parent.subagents.find(
    (task) =>
      task.origin === "app_owned" &&
      task.threadId === parent.thread.id &&
      task.id ===
        (target.thread.forkedFrom?.type === "node" ? target.thread.forkedFrom.nodeId : undefined) &&
      task.childThreadId === target.thread.id,
  );
  const taskIds = new Set(
    target.runs
      .filter((run) => returnedRunIds.has(run.id))
      .map((run) => run.delegatedTaskId ?? original?.id),
  );
  return parent.subagents.filter(
    (task) =>
      taskIds.has(task.id) &&
      task.origin === "app_owned" &&
      task.childThreadId === target.thread.id,
  );
}

function taskResultTransfer(
  parentThreadId: ThreadId,
  child: Pick<OrchestrationV2ThreadProjection, "runs" | "contextTransfers">,
  task: OrchestrationV2Subagent,
) {
  const originalRun = delegatedTaskRun(child, task);
  const resultRunIds = new Set(
    child.runs
      .filter(
        (run) =>
          run.delegatedTaskId === task.id ||
          (originalRun?.delegatedTaskId === undefined && run.delegatedTaskId === undefined),
      )
      .map((run) => run.id),
  );
  if (originalRun !== undefined) resultRunIds.add(originalRun.id);
  // Transfers are indexed on both endpoints; the child is already loaded for this result read.
  return child.contextTransfers.find(
    (transfer) =>
      transfer.type === "subagent_result" &&
      transfer.sourceThreadId === task.childThreadId &&
      transfer.targetThreadId === parentThreadId &&
      ((transfer.sourcePoint.runId !== undefined && resultRunIds.has(transfer.sourcePoint.runId)) ||
        (transfer.sourcePoint.runId === undefined && originalRun?.delegatedTaskId === undefined)),
  );
}

function pageIncludesTerminalTaskResult(input: {
  readonly parentThreadId: ThreadId;
  readonly page: ReadonlyArray<OrchestrationV2ThreadProjection["visibleTurnItems"][number]>;
  readonly task: OrchestrationV2Subagent;
  readonly target: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "contextTransfers" | "messages" | "turnItems"
  >;
  readonly maxChars: number;
}): boolean {
  const transfer = taskResultTransfer(input.parentThreadId, input.target, input.task);
  if (transfer === undefined) return false;
  const run =
    transfer.sourcePoint.runId === undefined
      ? delegatedTaskRun(input.target, input.task)
      : input.target.runs.find((run) => run.id === transfer.sourcePoint.runId);
  if (run === undefined || !isTerminalTaskStatus(taskStatusForRun(run))) return false;

  const result = subagentResultForRun(input.target, run);
  if (result.messageId === null && result.turnItemId === null) return false;

  return input.page.some((row) => {
    if (row.sourceThreadId !== input.target.thread.id) return false;
    const matchesResult =
      (result.turnItemId !== null && row.sourceItemId === result.turnItemId) ||
      (result.messageId !== null &&
        row.item.type === "assistant_message" &&
        row.item.messageId === result.messageId);
    if (!matchesResult) return false;

    const text = turnItemText(row.item);
    return text !== null && text.length <= input.maxChars;
  });
}

function latestTerminalResultRun(
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs">,
  delegatedRun: OrchestrationV2Run | undefined,
): OrchestrationV2Run | undefined {
  const monitorRunIds = new Set(
    projection.messages
      .filter((message) => message.notification?.source.kind === "monitor")
      .map((message) => message.runId),
  );
  return projection.runs
    .filter(
      (run) =>
        ThreadManagementService.isTerminalRunStatus(run.status) &&
        !monitorRunIds.has(run.id) &&
        run.status !== "rolled_back" &&
        (run.id === delegatedRun?.id || run.startedAt !== null),
    )
    .reduce<OrchestrationV2Run | undefined>(
      (latest, run) => (latest === undefined || runRanAfter(run, latest) ? run : latest),
      undefined,
    );
}

function canExposeTaskRunResult(run: OrchestrationV2Run | undefined): run is OrchestrationV2Run {
  return (
    run !== undefined && run.status !== "rolled_back" && isTerminalTaskStatus(taskStatusForRun(run))
  );
}

function runtimeModeRank(mode: RuntimeMode): number {
  switch (mode) {
    case "approval-required":
      return 0;
    case "auto-accept-edits":
      return 1;
    case "auto":
      return 2;
    case "full-access":
      return 3;
  }
}

function interactionModeRank(mode: ProviderInteractionMode): number {
  return mode === "plan" ? 0 : 1;
}

export function resolveRuntimeMode(
  parentMode: RuntimeMode,
  requested: OrchestratorMcpRuntimeMode | undefined,
  target?: Pick<ResolvedTarget, "modelSelection" | "supportedRuntimeModes">,
): Effect.Effect<RuntimeMode, OrchestratorMcpFailure> {
  const inherited = requested === undefined || requested === "inherit";
  const resolved = inherited ? parentMode : requested;
  if (runtimeModeRank(resolved) > runtimeModeRank(parentMode)) {
    return Effect.fail(
      failure(
        "runtime_mode_escalation_denied",
        `Child runtime mode ${resolved} is broader than parent mode ${parentMode}.`,
      ),
    );
  }
  const supported = target?.supportedRuntimeModes;
  if (supported === undefined || supported.length === 0 || supported.includes(resolved)) {
    return Effect.succeed(resolved);
  }
  if (!inherited) {
    return Effect.fail(
      failure(
        "invalid_request",
        `Provider ${target?.modelSelection.instanceId} does not offer runtime mode ${resolved}, so it would run as approval-required. Use one of: ${supported.join(", ")}.`,
      ),
    );
  }
  return Effect.succeed(
    supported
      .filter((mode) => runtimeModeRank(mode) <= runtimeModeRank(resolved))
      .toSorted((left, right) => runtimeModeRank(right) - runtimeModeRank(left))[0] ??
      "approval-required",
  );
}

export function resolveInteractionMode(
  parentMode: ProviderInteractionMode,
  requested: OrchestratorMcpInteractionMode | undefined,
): Effect.Effect<ProviderInteractionMode, OrchestratorMcpFailure> {
  const resolved = requested === undefined || requested === "inherit" ? parentMode : requested;
  return interactionModeRank(resolved) > interactionModeRank(parentMode)
    ? Effect.fail(
        failure(
          "interaction_mode_escalation_denied",
          `Child interaction mode ${resolved} is broader than parent mode ${parentMode}.`,
        ),
      )
    : Effect.succeed(resolved);
}

function stablePart(value: string): string {
  return encodeURIComponent(value);
}

function stableCommandId(input: {
  readonly scope: McpInvocationScope;
  readonly requestKey: string;
  readonly operation: string;
  readonly index?: number;
}): CommandId {
  return CommandId.make(
    [
      "command",
      "mcp",
      stablePart(input.scope.requestNamespace),
      stablePart(input.operation),
      stablePart(input.requestKey),
      ...(input.index === undefined ? [] : [String(input.index)]),
    ].join(":"),
  );
}

function stableThreadId(input: {
  readonly scope: McpInvocationScope;
  readonly requestKey: string;
  readonly index: number;
}): ThreadId {
  return ThreadId.make(
    [
      "thread",
      "mcp",
      stablePart(input.scope.requestNamespace),
      stablePart(input.requestKey),
      String(input.index),
    ].join(":"),
  );
}

function stableMessageId(input: {
  readonly scope: McpInvocationScope;
  readonly requestKey: string;
  readonly index: number;
}): MessageId {
  return MessageId.make(
    [
      "message",
      "mcp",
      stablePart(input.scope.requestNamespace),
      stablePart(input.requestKey),
      String(input.index),
    ].join(":"),
  );
}

function stableOperationMessageId(input: {
  readonly scope: McpInvocationScope;
  readonly requestKey: string;
  readonly operation: string;
}): MessageId {
  return MessageId.make(
    [
      "message",
      "mcp",
      stablePart(input.scope.requestNamespace),
      stablePart(input.operation),
      stablePart(input.requestKey),
    ].join(":"),
  );
}

function threadTitle(input: {
  readonly parentTitle: string;
  readonly prompt: string | undefined;
  readonly title: string | undefined;
  readonly index: number;
}): string {
  const detail = input.title?.trim() || input.prompt?.trim();
  if (!detail) return `${input.parentTitle} thread ${input.index + 1}`;
  return detail.length > 80 ? `${detail.slice(0, 77)}...` : detail;
}

function taskPrompt(input: OrchestratorMcpDelegateTaskInput): string {
  return input.role === undefined || input.role === "general"
    ? input.task
    : `Act as the ${input.role} sub-agent for this task.\n\n${input.task}`;
}

function threadSettlement(
  thread: Pick<OrchestrationV2ThreadShell, "settledOverride" | "settledAt">,
): Pick<OrchestratorMcpThreadListItem, "settled" | "settledAt"> {
  const settled = thread.settledOverride === "settled";
  return {
    settled,
    settledAt: settled && thread.settledAt !== null ? DateTime.formatIso(thread.settledAt) : null,
  };
}

function threadSnooze(
  thread: Parameters<typeof isSnoozed>[0],
  nowMs: number,
): Pick<OrchestratorMcpThreadListItem, "snoozed" | "snoozedUntil"> {
  const snoozed = isSnoozed(thread, nowMs);
  return {
    snoozed,
    snoozedUntil:
      snoozed && thread.snoozedUntil != null ? DateTime.formatIso(thread.snoozedUntil) : null,
  };
}

function listItemFromShell(
  shell: OrchestrationV2ThreadShell,
  nowMs: number,
): OrchestratorMcpThreadListItem {
  return {
    threadId: shell.id,
    title: shell.title,
    createdBy: shell.createdBy,
    creationSource: shell.creationSource,
    status: shell.activityRunStatus ?? shell.status,
    latestRunId: shell.latestRunId,
    providerInstanceId: shell.modelSelection.instanceId,
    model: shell.modelSelection.model,
    runtimeMode: shell.runtimeMode,
    interactionMode: shell.interactionMode,
    linkedPullRequest: shell.linkedPullRequest ?? null,
    ...threadSettlement(shell),
    ...threadSnooze(shell, nowMs),
    parentThreadId: shell.lineage.parentThreadId,
    relationshipToParent: shell.lineage.relationshipToParent,
    itemCount: shell.visibleItemCount,
    createdAt: DateTime.formatIso(shell.createdAt),
    updatedAt: DateTime.formatIso(shell.updatedAt),
  };
}

function threadDetail(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "runtimeRequests">,
  itemCount: number,
  shell: OrchestrationV2ThreadShell,
  nowMs: number,
  runCount = projection.runs.length,
): OrchestratorMcpThreadDetail {
  const latest = ThreadManagementService.latestRun(projection);
  const active = ThreadManagementService.latestActiveRun(projection);
  return {
    threadId: projection.thread.id,
    projectId: projection.thread.projectId,
    title: projection.thread.title,
    createdBy: projection.thread.createdBy,
    creationSource: projection.thread.creationSource,
    status: active?.status ?? latest?.status ?? "idle",
    latestRunId: latest?.id ?? null,
    activeRunId: active?.id ?? null,
    providerInstanceId: projection.thread.modelSelection.instanceId,
    model: projection.thread.modelSelection.model,
    runtimeMode: projection.thread.runtimeMode,
    interactionMode: projection.thread.interactionMode,
    linkedPullRequest: projection.thread.linkedPullRequest ?? null,
    titleRegeneration:
      projection.thread.titleRegeneration === undefined ||
      projection.thread.titleRegeneration === null
        ? null
        : {
            requestId: projection.thread.titleRegeneration.requestId,
            startedAt: DateTime.formatIso(projection.thread.titleRegeneration.startedAt),
          },
    branch: projection.thread.branch,
    worktreePath: projection.thread.worktreePath,
    parentThreadId: projection.thread.lineage.parentThreadId,
    relationshipToParent: projection.thread.lineage.relationshipToParent,
    runCount,
    itemCount,
    pendingRequestCount: projection.runtimeRequests.filter(
      (request) => request.status === "pending",
    ).length,
    archived: projection.thread.archivedAt !== null,
    ...threadSettlement(projection.thread),
    ...threadSnooze(shell, nowMs),
    createdAt: DateTime.formatIso(projection.thread.createdAt),
    updatedAt: DateTime.formatIso(projection.thread.updatedAt),
  };
}

function threadRun(run: OrchestrationV2Run): OrchestratorMcpThreadRun {
  return {
    runId: run.id,
    ordinal: run.ordinal,
    status: run.status,
    ...(run.queueHeld ? { queueHeld: true } : {}),
    providerInstanceId: run.modelSelection.instanceId,
    model: run.modelSelection.model,
    requestedAt: DateTime.formatIso(run.requestedAt),
    startedAt: run.startedAt === null ? null : DateTime.formatIso(run.startedAt),
    completedAt: run.completedAt === null ? null : DateTime.formatIso(run.completedAt),
  };
}

function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function turnItemText(item: OrchestrationV2TurnItem): string | null {
  switch (item.type) {
    case "notification":
      return [item.summary, item.detail].filter((part) => part !== undefined).join("\n");
    case "user_message":
    case "assistant_message":
    case "reasoning":
      return item.text;
    case "proposed_plan":
      return item.markdown;
    case "todo_list":
      return [item.explanation, ...item.steps.map((step) => `[${step.status}] ${step.text}`)]
        .filter((line): line is string => line !== undefined)
        .join("\n");
    case "user_input_request":
      return jsonText(item.questions);
    case "file_change":
      return [
        item.fileName,
        item.additions === undefined && item.deletions === undefined
          ? undefined
          : `+${item.additions ?? 0} -${item.deletions ?? 0}`,
        item.diffStr ?? item.newStr,
      ]
        .filter((line): line is string => line !== undefined)
        .join("\n");
    case "command_execution":
      return [`$ ${item.input}`, item.output]
        .filter((line): line is string => line !== undefined)
        .join("\n");
    case "file_search":
      return jsonText({ pattern: item.pattern, results: item.results });
    case "web_search":
      return jsonText({ patterns: item.patterns, results: item.results });
    case "approval_request":
      return item.prompt ?? item.requestKind;
    case "checkpoint":
      return jsonText(item.files);
    case "run_interrupt_request":
    case "run_interrupt_result":
    case "system_notice":
      return item.message;
    case "error":
      return item.failure.message;
    case "compaction":
      return item.summary ?? null;
    case "handoff":
      return item.summary ?? `${item.strategy} handoff to ${item.toProviderInstanceId}`;
    case "fork":
      return `Forked to thread ${item.targetThreadId}.`;
    case "thread_created":
      return `Created thread ${item.targetThreadId} with ${item.targetProviderInstanceId} (${item.targetModel}).`;
    case "secret_request":
      return `Asked the user for ${item.label}: ${item.secretStatus}.`;
    case "subagent":
      return item.result ?? item.progress ?? item.prompt;
    case "dynamic_tool":
      return jsonText({ toolName: item.toolName, input: item.input, output: item.output });
  }
}

function recordedSender(message: OrchestrationV2ThreadProjection["messages"][number] | undefined) {
  return message?.role === "user" && message.createdBy === "agent" ? message.senderThreadId : undefined;
}

function senderTitle(text: string | null) {
  const first = text?.split(/[\r\n]/u, 1)[0]?.trim();
  return first && !/^(?:Act as the |You are |#|<)/iu.test(first)
    ? Array.from(first).slice(0, 120).join("") : undefined;
}

function timelineItem(input: {
  readonly workerProgress?: boolean;
  readonly workerDetail?: boolean;
  readonly row: OrchestrationV2ThreadProjection["visibleTurnItems"][number];
  readonly maxChars: number;
  readonly textOffset?: number;
  readonly projectCoordination?: { readonly firstUserAt: number };
  readonly attachmentRunPending?: boolean;
  readonly merge?: Pick<OrchestratorMcpThreadTimelineItem, "mergedPullRequests" | "mergeStartsRun"> | undefined;
  readonly messagesByThreadId: ReadonlyMap<ThreadId, OrchestrationV2ThreadProjection["messages"]>;
  readonly senders: ReadonlyMap<ThreadId, { readonly senderThreadId: ThreadId; readonly senderThreadTitle?: string }>;
}): OrchestratorMcpThreadTimelineItem {
  const offset = input.textOffset ?? 0;
  const end = offset + input.maxChars;
  const messageId =
    input.row.item.type === "user_message" || input.row.item.type === "assistant_message"
      ? input.row.item.messageId
      : null;
  const message =
    messageId === null
      ? undefined
      : input.messagesByThreadId
          .get(input.row.sourceThreadId)
          ?.find((candidate) => candidate.id === messageId);
  const item = input.row.item;
  const senderId = item.type === "user_message" ? recordedSender(message) : undefined;
  const progress = input.workerProgress && workerProgressDescription(item);
  const detail = progress && input.workerDetail && input.row.visibility === "local"
    ? workerProgressDetail(item) : undefined;
  const raw = input.workerProgress && messageId === null ? (progress ? progress.detail : null) : turnItemText(item);
  const explicitProjectReply = item.type === "assistant_message" && input.projectCoordination &&
    raw?.startsWith(PROJECT_UPDATE_PREFIX);
  const projectActivityOnly =
    (item.type === "notification" && item.projectUpdate === "coordination") ||
    (item.type === "user_message" && projectWorkerUpdateKind(message) === "note") ||
    (item.type === "assistant_message" && input.projectCoordination && !explicitProjectReply &&
      !(message && DateTime.toEpochMillis(message.createdAt) >= input.projectCoordination.firstUserAt) &&
      !message?.attachments.length);
  const visibleText = explicitProjectReply && raw !== null ? raw.slice(PROJECT_UPDATE_PREFIX.length) : raw;
  const text = visibleText !== null && !projectActivityOnly && input.row.item.type === "user_message" &&
    input.row.sourceThreadId.startsWith("tot-project-bot:") && input.row.item.creationSource === "server" &&
    input.row.item.context?.totProjectContext === undefined ? legacyProjectBotMessageText(visibleText) : visibleText;
  const textTruncated = text !== null && text.length > end;
  return {
    position: input.row.position,
    ...(input.workerProgress && input.row.workerOrder !== undefined ? { workerOrder: input.row.workerOrder } : {}),
    visibility: input.row.visibility,
    sourceThreadId: input.row.sourceThreadId,
    itemId: input.row.sourceItemId,
    ...(input.row.item.type === "subagent" ? { subagentId: input.row.item.subagentId } : {}),
    runId: input.row.item.runId,
    messageId,
    ...input.merge,
    ...(projectActivityOnly ? { projectActivityOnly: true } : {}),
    ...(message?.attachments.length ? {
      attachments: message.attachments,
      ...(input.attachmentRunPending && item.type === "assistant_message" && !item.text.trim()
        ? { attachmentRunPending: true as const } : {}),
    } : {}),
    createdBy: message?.createdBy ?? null,
    creationSource: message?.creationSource ?? null,
    ...(senderId === undefined ? {} : input.senders.get(senderId)),
    type: input.row.item.type,
    status: progress ? progress.status : item.status,
    title: input.workerProgress ? (progress ? progress.title : null) : input.row.item.title,
    ...(progress ? { workerProgress: true as const, ...(progress.context ? { workerContext: progress.context } : {}) } : {}),
    ...(detail ? { workerDetail: detail } : {}),
    text: text === null ? null : text.slice(offset, end),
    textTruncated,
    ...(input.row.item.type === "assistant_message" ? { streaming: input.row.item.streaming } : {}),
    nextTextOffset: textTruncated ? end : null,
    timelineAt: DateTime.formatIso(
      (item.type === "user_message" ? message?.createdAt : undefined) ?? item.startedAt ?? item.updatedAt,
    ),
    updatedAt: DateTime.formatIso(input.row.item.updatedAt),
  };
}

// Only independent project writers resolve the default branch. Explicitly bound
// checkouts use their own HEAD. Never switch or reset the registered checkout.
export const projectWorkerBase = Effect.fn("ProjectWorker.base")(function* (
  cwd: string,
  independent: Pick<GitVcsDriver.GitStatusDetails, "hasOriginRemote" | "branch"> | null,
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const resolve = (revision: string) =>
    git.resolveCommit({ cwd, revision }).pipe(Effect.orElseSucceed(() => null));
  const missing = () => failure("invalid_request", independent
    ? "No verifiable starting commit. Reconnect or explicitly select a committed local base."
    : "Unable to resolve the parent checkout commit.");
  if (!independent?.hasOriginRemote) {
    if (independent && independent.branch !== "main") {
      const main = yield* resolve("refs/heads/main");
      if (main) return { commitSha: main.commitSha, label: "local main" };
    }
    const local = yield* resolve("HEAD");
    if (!local) return yield* missing();
    return { commitSha: local.commitSha, label: "local HEAD" };
  }
  const advertised = yield* git.execute({
    operation: "ProjectWorker.defaultBranch", cwd,
    args: ["ls-remote", "--symref", "origin", "HEAD"], timeoutMs: 4000,
  }).pipe(Effect.orElseSucceed(() => null));
  const liveBranch = advertised?.stdout.match(/^ref: refs\/heads\/(.+)\tHEAD$/m)?.[1];
  const branch = liveBranch ?? (yield* git.resolveDefaultBranchName(cwd, "origin")
    .pipe(Effect.orElseSucceed(() => null)));
  if (!branch) return yield* missing();
  const revision = "refs/remotes/origin/" + branch;
  let base = yield* resolve(revision);
  const head = advertised?.stdout.match(/^([0-9a-f]{40,64})\tHEAD$/m)?.[1];
  let fresh = !!liveBranch && !!head && base?.commitSha === head;
  if (liveBranch && !fresh) {
    fresh = yield* git.fetchRemoteTrackingBranch({ cwd, remoteName: "origin", remoteBranch: branch })
      .pipe(Effect.timeoutOption(Duration.seconds(5)), Effect.map(Option.isSome),
        Effect.orElseSucceed(() => false));
    if (fresh) base = yield* resolve(revision);
  }
  if (!base) return yield* missing();
  return {
    commitSha: base.commitSha,
    label: fresh ? "origin/" + branch : "cached origin/" + branch + " (offline, refresh before integration)",
  };
});

const make = Effect.gen(function* () {
  const crypto = yield* Crypto.Crypto;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const providerAdapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const projects = yield* ProjectService.ProjectService;
  const prepareRepositoryGroup = yield* repositoryGroupPreparer;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const gitDriver = yield* GitVcsDriver.GitVcsDriver;
  const serverSettings = yield* ServerSettings.ServerSettingsService;

  // Stable across credential refreshes, distinct across signed source inputs and
  // reporting workers. Native callers without a Tot binding keep the session scope.
  const projectScope = <S extends McpInvocationScope>(scope: S, threadId: string, inputId: string) =>
    crypto.digest("SHA-256", new TextEncoder().encode(`${stablePart(threadId)}:${stablePart(inputId)}`))
      .pipe(Effect.map(digest => ({ ...scope, requestNamespace: "tot-project:" + Buffer.from(digest).toString("hex") })));

  const requireProject = (projectId: ProjectId) =>
    projects.getById(projectId).pipe(
      Effect.mapError((error) =>
        failure("orchestration_error", `Unable to read project ${projectId}: ${error.message}`),
      ),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(failure("invalid_request", `Project ${projectId} was not found.`)),
          onSome: Effect.succeed,
        }),
      ),
    );

  const projectDefaultModelSelection = (
    project: Effect.Success<ReturnType<typeof requireProject>>,
  ) =>
    project.defaultModelSelection === null
      ? Effect.fail(
          failure(
            "invalid_request",
            `Project ${project.id} has no default model, so this caller cannot pick one for it.`,
          ),
        )
      : Effect.succeed(project.defaultModelSelection);
  const secretRequests = yield* SecretRequests.SecretRequests;

  const requireCapability = (scope: McpInvocationScope) =>
    scope.capabilities.has("orchestration")
      ? Effect.void
      : Effect.fail(
          failure(
            "capability_denied",
            "This MCP credential does not grant orchestration capabilities.",
          ),
        );

  const loadTasks = (threadId: ThreadId, taskIds: ReadonlyArray<NodeId>) =>
    threadManagement
      .getThreadRecords(threadId, ["subagents"], { subagentIds: taskIds })
      .pipe(
        Effect.mapError((error) =>
          failure(
            "orchestration_error",
            `Unable to read thread ${threadId}: ${errorMessage(error)}`,
          ),
        ),
      );

  const completedWorkerHead = Effect.fnUntraced(function* (
    parent: OrchestrationV2ThreadProjection["thread"],
    projectRoot: string,
    taskId: NodeId,
  ) {
    const records = yield* loadTasks(parent.id, [taskId]);
    const task = records.subagents.find((item) => item.id === taskId && item.origin === "app_owned" &&
      item.threadId === parent.id && item.status === "completed");
    if (!task?.childThreadId)
      return yield* failure("invalid_request", "Choose a completed worker task owned by this project bot.");
    const read = () => threadManagement.getThreadRecords(task.childThreadId!, ["runs"])
      .pipe(Effect.mapError(threadManagementFailure));
    const current = yield* read();
    const check = (projection: typeof current) => {
      const latest = projection.runs.at(-1);
      return projection.thread.projectId === parent.projectId &&
        projection.thread.lineage.parentThreadId === parent.id &&
        projection.thread.lineage.relationshipToParent === "subagent" &&
        projection.thread.deletedAt === null && projection.thread.archivedAt === null &&
        latest?.status === "completed" &&
        (latest.delegatedTaskId === task.id ||
          (latest.ordinal === 1 && projection.thread.forkedFrom?.type === "node" &&
            projection.thread.forkedFrom.nodeId === task.id));
    };
    if (!check(current))
      return yield* failure("invalid_request", "The worker is unavailable or its checkout has advanced to other work.");
    const cwd = current.thread.worktreePath ?? projectRoot;
    const status = yield* gitDriver.statusDetailsLocal(cwd, {
      includeDivergence: false, includeBranchChanges: false,
    }).pipe(Effect.mapError(() =>
      failure("invalid_request", "The worker checkout could not be verified."),
    ));
    if (!status.isRepo || status.hasWorkingTreeChanges)
      return yield* failure(
        "invalid_request",
        "The worker has no clean committed starting point. Preserve its changes and continue its existing checkout, or request a committed handoff.",
      );
    const base = yield* gitDriver.resolveCommit({ cwd, revision: "HEAD" }).pipe(Effect.mapError(() =>
      failure("invalid_request", "The worker's commit could not be resolved."),
    ));
    yield* gitDriver.resolveCommit({ cwd: projectRoot, revision: base.commitSha }).pipe(Effect.mapError(() =>
      failure("invalid_request", "The worker's commit is unavailable in this project's repository."),
    ));
    const rechecked = yield* read();
    if (!check(rechecked) || rechecked.thread.worktreePath !== current.thread.worktreePath ||
        rechecked.thread.branch !== current.thread.branch)
      return yield* failure("invalid_request", "The worker changed while checking its checkout.");
    return { cwd, sha: base.commitSha, branch: current.thread.branch };
  });

  const loadProjectThread = (
    projectId: OrchestrationV2ThreadProjection["thread"]["projectId"],
    threadId: ThreadId,
  ) =>
    threadManagement
      .getProjectThreadRecords({ projectId, threadId }, [])
      .pipe(Effect.mapError(threadManagementFailure));

  // Adapted from pingdotgg/t3code#33295 (MIT). A coordinator's history is not caller identity.
  // Status filtering uses the existing SQL index, so even its runs read stays bounded by live work.
  const loadCallerRecords = (threadId: ThreadId) =>
    threadManagement
      .getThreadRecords(threadId, ["runs"], {
        runStatuses: ThreadManagementService.ACTIVE_RUN_STATUSES,
      })
      .pipe(Effect.mapError(threadManagementFailure));

  const loadCaller = (scope: McpInvocationScope) =>
    Effect.gen(function* () {
      yield* requireCapability(scope);
      if (scope.thread === undefined) {
        return {
          parent: undefined,
          limits: {
            runtimeMode: clientRuntimeModeCeiling(scope.client),
            interactionMode: "default",
          } satisfies { runtimeMode: RuntimeMode; interactionMode: ProviderInteractionMode },
        } as const;
      }
      const parent = yield* loadCallerRecords(scope.thread.threadId);
      return {
        parent,
        limits: {
          runtimeMode: parent.thread.runtimeMode,
          interactionMode: parent.thread.interactionMode,
        },
      } as const;
    });

  const loadThreadCaller = (scope: McpInvocationScope, operation: string) =>
    Effect.gen(function* () {
      yield* requireCapability(scope);
      const threadScope = yield* requireThreadScope(scope, operation);
      const parent = yield* loadCallerRecords(threadScope.thread.threadId);
      return { scope: threadScope, parent } as const;
    });

  const storage = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const fs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const sharedStarts = yield* KeyedLock.make<string>();
  const checkoutPath = (path: string) => Option.isSome(fs)
    ? fs.value.realPath(path).pipe(Effect.mapError(() =>
        failure("invalid_request", "Unable to verify the shared checkout. No worker was started.")))
    : Effect.succeed(path);

  // Hold only through acceptance. The native shell owns liveness after that, including
  // across restarts. Independent worktrees and parallel readers never take this lock.
  function startSharedWriter<A, E>(
    parent: OrchestrationV2ThreadProjection["thread"], commandId: CommandId, dispatch: Effect.Effect<A, E>,
  ) {
    return Effect.gen(function* () {
      const root = (yield* requireProject(parent.projectId)).workspaceRoot;
      const checkout = yield* checkoutPath(parent.worktreePath ?? root);
      return yield* sharedStarts.withLock(checkout, Effect.gen(function* () {
        // Another concurrent call may have committed the very same command.
        if (yield* threadManagement.hasReceipt(commandId)) return yield* dispatch;
        const threads = yield* threadManagement.listProjectThreads({
          projectId: parent.projectId, includeSubagents: true, unsettledOnly: true,
        }).pipe(Effect.mapError(threadManagementFailure));
        for (const thread of threads) {
          if (thread.id === parent.id || thread.id.startsWith("tot-project-bot:") ||
              thread.deletedAt || thread.archivedAt) continue;
          const status = thread.activityRunStatus ?? thread.status;
          if (!thread.activeRunId && !thread.pendingRuntimeRequest && !thread.heldQueueCount &&
              !thread.pendingBackgroundTasks?.length &&
              !["preparing", "starting", "running", "waiting", "queued"].includes(status)) continue;
          if (status === "preparing" && !thread.worktreePath && thread.activeRunId) {
            const active = yield* threadManagement.getThreadRecords(thread.id, ["runs"], {
              runIds: [thread.activeRunId],
            }).pipe(Effect.mapError(threadManagementFailure));
            if (active.runs.some((run) => run.id === thread.activeRunId &&
                run.workspacePreparation?.type === "worktree")) continue;
          }
          if ((yield* checkoutPath(thread.worktreePath ?? root)) === checkout)
            return yield* failure("invalid_request",
              `Checkout busy with thread ${thread.id}. Continue its owner, wait for handback, or choose an isolated committed base. No worker was started.`);
        }
        return yield* dispatch;
      }));
    });
  }
  function withWorkerFiles<A, E extends Orchestrator.OrchestratorV2Error | ThreadManagementService.ThreadManagementError>(
    threadId: string,
    attachments: readonly ChatAttachment[],
    dispatch: (copies: readonly ChatAttachment[]) => Effect.Effect<A, E>,
    accepted: (result: A) => readonly ChatAttachment[],
  ): Effect.Effect<A, E | OrchestratorMcpFailure | AttachmentClaimError> {
    if (!attachments.length) return dispatch([]);
    if (Option.isNone(storage) || Option.isNone(fs))
      return Effect.fail(failure("orchestration_error", "Worker attachment storage is unavailable."));
    return forwardWorkerFiles(threadId, attachments, dispatch, accepted).pipe(
      Effect.provideService(ServerConfig.ServerConfig, storage.value),
      Effect.provideService(FileSystem.FileSystem, fs.value),
    );
  }

  const projectWorkerInputs = Effect.fnUntraced(function* (
    threadId: ThreadId,
    runId: RunId,
    input: Pick<OrchestratorMcpDelegateTaskInput, "workerInputId" | "workerAssignmentSender" | "userEvidence" | "attachmentNames">,
    worker?: OrchestrationV2ThreadShell,
  ) {
    const readInputs = (id: RunId) => threadManagement.getThreadRecords(threadId, ["runs", "messages", "turnItems"], {
      runIds: [id], messageRunIds: [id], messageRoles: ["user"], turnItemRunIds: [id], turnItemTypes: ["user_message"],
    }).pipe(Effect.mapError(threadManagementFailure));
    // A live steer shares the original run. Match the accepted input order used
    // by projectBotBinding, never a union of permissions across that run.
    const latestUser = ({ messages, turnItems }: Pick<OrchestrationV2ThreadProjection, "messages" | "turnItems">) => {
      const users = messages.filter(message => !message.notification && !message.delegatedCompletion &&
        !message.scheduledTaskId && (message.createdBy === "user" ||
          (message.createdBy === "agent" && message.creationSource === "server" &&
            message.context?.totProjectHandoff && message.senderThreadId?.startsWith("tot-project-bot:"))));
      const ids = new Set(users.map(m => m.id));
      const latest = (turnItems ?? []).filter(item => item.type === "user_message" && ids.has(item.messageId))
        .sort((a, b) => b.ordinal - a.ordinal)[0];
      return latest?.type === "user_message" ? users.find(m => m.id === latest.messageId) : users.at(-1);
    };
    let records = yield* readInputs(runId);
    let selected = latestUser(records);
    // Each correction gets a new task ID. Follow only server completion inputs
    // for this worker, moving strictly backwards in both run histories.
    if (!selected && worker?.latestRunId) {
      let current = records.runs.find(run => run.id === runId);
      let before: number | undefined;
      let history: readonly OrchestrationV2Run[] | undefined;
      while (!selected && current?.userMessageId) {
        const { id, userMessageId } = current;
        const wake = records.messages.find(message => message.id === userMessageId &&
          message.runId === id && message.createdBy === "agent" && message.creationSource === "server");
        const completion = wake?.delegatedCompletion;
        if (!completion || completion.parentRunId === current.id) break;
        const { subagents } = yield* loadTasks(threadId, completion.taskIds);
        const owners = new Set(subagents.filter(item => completion.taskIds.includes(item.id) &&
          item.origin === "app_owned" && item.threadId === threadId &&
          item.runId === completion.parentRunId && item.childThreadId === worker.id &&
          item.completionDelivery?.state !== "disposed").map(item => item.id));
        if (!owners.size) break;
        // Keep a single completion lookup bounded. Read older runs only if
        // the parent itself turns out to be another completion.
        const runs = history ?? (yield* threadManagement.getThreadRecords(worker.id, ["runs"],
          before === undefined ? { runIds: [worker.latestRunId] } : {},
        ).pipe(Effect.mapError(threadManagementFailure))).runs;
        if (before !== undefined) history = runs;
        const owner = runs.findLast(run => {
          if (before === undefined ? run.id !== worker.latestRunId : run.ordinal >= before) return false;
          // Initial runs can carry the assignment only on the thread fork.
          const taskId = run.delegatedTaskId ??
            (run.ordinal === 1 && worker.forkedFrom?.type === "node" ? worker.forkedFrom.nodeId : undefined);
          return taskId !== undefined && owners.has(taskId);
        });
        if (!owner) break;
        before = owner.ordinal;
        records = yield* readInputs(completion.parentRunId);
        const parent = records.runs.find(run => run.id === completion.parentRunId);
        if (!parent || parent.ordinal >= current.ordinal) break;
        current = parent;
        selected = latestUser(records);
      }
    }
    if (input.workerInputId && input.workerInputId !== selected?.id)
      return yield* failure("invalid_request", "The active user request changed. Check its latest instructions.");
    // Only the host can supply the sender from a delivered assignment receipt.
    const relayed = selected?.createdBy === "agent";
    if (relayed && (selected?.context?.totProjectQuestion || !input.workerInputId ||
        !input.workerAssignmentSender || input.workerAssignmentSender !== selected?.senderThreadId ||
        input.workerAssignmentSender === threadId))
      return yield* failure("invalid_request", "This project assignment has no matching delivery receipt.");
    // Resolve only stored files from the active user input, never paths or
    // attachment metadata supplied by the model or a previous completion.
    const attachments: ChatAttachment[] = [];
    if (input.attachmentNames) {
      const files = selected?.attachments ?? [];
      for (const name of new Set(input.attachmentNames)) {
        const matches = files.filter(file => file.name === name || file.id === name);
        if (matches.length !== 1) return yield* failure("invalid_request",
          "Choose a unique attachment name or ID from this request.");
        const { id, type, name: fileName, mimeType, sizeBytes } = matches[0]!;
        if (!attachments.some(file => file.id === id))
          attachments.push({ id, type, name: fileName, mimeType, sizeBytes });
      }
      const error = getProviderAttachmentLimitError(attachments);
      if (error) return yield* failure("invalid_request", error);
    }
    if (!input.userEvidence) return { evidence: "", attachments };
    const verified = selected ? [selected] : [];
    const excerpts = input.userEvidence;
    const evidence = yield* Effect.try({
      try: () => {
        const requests = verified.flatMap((message) => {
          if (relayed) return [message.text];
          if (!message.context?.totProjectHandoff) return [legacyProjectBotMessageText(message.text)];
          const lines = message.context.totProjectHandoff.userEvidence;
          return typeof lines === "string" ? [lines] : lines ?? [];
        });
        const attachmentSource = selected?.attachments?.length ? (relayed ? "redirect" : "direct") : undefined;
        return workerUserEvidence(excerpts, requests, attachmentSource);
      },
      catch: (error) => failure("invalid_request", errorMessage(error)),
    });
    return { evidence, attachments };
  });

  const resolveProjectTarget = (
    parent: Pick<OrchestrationV2ThreadProjection, "thread"> | undefined,
    projectId: ProjectId | undefined,
  ) =>
    projectId !== undefined
      ? Effect.succeed(projectId)
      : parent !== undefined
        ? Effect.succeed(parent.thread.projectId)
        : Effect.fail(
            failure(
              "target_required",
              "Pass projectId: this MCP client is not running inside a T3 thread.",
            ),
          );

  const loadTargetThread = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const shell = yield* threadManagement
        .getThreadShell(threadId)
        .pipe(Effect.mapError(threadManagementFailure));
      if (shell === null || shell.deletedAt !== null) {
        return yield* failure("thread_not_found", `Thread ${threadId} was not found.`);
      }
      return yield* loadProjectThread(shell.projectId, threadId);
    });

  const loadScopedThread = (scope: McpInvocationScope, threadId: ThreadId) =>
    Effect.gen(function* () {
      const caller = yield* loadCaller(scope);
      const target =
        caller.parent !== undefined && threadId === caller.parent.thread.id
          ? caller.parent
          : yield* loadTargetThread(threadId);
      return { ...caller, target } as const;
    });

  /**
   * A thread caller writes to another thread only while its own run is live,
   * so a credential that outlived its session cannot reach across threads.
   */
  const assertLiveCallerForOtherThread = (
    scope: McpInvocationScope,
    parent: Pick<OrchestrationV2ThreadProjection, "thread" | "runs"> | undefined,
    target: { readonly thread: Pick<OrchestrationV2ThreadProjection["thread"], "id"> },
  ) =>
    parent === undefined || target.thread.id === parent.thread.id
      ? Effect.void
      : assertLiveCaller(scope, parent);

  const assertLiveCallerForOtherProject = (
    scope: McpInvocationScope,
    parent: Pick<OrchestrationV2ThreadProjection, "thread" | "runs"> | undefined,
    projectId: ProjectId,
  ) =>
    parent === undefined || projectId === parent.thread.projectId
      ? Effect.void
      : assertLiveCaller(scope, parent);

  const assertLiveCaller = (
    scope: McpInvocationScope,
    parent: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
  ) => {
    const notActive = failure(
      "parent_not_active",
      "The calling provider no longer owns an active thread run.",
    );
    const activeRun = ThreadManagementService.latestActiveRun(parent);
    if (parent.thread.archivedAt === null && activeRun === undefined) {
      // Decide from this one fresh snapshot: a run may have started since `parent` was read.
      return threadManagement.getThreadShell(parent.thread.id).pipe(
        Effect.mapError(threadManagementFailure),
        Effect.flatMap((shell) =>
          isLiveCallerShell(shell, scope.thread?.providerInstanceId)
            ? Effect.void
            : Effect.fail(notActive),
        ),
      );
    }
    return parent.thread.archivedAt !== null ||
      activeRun === undefined ||
      activeRun.providerInstanceId !== scope.thread?.providerInstanceId
      ? Effect.fail(notActive)
      : Effect.void;
  };

  const loadReadableThread = (
    scope: McpInvocationScope,
    threadId: ThreadId,
    options?: {
      readonly recentRunLimit?: number;
      readonly keepRunIds?: ReadonlyArray<RunId>;
    },
  ) =>
    Effect.gen(function* () {
      const { parent } = yield* loadCaller(scope);
      const shell = yield* threadManagement
        .getThreadShell(threadId)
        .pipe(Effect.mapError(threadManagementFailure));
      if (shell === null || shell.deletedAt !== null) {
        return yield* failure("thread_not_found", `Thread ${threadId} is no longer available.`);
      }
      const recentRunLimit = options?.recentRunLimit;
      const [target, runCount] = yield* Effect.all([
        threadManagement
          .getProjectThreadRecords(
            { projectId: shell.projectId, threadId },
            ["runs", "runtimeRequests"],
            {
              runtimeRequestStatuses: ["pending"],
              ...(recentRunLimit === undefined ? {} : { recentRunLimit }),
              ...(options?.keepRunIds?.length ? { runIds: options.keepRunIds } : {}),
            },
          )
          .pipe(Effect.mapError(threadManagementFailure)),
        recentRunLimit === undefined
          ? Effect.succeed<number | undefined>(undefined)
          : threadManagement
              .getRunCount(threadId)
              .pipe(Effect.mapError(threadManagementFailure)),
      ]);
      return {
        parent,
        target: { ...target, contextTransfers: [] as ReadonlyArray<OrchestrationV2ContextTransfer> },
        shell,
        runCount: runCount ?? target.runs.length,
      } as const;
    });

  const loadProviders = providerRegistry.getProviders;

  const loadOrchestrationCapableInstanceIds = () =>
    providerAdapters.list().pipe(Effect.map((instanceIds) => new Set(instanceIds)));

  /**
   * Provider snapshots only re-probe while a client is in the foreground, so an
   * unattended agent can see a provider as unavailable after it was fixed.
   * Re-probe the requested instance once before refusing it.
   */
  const assertTargetEnabledForProject = (
    parent: Pick<OrchestrationV2ThreadProjection, "thread">,
    commandId: CommandId,
    target: ResolvedTarget,
  ) =>
    threadManagement
      .assertProviderInstanceEnabled({
        projectId: parent.thread.projectId,
        commandId,
        instanceId: target.modelSelection.instanceId,
      })
      .pipe(Effect.mapError(threadManagementFailure));

  const resolveTargetRechecking = (input: Parameters<typeof resolveTarget>[0]) => {
    const instanceId =
      input.target?.providerInstanceId ??
      (input.target?.driverKind === undefined
        ? input.parent.thread.modelSelection.instanceId
        : undefined);
    const resolved = resolveTarget(input);
    if (instanceId === undefined) return resolved;
    return resolved.pipe(
      Effect.catchIf(
        (error) => error.code === "provider_unavailable",
        () =>
          providerRegistry
            .refreshInstance(instanceId)
            .pipe(Effect.flatMap((providers) => resolveTarget({ ...input, providers }))),
      ),
    );
  };

  const resolveTarget = (input: {
    readonly parent: Pick<OrchestrationV2ThreadProjection, "thread">;
    readonly target: OrchestratorMcpTarget | undefined;
    readonly providers: ReadonlyArray<ServerProvider>;
  }): Effect.Effect<ResolvedTarget, OrchestratorMcpFailure> =>
    Effect.gen(function* () {
      const requestedInstanceId = input.target?.providerInstanceId;
      const requestedDriver = input.target?.driverKind;
      const orchestrationCapableInstanceIds = yield* loadOrchestrationCapableInstanceIds();
      let instanceId = requestedInstanceId;

      if (instanceId === undefined && requestedDriver !== undefined) {
        const candidates = input.providers.filter(
          (provider) =>
            provider.driver === requestedDriver &&
            orchestrationCapableInstanceIds.has(provider.instanceId),
        );
        if (candidates.length === 0) {
          return yield* failure(
            "provider_unavailable",
            `No V2 provider adapter is registered for driver ${requestedDriver}.`,
          );
        }
        const healthyCandidates = candidates.filter(
          (candidate) => providerConstraints(candidate, true).length === 0,
        );
        const inheritedCandidate = healthyCandidates.find(
          (candidate) => candidate.instanceId === input.parent.thread.modelSelection.instanceId,
        );
        const orderedCandidates = [
          ...(inheritedCandidate === undefined ? [] : [inheritedCandidate]),
          ...healthyCandidates.filter((candidate) => candidate !== inheritedCandidate),
        ];
        // Instances of the same driver may use different accounts and model catalogs.
        // Prefer a known match over an unprobed catalog, including on the parent's driver.
        const requested = input.target;
        const matches = (candidate: ServerProvider) => {
          const model = requested?.model ?? (candidate.instanceId === input.parent.thread.modelSelection.instanceId
            ? input.parent.thread.modelSelection.model : candidate.models[0]?.slug);
          const advertised = candidate.models.find((item) => item.slug === model);
          return advertised !== undefined && (!requested?.options ||
            !invalidOptionSelections(requested.options, advertised.capabilities?.optionDescriptors).length);
        };
        if (requested?.model || requested?.options?.length)
          orderedCandidates.sort((a, b) => Number(matches(b)) - Number(matches(a)));
        for (const candidate of orderedCandidates) {
          const enabledForProject = yield* threadManagement.isProviderInstanceEnabledForProject({
            projectId: input.parent.thread.projectId,
            instanceId: candidate.instanceId,
          });
          if (enabledForProject) {
            instanceId = candidate.instanceId;
            break;
          }
        }
        if (instanceId === undefined) {
          return yield* failure(
            "provider_unavailable",
            healthyCandidates.length === 0
              ? `No available V2 provider instance for driver ${requestedDriver}.`
              : `No instance of driver ${requestedDriver} is enabled for this project.`,
          );
        }
      }
      instanceId ??= input.parent.thread.modelSelection.instanceId;

      const provider = input.providers.find((candidate) => candidate.instanceId === instanceId);
      if (provider === undefined) {
        return yield* failure(
          "provider_unavailable",
          `Provider instance ${instanceId} is not registered.`,
        );
      }
      if (requestedDriver !== undefined && provider.driver !== requestedDriver) {
        return yield* failure(
          "invalid_request",
          `Provider instance ${instanceId} uses driver ${provider.driver}, not ${requestedDriver}.`,
        );
      }
      const constraints = providerConstraints(
        provider,
        orchestrationCapableInstanceIds.has(provider.instanceId),
      );
      if (constraints.length > 0) {
        return yield* failure(
          "provider_unavailable",
          `Provider ${instanceId} cannot run a child task: ${constraints.join(" ")}`,
        );
      }

      const inheritedSelection = input.parent.thread.modelSelection;
      const requestedModel = input.target?.model;
      const model =
        requestedModel ??
        (instanceId === inheritedSelection.instanceId
          ? inheritedSelection.model
          : provider?.models[0]?.slug);
      if (model === undefined) {
        return yield* failure(
          "model_unavailable",
          `Provider ${instanceId} has no model available for inheritance.`,
        );
      }
      if (
        requestedModel !== undefined &&
        provider !== undefined &&
        provider.models.length > 0 &&
        !provider.models.some((candidate) => candidate.slug === requestedModel)
      ) {
        return yield* failure(
          "model_unavailable",
          `Model ${requestedModel} is not advertised by provider ${instanceId}.`,
        );
      }

      const requestedOptions = input.target?.options;
      if (requestedOptions !== undefined) {
        const descriptors = provider.models.find((candidate) => candidate.slug === model)
          ?.capabilities?.optionDescriptors;
        const invalid = invalidOptionSelections(requestedOptions, descriptors);
        if (invalid.length > 0) {
          return yield* failure(
            "invalid_request",
            `Model ${model} on provider ${instanceId} rejected options: ${invalid.join(" ")}`,
          );
        }
      }

      return {
        modelSelection:
          instanceId === inheritedSelection.instanceId &&
          model === inheritedSelection.model &&
          requestedOptions === undefined
            ? inheritedSelection
            : requestedOptions === undefined
              ? { instanceId, model }
              : { instanceId, model, options: requestedOptions },
        supportedRuntimeModes: provider.supportedRuntimeModes,
      };
    });

  const requestKey = (clientRequestId: string | undefined): Effect.Effect<string> =>
    clientRequestId === undefined
      ? crypto.randomUUIDv4().pipe(Effect.orDie)
      : Effect.succeed(clientRequestId);

  const readTask = (
    scope: McpThreadInvocationScope,
    taskId: NodeId,
    waitTimedOut = false,
    acknowledgeTerminal = false,
    acknowledgementOperation = "task-status-acknowledge",
  ): Effect.Effect<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure> =>
    Effect.gen(function* () {
      yield* requireCapability(scope);
      const parentProjection = yield* loadTasks(scope.thread.threadId, [taskId]);
      const task = parentProjection.subagents.find(
        (candidate) =>
          candidate.id === taskId &&
          candidate.origin === "app_owned" &&
          candidate.threadId === scope.thread.threadId,
      );
      if (task === undefined || task.childThreadId === null) {
        return yield* failure(
          "task_not_found",
          `Delegated task ${taskId} does not belong to thread ${scope.thread.threadId}.`,
        );
      }
      const childControls = yield* threadManagement
        .getThreadRecords(
          task.childThreadId,
          [
            "runs",
            "messages",
            "contextTransfers",
            "subagents",
            "providerThreads",
            "runtimeRequests",
          ],
          { messageRoles: ["user"] },
        )
        .pipe(Effect.mapError(threadManagementFailure));
      const childRun = delegatedTaskRun(childControls, task);
      const terminalRun = latestTerminalResultRun(childControls, childRun);
      const progress = delegatedTaskProgress(childControls);
      const taskResultRun =
        childRun?.delegatedTaskId === task.id
          ? childControls.runs
              .filter((run) => run.delegatedTaskId === task.id)
              .toSorted((a, b) => b.ordinal - a.ordinal)[0]
          : progress.resultRun;
      const taskWorkState =
        childRun?.delegatedTaskId === task.id
          ? isTerminalTaskStatus(taskStatusForRun(taskResultRun))
            ? "result_available"
            : "working"
          : progress.state;
      const resultRunIds = [
        ...new Set(
          [taskResultRun?.id, terminalRun?.id].filter((id): id is RunId => id !== undefined),
        ),
      ];
      const resultRecords = yield* threadManagement
        .getThreadRecords(task.childThreadId, ["messages", "turnItems"], {
          messageRoles: ["assistant"],
          messageRunIds: resultRunIds,
          turnItemRunIds: resultRunIds,
          turnItemTypes: ["assistant_message", "error"],
        })
        .pipe(Effect.mapError(threadManagementFailure));
      const childProjection = {
        ...childControls,
        messages: [...childControls.messages, ...resultRecords.messages],
        turnItems: resultRecords.turnItems,
      };
      const heldForRestart =
        task.result === null &&
        taskWorkState === "result_available" &&
        (yield* threadManagement
          .delegatedTaskResultPending(task.childThreadId, childRun?.delegatedTaskId)
          .pipe(Effect.mapError(threadManagementFailure)));
      const workState =
        task.result !== null ? "result_available" : heldForRestart ? "working" : taskWorkState;
      const runStatus = taskStatusForRun(taskResultRun ?? childRun);
      const status =
        task.result !== null
          ? taskStatusForRun(
              task.status === "completed" ||
                task.status === "failed" ||
                task.status === "cancelled" ||
                task.status === "interrupted"
                ? { status: task.status }
                : childRun,
            )
          : workState === "result_available" || runStatus === "queued" || runStatus === "waiting"
            ? runStatus
            : "running";
      const providerFailure =
        status === "failed"
          ? latestRootProviderFailure(taskResultRun ?? childRun ?? null, childProjection.turnItems)
          : null;
      const usageLimitResetAt = providerFailure?.class === "usage_limit" ? providerFailure.resetAt : null;
      const derivedResult =
        task.result !== null
          ? task.result
          : taskResultRun !== undefined && isTerminalTaskStatus(status)
            ? subagentResultForRun(childProjection, taskResultRun).text
            : null;
      const resultTransfers = childControls.contextTransfers.filter(
        (transfer) =>
          transfer.type === "subagent_result" &&
          transfer.sourceThreadId === task.childThreadId &&
          transfer.targetThreadId === scope.thread.threadId,
      );
      const resultTransferForRun = (run: OrchestrationV2Run | undefined) =>
        !canExposeTaskRunResult(run)
          ? null
          : (resultTransfers.find((transfer) => transfer.sourcePoint.runId === run.id) ??
            (run.id === childRun?.id
              ? resultTransfers.find((transfer) => transfer.sourcePoint.runId === undefined)
              : undefined) ??
            null);
      const resultTransfer = taskResultTransfer(scope.thread.threadId, childProjection, task) ?? null;
      const terminalStatus = terminalRun === undefined ? null : taskStatusForRun(terminalRun);
      const response = {
        taskId: task.id,
        childThreadId: task.childThreadId,
        childRunId: childRun?.id ?? null,
        childNodeId: task.id,
        status,
        workState,
        hasPendingChildRuns: hasPendingChildRuns(childProjection, childRun),
        providerInstanceId: task.providerInstanceId,
        model: task.model,
        summary: derivedResult,
        ...(workState === "result_available" && task.nativeFailureEvidence &&
            canExposeTaskRunResult(taskResultRun) && task.nativeFailureEvidence.runId === taskResultRun.id
          ? { nativeFailureEvidence: task.nativeFailureEvidence } : {}),
        ...(usageLimitResetAt ? { usageLimitResetAt } : {}),
        resultContextTransferId: resultTransfer?.id ?? null,
        latestTerminalRunId: terminalRun?.id ?? null,
        latestTerminalStatus:
          terminalStatus !== null && isTerminalTaskStatus(terminalStatus) ? terminalStatus : null,
        latestTerminalSummary: canExposeTaskRunResult(terminalRun)
          ? terminalRun.id === childRun?.id
            ? derivedResult
            : subagentResultForRun(childProjection, terminalRun).text
          : null,
        latestTerminalResultContextTransferId: resultTransferForRun(terminalRun)?.id ?? null,
        hasPendingQuestion:
          !isTerminalTaskStatus(status) &&
          childControls.runtimeRequests.some(
            (request) =>
              request.kind === "user_input" &&
              request.status === "pending" &&
              request.responseCapability.type === "live",
          ),
        waitTimedOut,
      } satisfies OrchestratorMcpDelegateTaskResult;
      if (
        acknowledgeTerminal &&
        isTerminalTaskStatus(status) &&
        task.completionDelivery?.state !== "acknowledged" &&
        task.completionDelivery?.state !== "disposed"
      ) {
        const observingParent = yield* loadCallerRecords(scope.thread.threadId);
        const observingRun = ThreadManagementService.latestActiveRun(observingParent);
        const acknowledgementRequestKey = yield* requestKey(undefined);
        yield* threadManagement
          .dispatch({
            type: "delegated_task.completion-delivery.acknowledge",
            commandId: stableCommandId({
              scope,
              requestKey: acknowledgementRequestKey,
              operation: acknowledgementOperation,
            }),
            parentThreadId: scope.thread.threadId,
            taskId,
            observedByRunId:
              observingRun?.providerInstanceId === scope.thread.providerInstanceId
                ? observingRun.id
                : null,
          })
          .pipe(
            Effect.mapError((error) =>
              failure(
                "orchestration_error",
                `Unable to acknowledge delegated task ${taskId}: ${errorMessage(error)}`,
              ),
            ),
          );
      }
      return response;
    });

  const waitForTask = (scope: McpThreadInvocationScope, taskId: NodeId, timeoutMs: number) =>
    Effect.gen(function* () {
      const streamError = (error: unknown) =>
        failure(
          "orchestration_error",
          `Unable to watch delegated task ${taskId}: ${errorMessage(error)}`,
        );
      // Sequences are global, so one cursor taken before the first read
      // replays anything either thread records after it.
      const afterSequence = yield* threadManagement
        .getThreadEventSequence(scope.thread.threadId)
        .pipe(Effect.mapError(streamError));
      const initial = yield* readTask(scope, taskId, false, true);
      if (initial.hasPendingQuestion || isTerminalTaskStatus(initial.status)) {
        return Option.some(initial);
      }
      // One stream per event type, so transcript events never fill a buffer.
      return yield* Stream.mergeAll(
        TASK_WAKE_EVENTS.map(({ thread, eventType }) =>
          threadManagement.streamStoredEventsFrom({
            threadId: thread === "parent" ? scope.thread.threadId : initial.childThreadId,
            afterSequence,
            eventType,
          }),
        ),
        { concurrency: "unbounded" },
      ).pipe(
        Stream.mapError(streamError),
        Stream.mapEffect(() => readTask(scope, taskId, false, true)),
        Stream.filter((result) => result.hasPendingQuestion || isTerminalTaskStatus(result.status)),
        Stream.runHead,
      );
    }).pipe(Effect.timeoutOption(Duration.millis(timeoutMs)), Effect.map(Option.flatten));

  const delegationResult = Effect.fnUntraced(function* (
    scope: McpThreadInvocationScope, input: OrchestratorMcpDelegateTaskInput, taskId: NodeId, key: string,
  ) {
    if (input.mode !== "wait") {
      return yield* readTask(scope, taskId, false, true);
    }
    const timeoutMs = Math.min(
      MAX_WAIT_TIMEOUT_MS,
      Math.max(1, input.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS),
    );
    const waited = yield* waitForTask(scope, taskId, timeoutMs);
    if (Option.isSome(waited) && isTerminalTaskStatus(waited.value.status)) {
      return waited.value;
    }
    // An incomplete wait gives up delivery: upgrade so a later terminal
    // wakes the parent even mid-turn.
    yield* threadManagement
      .dispatch({
        type: "delegated_task.wake-policy",
        commandId: stableCommandId({
          scope,
          requestKey: key,
          operation: "delegate-task-wake-policy",
        }),
        parentThreadId: scope.thread.threadId,
        taskId,
        completionWake: "always",
      })
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("orchestrator-mcp.delegate-task.wake-policy-failed", {
            taskId,
            outcome:
              error._tag === "OrchestratorCommandPreviouslyRejectedError"
                ? "previously_rejected"
                : "dispatch_failed",
            error,
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestrator-mcp.delegate-task.wake-policy-failed", {
            taskId,
            outcome: "defect",
            cause,
          }),
        ),
      );
    return yield* readTask(scope, taskId, Option.isNone(waited), true);
  });

  const scheduledTaskRunModes = (task: ScheduledTask) =>
    Effect.gen(function* () {
      const modes = [{ runtimeMode: task.runtimeMode, interactionMode: task.interactionMode }];
      if (task.threadId === null) return modes;
      const bound = yield* threadManagement
        .getThreadShell(task.threadId)
        .pipe(Effect.mapError(threadManagementFailure));
      return bound === null || bound.deletedAt !== null ? modes : [...modes, bound];
    });

  const withinLimits = (
    limits: {
      readonly runtimeMode: RuntimeMode;
      readonly interactionMode: ProviderInteractionMode;
    },
    modes: { readonly runtimeMode: RuntimeMode; readonly interactionMode: ProviderInteractionMode },
  ) =>
    runtimeModeRank(modes.runtimeMode) <= runtimeModeRank(limits.runtimeMode) &&
    interactionModeRank(modes.interactionMode) <= interactionModeRank(limits.interactionMode);

  /**
   * Its webhook URL starts runs, so only a caller that may start one sees it: never a client
   * approved for read-only access, and a thread caller only with a live turn, at modes covering
   * every mode the task runs at.
   */
  const summarizeScheduledTask = (
    scope: McpInvocationScope,
    caller: {
      readonly parent: Pick<OrchestrationV2ThreadProjection, "thread" | "runs"> | undefined;
      readonly limits: {
        readonly runtimeMode: RuntimeMode;
        readonly interactionMode: ProviderInteractionMode;
      };
    },
    task: ScheduledTask,
  ) =>
    Effect.gen(function* () {
      const live =
        caller.parent === undefined
          ? scope.client?.access !== "read-only"
          : Exit.isSuccess(yield* Effect.exit(assertLiveCaller(scope, caller.parent)));
      const modes = yield* scheduledTaskRunModes(task).pipe(Effect.option);
      return scheduledTaskSummary(
        task,
        live &&
          Option.isSome(modes) &&
          modes.value.every((mode) => withinLimits(caller.limits, mode)),
      );
    });

  /**
   * A scheduled task the caller may change: one whose runs execute at modes no
   * broader than the caller's own, so editing its prompt cannot run work above
   * the caller's limits.
   */
  const loadScheduledTask = (
    scheduledTaskId: ScheduledTask["id"],
    limits: {
      readonly runtimeMode: RuntimeMode;
      readonly interactionMode: ProviderInteractionMode;
    },
  ): Effect.Effect<ScheduledTask, OrchestratorMcpFailure> =>
    Effect.gen(function* () {
      const { tasks } = yield* scheduledTasks
        .list()
        .pipe(
          Effect.mapError((error) =>
            failure("orchestration_error", `Could not load scheduled task: ${error.message}`),
          ),
        );
      const task = tasks.find((candidate) => candidate.id === scheduledTaskId);
      if (task === undefined) {
        return yield* failure("task_not_found", `Scheduled task ${scheduledTaskId} was not found.`);
      }
      for (const modes of yield* scheduledTaskRunModes(task)) {
        yield* resolveRuntimeMode(limits.runtimeMode, modes.runtimeMode);
        yield* resolveInteractionMode(limits.interactionMode, modes.interactionMode);
      }
      return task;
    });

  return OrchestratorMcpService.of({
    scheduleTask: (scope, input) =>
      Effect.gen(function* () {
        const { parent, limits } = yield* loadCaller(scope);
        const projectId = yield* resolveProjectTarget(parent, input.projectId);
        yield* assertLiveCallerForOtherProject(scope, parent, projectId);
        const project = yield* requireProject(projectId);
        const bindToCurrentThread =
          input.bindToCurrentThread ??
          (parent !== undefined && parent.thread.projectId === projectId);
        if (
          bindToCurrentThread &&
          (parent === undefined || parent.thread.projectId !== projectId)
        ) {
          return yield* failure(
            "invalid_request",
            parent === undefined
              ? "bindToCurrentThread needs an agent running inside a T3 thread."
              : "bindToCurrentThread binds to this thread, which belongs to a different project.",
          );
        }
        const modelSelection =
          parent?.thread.modelSelection ?? (yield* projectDefaultModelSelection(project));
        const derivedTitle = input.prompt.split("\n")[0]?.trim() ?? "";
        const title =
          input.title ?? (derivedTitle.length > 0 ? derivedTitle.slice(0, 80) : "Scheduled task");
        const upsertInput: ScheduledTaskUpsertInput = {
          title,
          prompt: input.prompt,
          enabled: input.enabled ?? true,
          schedule: input.schedule,
          projectId,
          threadId: bindToCurrentThread && parent !== undefined ? parent.thread.id : null,
          workspaceStrategy: scheduledTaskWorkspaceStrategy(bindToCurrentThread),
          modelSelection,
          runtimeMode: limits.runtimeMode,
          interactionMode: limits.interactionMode,
          createdBy: "agent",
          creationSource: "mcp",
          // Scope the idempotency key by provider session so two callers
          // reusing the same clientRequestId cannot collide on one task row.
          ...(input.clientRequestId === undefined
            ? {}
            : {
                commandId: stableCommandId({
                  scope,
                  requestKey: input.clientRequestId,
                  operation: "schedule-task",
                }),
              }),
        };
        const { task } = yield* scheduledTasks
          .upsert(upsertInput)
          .pipe(
            Effect.mapError((error) =>
              failure("orchestration_error", `Could not schedule task: ${error.message}`),
            ),
          );
        return yield* summarizeScheduledTask(scope, { parent, limits }, task);
      }),
    listScheduledTasks: (scope, input) =>
      Effect.gen(function* () {
        const { parent, limits } = yield* loadCaller(scope);
        const projectId = input.projectId ?? parent?.thread.projectId;
        const { tasks } = yield* scheduledTasks
          .list()
          .pipe(
            Effect.mapError((error) =>
              failure("orchestration_error", `Could not list scheduled tasks: ${error.message}`),
            ),
          );
        return {
          tasks: yield* Effect.forEach(
            tasks.filter((task) => projectId === undefined || task.projectId === projectId),
            (task) => summarizeScheduledTask(scope, { parent, limits }, task),
          ),
        };
      }),
    updateScheduledTask: (scope, input) =>
      Effect.gen(function* () {
        const { parent, limits } = yield* loadCaller(scope);
        const existing = yield* loadScheduledTask(input.scheduledTaskId, limits);
        yield* assertLiveCallerForOtherProject(scope, parent, existing.projectId);
        if (
          input.bindToCurrentThread === true &&
          (parent === undefined || parent.thread.projectId !== existing.projectId)
        ) {
          return yield* failure(
            "invalid_request",
            parent === undefined
              ? "bindToCurrentThread needs an agent running inside a T3 thread."
              : "bindToCurrentThread binds to this thread, which belongs to a different project.",
          );
        }
        const threadId =
          input.bindToCurrentThread === undefined
            ? existing.threadId
            : input.bindToCurrentThread && parent !== undefined
              ? parent.thread.id
              : null;
        // Rebinding changes where runs execute, so the workspace strategy must
        // follow: unbinding a root-strategy task would otherwise run loose
        // prompts in the shared project checkout.
        const workspaceStrategy =
          input.bindToCurrentThread === undefined
            ? existing.workspaceStrategy
            : scheduledTaskWorkspaceStrategy(input.bindToCurrentThread);
        const upsertInput: ScheduledTaskUpsertInput = {
          id: existing.id,
          title: input.title ?? existing.title,
          prompt: input.prompt ?? existing.prompt,
          enabled: input.enabled ?? existing.enabled,
          schedule: input.schedule ?? existing.schedule,
          projectId: existing.projectId,
          threadId,
          workspaceStrategy,
          modelSelection: existing.modelSelection,
          runtimeMode: existing.runtimeMode,
          interactionMode: existing.interactionMode,
          createdBy: existing.createdBy,
          creationSource: existing.creationSource,
        };
        const { task } = yield* scheduledTasks
          .upsert(upsertInput)
          .pipe(
            Effect.mapError((error) =>
              failure("orchestration_error", `Could not update scheduled task: ${error.message}`),
            ),
          );
        return yield* summarizeScheduledTask(scope, { parent, limits }, task);
      }),
    deleteScheduledTask: (scope, input) =>
      Effect.gen(function* () {
        const { parent, limits } = yield* loadCaller(scope);
        const existing = yield* loadScheduledTask(input.scheduledTaskId, limits);
        yield* assertLiveCallerForOtherProject(scope, parent, existing.projectId);
        yield* scheduledTasks
          .delete({ id: existing.id })
          .pipe(
            Effect.mapError((error) =>
              failure("orchestration_error", `Could not delete scheduled task: ${error.message}`),
            ),
          );
        return { scheduledTaskId: existing.id, deleted: true };
      }),
    requestSecret: (scope, input) =>
      Effect.gen(function* () {
        const { scope: threadScope, parent } = yield* loadThreadCaller(scope, "request_secret");
        const threadId = threadScope.thread.threadId;
        const run = ThreadManagementService.latestActiveRun(parent);
        if (
          run === undefined ||
          run.rootNodeId === null ||
          run.providerInstanceId !== threadScope.thread.providerInstanceId
        ) {
          return yield* failure(
            "parent_not_active",
            "Asking for a secret requires an active run owned by this MCP provider session.",
          );
        }
        const runId = run.id;
        const nodeId = run.rootNodeId;
        const key = yield* requestKey(input.clientRequestId);
        const turnItemId = TurnItemId.make(
          `turn-item:secret-request:${stablePart(threadId)}:${stablePart(key)}`,
        );
        const record = (secretStatus: "pending" | "cancelled") =>
          threadManagement
            .dispatch({
              type: "secret_request.record",
              commandId: stableCommandId({
                scope,
                requestKey: key,
                operation: `secret-${secretStatus}`,
              }),
              threadId: threadId,
              runId,
              nodeId,
              turnItemId,
              label: input.label,
              reason: input.reason,
              ...(input.placeholder === undefined ? {} : { placeholder: input.placeholder }),
              secretStatus,
            })
            .pipe(
              Effect.mapError((error) =>
                failure(
                  "orchestration_error",
                  `Could not record the secret request: ${errorMessage(error)}`,
                ),
              ),
            );
        yield* record("pending");
        // Only this call can hand the agent its ref, so the card must not
        // outlive it: a timeout, a failed wait or an aborted call closes it as
        // cancelled.
        const closeCard = record("cancelled").pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not close a secret request card", { error: error.message }),
          ),
        );

        const answered = yield* Effect.gen(function* () {
          while (true) {
            const projection = yield* threadManagement
              .getThreadRecords(threadId, ["runs", "turnItems"], {
                turnItemTypes: ["secret_request"],
                messageRoles: [],
              })
              .pipe(
                Effect.mapError((error) =>
                  failure(
                    "orchestration_error",
                    `Unable to read the secret request: ${errorMessage(error)}`,
                  ),
                ),
              );
            const item = projection.turnItems.find((candidate) => candidate.id === turnItemId);
            if (item?.type === "secret_request" && item.secretStatus !== "pending") {
              return item.secretStatus;
            }
            const current = projection.runs.find((candidate) => candidate.id === runId);
            if (
              current === undefined ||
              ThreadManagementService.isTerminalRunStatus(current.status)
            ) {
              yield* record("cancelled");
              return "cancelled" as const;
            }
            yield* Effect.sleep(Duration.millis(SECRET_REQUEST_POLL_INTERVAL_MS));
          }
        }).pipe(
          Effect.timeoutOption(
            Duration.millis(
              Math.min(input.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS, MAX_WAIT_TIMEOUT_MS),
            ),
          ),
          Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : closeCard)),
        );
        if (Option.isNone(answered)) yield* closeCard;
        const status = Option.isSome(answered)
          ? answered.value
          : yield* threadManagement
              .getThreadRecords(threadId, ["turnItems"], {
                turnItemTypes: ["secret_request"],
                messageRoles: [],
              })
              .pipe(
                Effect.map((records) => {
                  const item = records.turnItems.find((candidate) => candidate.id === turnItemId);
                  return item?.type === "secret_request" &&
                    (item.secretStatus === "saved" || item.secretStatus === "declined")
                    ? item.secretStatus
                    : ("timed_out" as const);
                }),
                Effect.orElseSucceed(() => "timed_out" as const),
              );
        yield* Effect.annotateCurrentSpan({ "secret_request.status": status });
        yield* Metrics.increment(Metrics.secretRequestsTotal, { status });
        if (status !== "saved") return { status };
        const secretRef = yield* secretRequests.savedRef({ threadId: threadId, turnItemId });
        if (Option.isNone(secretRef)) {
          return yield* failure(
            "orchestration_error",
            "The user saved the secret, but it could not be read. Ask again with a new clientRequestId.",
          );
        }
        return { status, secretRef: secretRef.value };
      }).pipe(Effect.withSpan("OrchestratorMcpService.requestSecret")),

    capabilities: (scope) =>
      Effect.gen(function* () {
        const { parent, limits } = yield* loadCaller(scope);
        const providers = yield* loadProviders;
        const orchestrationCapableInstanceIds = yield* loadOrchestrationCapableInstanceIds();
        const settings = yield* serverSettings.getSettings.pipe(
          Effect.mapError(() => failure("orchestration_error", "Unable to read server settings.")),
        );
        const modelPreferences = settings.providerModelPreferences ?? {};
        return {
          parentThreadId: parent?.thread.id ?? null,
          inheritedProviderInstanceId: parent?.thread.modelSelection.instanceId ?? null,
          inheritedModel: parent?.thread.modelSelection.model ?? null,
          runtimeMode: limits.runtimeMode,
          interactionMode: limits.interactionMode,
          providers: providers.map((provider) => {
            const constraints = [...providerConstraints(
              provider,
              orchestrationCapableInstanceIds.has(provider.instanceId),
            )];
            if (parent && provider.enabled &&
                !resolveProjectProviderInstanceEnabled(settings, parent.thread.projectId, provider.instanceId))
              constraints.push("Provider instance is disabled for this project.");
            return {
              providerInstanceId: provider.instanceId,
              driverKind: provider.driver,
              displayName: provider?.displayName ?? null,
              models:
                provider?.models
                  .filter(
                    (model) =>
                      model.isCustom ||
                      !modelPreferences[provider.instanceId]?.hiddenModels.includes(model.slug),
                  )
                  .map((model) => ({
                    id: model.slug,
                    label: model.name ?? null,
                    ...(model.capabilities?.optionDescriptors === undefined
                      ? {}
                      : { options: model.capabilities.optionDescriptors }),
                  })) ?? [],
              ...(provider.supportedRuntimeModes === undefined ||
              provider.supportedRuntimeModes.length === 0
                ? {}
                : { runtimeModes: [...provider.supportedRuntimeModes] }),
              canRunChildTask: constraints.length === 0,
              canRunCrossProviderChildTask: constraints.length === 0,
              constraints: [...constraints],
            };
          }),
          features: {
            appOwnedSubagents: true,
            asyncPolling: true,
            cancellation: true,
            batchThreadCreation: true,
            threadManagement: true,
            incrementalThreadRead: true,
            scheduledTasks: true,
            maxBatchThreads: 20,
          },
        };
      }),
    delegateTask: (callerScope, input) =>
      Effect.gen(function* () {
        const { scope, parent } = yield* loadThreadCaller(callerScope, "delegate_task");
        const parentRun = parent.runs
          .filter(ThreadManagementService.isActiveRun)
          .toSorted((left, right) => right.ordinal - left.ordinal)[0];
        if (
          parentRun === undefined ||
          parentRun.rootNodeId === null ||
          parentRun.providerInstanceId !== scope.thread.providerInstanceId
        ) {
          return yield* failure(
            "parent_not_active",
            "Delegated tasks require an active run owned by this MCP provider session.",
          );
        }
        const key = yield* requestKey(input.clientRequestId);
        const projectBot = scope.thread.threadId.startsWith("tot-project-bot:");
        const dispatchScope = projectBot && input.workerInputId
          ? yield* projectScope(scope, scope.thread.threadId, input.workerInputId)
          : scope;
        const commandId = stableCommandId({
          scope: dispatchScope,
          requestKey: key,
          operation: "delegate-task",
        });
        const worktreeBase = input.worktreeBase;
        if (worktreeBase && (!projectBot || input.isolation === "shared" ||
            input.predecessorTaskId || input.integrationTaskIds))
          return yield* failure("invalid_request", "Only a project bot can select a worktree base, without shared isolation, a predecessor or integration inputs.");
        if ((input.userEvidence || input.attachmentNames || input.workerReference) && !projectBot)
          return yield* failure("invalid_request", "Only a project bot can attach user evidence to a worker brief.");
        if (input.predecessorTaskId !== undefined && (!projectBot || input.isolation === "shared"))
          return yield* failure("invalid_request", "Only a project bot can use a predecessor, in a fresh worktree.");
        const integration = input.integrationTaskIds;
        if (input.forIntegration && (!projectBot || input.isolation === "shared" || integration ||
            input.role === "research" || input.role === "review"))
          return yield* failure("invalid_request", "A combined PR needs independent project writers in separate Git worktrees.");
        if (integration && (!projectBot || input.isolation === "shared" || input.predecessorTaskId ||
            input.role === "research" || input.role === "review" || new Set(integration).size !== integration.length))
          return yield* failure("invalid_request", "Integration requires distinct completed tasks from this project bot and a fresh worktree, without a predecessor.");
        if (yield* threadManagement.hasReceipt(commandId)) {
          // A receipt can also be a durable rejection. Only the exact persisted parent/child
          // pair proves acceptance. No provider probe, ref fetch or file copy is needed.
          const taskId = deriveId.delegatedTaskNode({ commandId });
          const childThreadId = deriveId.delegatedTaskThread({ commandId });
          const { subagents } = yield* loadTasks(parent.thread.id, [taskId]);
          const task = subagents.find((item) => item.id === taskId && item.origin === "app_owned" &&
            item.threadId === parent.thread.id && item.childThreadId === childThreadId);
          if (!task)
            return yield* failure("orchestration_error",
              "This request ID has a receipt but no matching accepted worker. Inspect the original refusal before starting new work.");
          const delivery = task.workerDelivery;
          if (projectBot && input.workerInputId && (
              task.workerInputId !== input.workerInputId ||
              (task.prompt !== input.task && !task.prompt.startsWith(input.task + "\n\n")) ||
              task.predecessorTaskId !== input.predecessorTaskId ||
              (delivery?.kind === "integration-input") !== !!input.forIntegration ||
              (delivery?.kind === "integration") !== !!integration ||
              (delivery?.kind === "integration" && (delivery.inputs.length !== integration?.length ||
                delivery.inputs.some((part, index) => part.taskId !== integration?.[index])))))
            return yield* failure("invalid_request",
              "This request ID already belongs to another assignment. Check the original task or use a new clientRequestId.");
          const { runs } = yield* threadManagement.getThreadRecords(childThreadId, ["runs"])
            .pipe(Effect.mapError(threadManagementFailure));
          const initial = runs.find((run) => run.ordinal === 1);
          if (initial?.status === "preparing" && initial.workspacePreparation)
            yield* threadLaunch.prepareRun({ commandId, threadId: childThreadId, runId: initial.id });
          return yield* delegationResult(dispatchScope, input, taskId, key);
        }
        if (input.workerDocumentUnavailable)
          return yield* failure("invalid_request", "Choose an unambiguous document name from this project.");
        const providers = yield* loadProviders;
        const selection = { parent, target: input.target, providers };
        // Tot supplies the worker preference as a target. Otherwise inherit
        // the parent selection through the normal project enablement checks.
        const resolved = yield* resolveTargetRechecking(selection);
        const effort = projectBot
          ? providers.find((provider) => provider.instanceId === resolved.modelSelection.instanceId)
              ?.models.find((model) => model.slug === resolved.modelSelection.model)
              ?.capabilities?.optionDescriptors?.find(
                (option) => option.type === "select" && /reason|effort/i.test(option.id),
              )
          : undefined;
        const options = resolved.modelSelection.options ?? [];
        const brief = projectBot ? assignedOutcome(input.task) : null;
        const requestedEffort = brief?.plan.effort ?? "high";
        const defaultEffort = effort?.type === "select"
          ? effort.options.find((choice) => choice.id === requestedEffort || choice.label?.toLowerCase() === requestedEffort)?.id ??
            effort.options.find((choice) => choice.id === effort.currentValue)?.id ??
            effort.options.find((choice) => choice.isDefault)?.id
          : undefined;
        const configured = brief ? options : input.target?.options;
        const target = defaultEffort && effort && !configured?.some((option) => option.id === effort.id)
          ? {
              ...resolved,
              modelSelection: {
                ...resolved.modelSelection,
                options: [...options.filter((option) => option.id !== effort.id), { id: effort.id, value: defaultEffort }],
              },
            }
          : resolved;
        const runtimeMode = yield* resolveRuntimeMode(
          parent.thread.runtimeMode,
          input.runtimeMode,
          target,
        );
        const interactionMode = yield* resolveInteractionMode(
          parent.thread.interactionMode,
          input.interactionMode,
        );
        const { evidence, attachments } = input.userEvidence || input.attachmentNames
          ? yield* projectWorkerInputs(parent.thread.id, parentRun.id, input)
          : { evidence: "", attachments: [] };
        let workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined;
        let workerDelivery: typeof TotWorkerDelivery.Type | undefined;
        let checkoutBrief = "";
        const projectWorker = parent.thread.lineage?.rootThreadId.startsWith("tot-project-bot:");
        const writer = (projectBot || projectWorker) && input.role !== "research" && input.role !== "review";
        const defaultSnapshot = writer && input.isolation === undefined;
        if (defaultSnapshot || worktreeBase || input.isolation === "worktree" || input.predecessorTaskId || integration) {
          const project = yield* requireProject(parent.thread.projectId);
          const root = project.workspaceRoot;
          const cwd = integration ? root : parent.thread.worktreePath ?? root;
          if (input.predecessorTaskId) {
            const base = yield* completedWorkerHead(parent.thread, root, input.predecessorTaskId);
            workspaceStrategy = { type: "worktree", baseRef: base.sha, startFromOrigin: false };
            checkoutBrief = `This checkout starts from task ${input.predecessorTaskId}'s committed result at ${base.sha}.`;
          } else if (worktreeBase) {
            if (isGroupProjectPath(root))
              return yield* failure("invalid_request", "Select a worktree base within one member repository, not the repository group.");
            const fromOrigin = worktreeBase.type === "origin";
            const ref = worktreeBase.ref;
            const revision = fromOrigin ? `refs/remotes/origin/${ref}` : ref;
            const invalidBase = () => failure("invalid_request",
              fromOrigin
                ? `Could not resolve branch "${ref}" from origin. No worktree was started.`
                : `Could not resolve local base "${ref}". No worktree was started.`);
            if (fromOrigin)
              yield* gitDriver.fetchRemoteTrackingBranch({ cwd, remoteName: "origin", remoteBranch: ref })
                .pipe(Effect.mapError(invalidBase));
            const base = yield* gitDriver.resolveCommit({ cwd, revision }).pipe(Effect.mapError(invalidBase));
            workspaceStrategy = { type: "worktree", baseRef: base.commitSha, startFromOrigin: false };
            checkoutBrief = `Worktree base: ${fromOrigin ? `origin/${ref}` : ref} at ${base.commitSha}.`;
          } else if (cwd === root && isGroupProjectPath(root)) {
            if (integration || input.forIntegration)
              return yield* failure("invalid_request", "Integrate repository group changes in each member repository separately.");
            const grouped = yield* prepareRepositoryGroup(root, commandId)
              .pipe(Effect.mapError(e => failure("invalid_request", errorMessage(e))));
            if (grouped) workspaceStrategy = { type: "existing_worktree", worktreePath: grouped };
            checkoutBrief = "This workspace contains separate local checkouts of the registered repository group members.";
          }
          if (workspaceStrategy === undefined) {
            const status = projectBot || projectWorker ? yield* gitDriver.statusDetailsLocal(cwd, {
              includeDivergence: false, includeBranchChanges: false,
            }).pipe(Effect.mapError(() => failure("invalid_request", "Unable to verify the project checkout."))) : null;
            if (status && !status.isRepo) {
              if (input.isolation === "worktree" || integration || input.forIntegration)
                return yield* failure("invalid_request",
                  "This folder cannot provide an isolated Git worktree. No shared worker was started.");
              checkoutBrief = "This is not a Git checkout. Work in the assigned folder and do not run overlapping writers here.";
            } else {
              const independent = projectBot && (integration || parent.thread.worktreePath === null);
              const { commitSha, label } = yield* projectWorkerBase(cwd, independent ? status : null)
                .pipe(Effect.provideService(GitVcsDriver.GitVcsDriver, gitDriver));
              workspaceStrategy = { type: "worktree", baseRef: commitSha, startFromOrigin: false };
              checkoutBrief = `Worktree base: ${label} at ${commitSha}. Uncommitted edits are not included. Refresh the default branch before integration and recheck combined changes.`;
            }
          }
          if (input.forIntegration) {
            workerDelivery = { kind: "integration-input" };
            checkoutBrief += "\n\nYour part will ship in one combined PR. Work only in your assigned checkout. Check and commit your part locally. Do not push, open a separate PR or merge. Return the branch, exact commit, checks and any unresolved dependencies to the lead. Keep your checkout intact.";
          }
          if (integration) {
            if (workspaceStrategy?.type !== "worktree" || !workspaceStrategy.baseRef)
              return yield* failure("invalid_request", "Integration needs a verified Git base.");
            const commits = yield* Effect.forEach(integration, (id) => completedWorkerHead(parent.thread, root, id));
            const paths = yield* Effect.forEach([root, ...commits.map(({ cwd }) => cwd)], checkoutPath);
            const parentPath = parent.thread.worktreePath && (yield* checkoutPath(parent.thread.worktreePath));
            if (new Set(paths).size !== paths.length || (parentPath && paths.slice(1).includes(parentPath)))
              return yield* failure("invalid_request", "Each integration input needs its own isolated worker checkout.");
            const listed = yield* gitDriver.execute({
              operation: "ProjectWorker.integrationWorktrees", cwd: root,
              args: ["worktree", "list", "--porcelain", "-z"], timeoutMs: 4000,
            }).pipe(Effect.mapError(() => failure("invalid_request", "Could not verify project worktrees.")));
            const registered = listed.stdout.split("\0\0").map((line) => line.split("\0"));
            if (commits.some(({ sha, branch }, i) => !registered.some((entry) =>
              entry.includes(`worktree ${paths[i + 1]}`) && entry.includes(`HEAD ${sha}`) &&
              (!branch || entry.includes(`branch refs/heads/${branch}`)))))
              return yield* failure("invalid_request", "An input checkout moved or is outside this repository. Recheck its owner before integration.");
            const inputs = commits.map(({ sha }, index) => ({ taskId: integration[index]!, sha }));
            workerDelivery = { kind: "integration", base: workspaceStrategy.baseRef, inputs };
            checkoutBrief += `\n\nYou own the combined PR. Merge these exact local commits into your integration branch, retaining ancestry.\n${inputs.map(({ taskId, sha }) => `${taskId}  ${sha}`).join("\n")}\nResolve conflicts here, preserving each intended change. Reconcile the current base, check the combined diff and run the affected checks. Fix failures and recheck on this branch. If intent is ambiguous, preserve both workers and report the conflicting paths and decision needed. Leave the registered checkout and source worktrees alone. Follow project delivery rules and all holds. When permitted, push only this branch and open or update one PR for the checked result. Return the input commits, final SHA, checks, PR link or blocker. Do not merge the PR or release without approval.`;
          }
        }
        // ThreadManagementService.dispatch is the chokepoint for this command
        // type's own enablement check, using the same command id and its
        // receipt-replay exemption, so no separate assert runs here.
        const parentNodeId = parentRun.rootNodeId;
        const dispatch = withWorkerFiles(deriveId.delegatedTaskThread({ commandId }), attachments,
          copies => threadManagement.dispatch({
            type: "delegated_task.request",
            createdBy: "agent",
            creationSource: "mcp",
            commandId,
            parentThreadId: scope.thread.threadId,
            parentRunId: parentRun.id,
            parentNodeId,
            ...(input.predecessorTaskId === undefined ? {} : { predecessorTaskId: input.predecessorTaskId }),
            task: [
              projectBot ? input.task : taskPrompt(input),
              evidence,
              checkoutBrief,
            ].filter(Boolean).join("\n\n"),
            ...(copies.length ? { attachments: copies } : {}),
            ...(input.workerReference ? { workerReference: input.workerReference } : {}),
            ...(workerDelivery ? { workerDelivery } : {}),
            ...(projectBot && input.workerInputId ? { workerInputId: input.workerInputId } : {}),
            ...(input.title === undefined ? {} : { title: input.title }),
            modelSelection: target.modelSelection,
            runtimeMode,
            interactionMode,
            ...(workspaceStrategy === undefined ? {} : { workspaceStrategy }),
            // Async delegations wake the parent on every child terminal; wait
            // delegations deliver through the blocking tool call, so a wake is
            // only needed if the parent settled first (timeout, disconnect).
            completionWake: input.mode === "wait" ? "settled_only" : "always",
          }),
          receipt => receipt.storedEvents.flatMap(({ event }) =>
            event.type === "message.updated" ? event.payload.attachments : []),
        ).pipe(Effect.mapError((error) => {
          if (error._tag === "ThreadManagementProviderInstanceDisabledError")
            return threadManagementFailure(error);
          if (integration && error._tag === "OrchestratorCommandRejectedError" && typeof error.cause === "string")
            return failure("invalid_request", error.cause);
          return failure("orchestration_error", `Unable to create delegated task: ${errorMessage(error)}`);
        }));
        const result = yield* writer && workspaceStrategy === undefined
          ? startSharedWriter(parent.thread, commandId, dispatch)
          : dispatch;
        const taskEvent = result.storedEvents.find(
          (stored) =>
            stored.event.type === "subagent.updated" && stored.event.payload.origin === "app_owned",
        );
        if (taskEvent?.event.type !== "subagent.updated") {
          return yield* failure(
            "orchestration_error",
            "Delegated task command did not produce a task projection.",
          );
        }
        const taskId = taskEvent.event.payload.id;
        const childThreadId = taskEvent.event.payload.childThreadId;
        const childRunEvent = result.storedEvents.find(
          (stored) =>
            stored.event.type === "run.created" && stored.event.threadId === childThreadId,
        );
        if (
          childThreadId !== null &&
          childRunEvent?.event.type === "run.created" &&
          childRunEvent.event.payload.workspacePreparation !== undefined
        ) {
          yield* threadLaunch.prepareRun({
            commandId,
            threadId: childThreadId,
            runId: childRunEvent.event.payload.id,
          });
        }

        return yield* delegationResult(dispatchScope, input, taskId, key);
      }),
    taskStatus: (callerScope, taskId) =>
      Effect.gen(function* () {
        const scope = yield* requireThreadScope(callerScope, "task_status");
        return yield* readTask(scope, taskId, false, true);
      }),
    cancelTask: (callerScope, input) =>
      Effect.gen(function* () {
        const scope = yield* requireThreadScope(callerScope, "task_cancel");
        const current = yield* readTask(scope, input.taskId);
        const key = yield* requestKey(input.clientRequestId);
        const parentProjection = yield* loadTasks(scope.thread.threadId, [input.taskId]);
        // Cancelling stops the child and every task under it, each a write to a
        // thread its user may have raised above the parent's modes since it was
        // delegated. All of them are checked before anything is stopped.
        const assertStoppable = (threadId: ThreadId): Effect.Effect<void, OrchestratorMcpFailure> =>
          Effect.gen(function* () {
            const shell = yield* threadManagement
              .getThreadShell(threadId)
              .pipe(Effect.mapError(threadManagementFailure));
            if (shell !== null && shell.deletedAt === null) {
              yield* resolveRuntimeMode(parentProjection.thread.runtimeMode, shell.runtimeMode);
              yield* resolveInteractionMode(
                parentProjection.thread.interactionMode,
                shell.interactionMode,
              );
            }
            const { subagents } = yield* threadManagement
              .getThreadRecords(threadId, ["subagents"])
              .pipe(Effect.mapError(threadManagementFailure));
            for (const task of subagents) {
              if (task.origin === "app_owned" && task.childThreadId !== null) {
                yield* assertStoppable(task.childThreadId);
              }
            }
          });
        yield* assertStoppable(current.childThreadId);
        const parentTask = parentProjection.subagents.find(
          (task) => task.id === input.taskId && task.origin === "app_owned",
        );
        const disposeCompletionDelivery =
          parentTask?.completionDelivery?.state === "disposed"
            ? Effect.void
            : threadManagement
                .dispatch({
                  type: "delegated_task.completion-delivery.dispose",
                  commandId: stableCommandId({
                    scope,
                    requestKey: key,
                    operation: "cancel-task-completion-delivery",
                  }),
                  parentThreadId: scope.thread.threadId,
                  taskId: input.taskId,
                })
                .pipe(
                  Effect.asVoid,
                  Effect.mapError((error) =>
                    failure(
                      "orchestration_error",
                      `Unable to dispose delegated task ${input.taskId} completion delivery: ${errorMessage(error)}`,
                    ),
                  ),
                );
        const stopChild = Effect.gen(function* () {
          const commandId = stableCommandId({ scope, requestKey: key, operation: "cancel-task" });
          const reason = input.reason;
          yield* threadManagement
            .dispatch({
              type: "thread.stop",
              commandId,
              threadId: current.childThreadId,
              ...(reason === undefined ? {} : { reason }),
            })
            .pipe(
              Effect.mapError((error) =>
                failure(
                  "task_not_cancellable",
                  `Unable to stop delegated task ${input.taskId}: ${errorMessage(error)}`,
                ),
              ),
            );
          yield* threadManagement
            .stopDelegatedTasks({ threadId: current.childThreadId, commandId, reason })
            .pipe(
              Effect.mapError((error) =>
                failure(
                  "task_not_cancellable",
                  `Stopped delegated task ${input.taskId}, but not every task it delegated: ${errorMessage(error)}`,
                ),
              ),
            );
        });
        // Checked above; a user raising one of these threads meanwhile is
        // caught again under that thread's lock, which leaves it running.
        const refused = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
        const stopWithinLimit = stopChild.pipe(
          Effect.provideService(DispatchModeLimit, {
            runtimeMode: parentProjection.thread.runtimeMode,
            interactionMode: parentProjection.thread.interactionMode,
            refused,
          }),
          Effect.catch((error) =>
            Effect.flatMap(Ref.get(refused), (refusal) =>
              Effect.fail(
                refusal === undefined
                  ? error
                  : failure(
                      refusal.mode === "runtime"
                        ? "runtime_mode_escalation_denied"
                        : "interaction_mode_escalation_denied",
                      `Thread ${refusal.threadId} now runs in ${refusal.runtimeMode}/${refusal.interactionMode} mode, above this thread's; its user changed it while the task was being cancelled.`,
                    ),
              ),
            ),
          ),
        );
        if (isTerminalTaskStatus(current.status)) {
          yield* stopWithinLimit;
          yield* disposeCompletionDelivery;
          return {
            taskId: input.taskId,
            status: current.status,
          } satisfies OrchestratorMcpTaskCancelResult;
        }
        const child = yield* loadCallerRecords(current.childThreadId);
        if (
          current.workState !== "waiting_for_children" &&
          ThreadManagementService.latestActiveRun(child) === undefined
        ) {
          return yield* failure(
            "task_not_cancellable",
            `Delegated task ${input.taskId} has no interruptible child run.`,
          );
        }
        yield* stopWithinLimit;
        yield* disposeCompletionDelivery.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestrator-mcp.cancel-task.delivery-dispose-failed", {
              taskId: input.taskId,
              cause,
            }),
          ),
        );
        return {
          taskId: input.taskId,
          status: "cancel_requested",
        };
      }),
    createThreads: (callerScope, input) =>
      Effect.gen(function* () {
        const { scope, parent } = yield* loadThreadCaller(callerScope, "create_threads");
        const parentRun = ThreadManagementService.latestActiveRun(parent);
        if (
          parentRun === undefined ||
          parentRun.rootNodeId === null ||
          parentRun.providerInstanceId !== scope.thread.providerInstanceId
        ) {
          return yield* failure(
            "parent_not_active",
            "Thread creation requires an active run owned by this MCP provider session.",
          );
        }
        const parentNodeId = parentRun.rootNodeId;
        const providers = yield* loadProviders;
        const key = yield* requestKey(input.clientRequestId);
        const created = yield* Effect.forEach(
          input.threads,
          (request, index) =>
            Effect.gen(function* () {
              const target = yield* resolveTargetRechecking({
                parent,
                target: request.target,
                providers,
              });
              const runtimeMode = yield* resolveRuntimeMode(
                parent.thread.runtimeMode,
                request.runtimeMode,
                target,
              );
              const interactionMode = yield* resolveInteractionMode(
                parent.thread.interactionMode,
                request.interactionMode,
              );
              const threadId = stableThreadId({
                scope,
                requestKey: key,
                index,
              });
              yield* assertTargetEnabledForProject(
                parent,
                stableCommandId({ scope, requestKey: key, operation: "create-thread", index }),
                target,
              );
              const title = threadTitle({
                parentTitle: parent.thread.title,
                prompt: request.prompt,
                title: request.title,
                index,
              });
              yield* threadManagement
                .dispatch({
                  type: "thread.create",
                  createdBy: "agent",
                  creationSource: "mcp",
                  commandId: stableCommandId({
                    scope,
                    requestKey: key,
                    operation: "create-thread",
                    index,
                  }),
                  threadId,
                  projectId: parent.thread.projectId,
                  title,
                  modelSelection: target.modelSelection,
                  runtimeMode,
                  interactionMode,
                  branch: parent.thread.branch,
                  worktreePath: parent.thread.worktreePath,
                })
                .pipe(
                  Effect.mapError((error) =>
                    failure(
                      "orchestration_error",
                      `Unable to create thread ${index + 1}: ${errorMessage(error)}`,
                    ),
                  ),
                );
              if (request.prompt !== undefined) {
                yield* threadManagement
                  .dispatch({
                    type: "message.dispatch",
                    createdBy: "agent",
                    creationSource: "mcp",
                    commandId: stableCommandId({
                      scope,
                      requestKey: key,
                      operation: "dispatch-thread",
                      index,
                    }),
                    threadId,
                    senderThreadId: scope.thread.threadId,
                    messageId: stableMessageId({
                      scope,
                      requestKey: key,
                      index,
                    }),
                    text: request.prompt,
                    attachments: [],
                    modelSelection: target.modelSelection,
                    dispatchMode: { type: "start_immediately" },
                  })
                  .pipe(
                    Effect.mapError((error) =>
                      failure(
                        "orchestration_error",
                        `Unable to start thread ${index + 1}: ${errorMessage(error)}`,
                      ),
                    ),
                  );
              }
              const projection = yield* threadManagement
                .getThreadRecords(threadId, ["runs"])
                .pipe(Effect.mapError(threadManagementFailure));
              const run = projection.runs.at(-1);
              yield* threadManagement
                .dispatch({
                  type: "thread.created.record",
                  commandId: stableCommandId({
                    scope,
                    requestKey: key,
                    operation: "record-created-thread",
                    index,
                  }),
                  parentThreadId: scope.thread.threadId,
                  parentRunId: parentRun.id,
                  parentNodeId,
                  targetThreadId: threadId,
                  targetRunId: run?.id ?? null,
                })
                .pipe(
                  Effect.mapError((error) =>
                    failure(
                      "orchestration_error",
                      `Unable to record thread ${index + 1} in the parent timeline: ${errorMessage(error)}`,
                    ),
                  ),
                );
              return {
                threadId,
                runId: run?.id ?? null,
                status: run?.status ?? "idle",
                title: projection.thread.title,
                createdBy: projection.thread.createdBy,
                creationSource: projection.thread.creationSource,
                providerInstanceId: target.modelSelection.instanceId,
                model: target.modelSelection.model,
              } satisfies OrchestratorMcpCreatedThread;
            }),
          { concurrency: 1 },
        );
        return { threads: created };
      }),
    listThreads: (scope, input) =>
      Effect.gen(function* () {
        const { parent } = yield* loadCaller(scope);
        const projectId = yield* resolveProjectTarget(parent, input.projectId);
        const projectThreads = yield* threadManagement
          .listProjectThreads({
            projectId,
            includeSubagents: input.includeSubagents !== false,
          })
          .pipe(
            Effect.mapError((error) =>
              failure("orchestration_error", `Unable to list threads: ${errorMessage(error)}`),
            ),
          );
        const nowMs = yield* Clock.currentTimeMillis;
        const statuses = input.statuses === undefined ? null : new Set(input.statuses);
        const titleContains = input.titleContains?.toLocaleLowerCase();
        const filtered = projectThreads
          .filter(
            (thread) =>
              statuses === null || statuses.has(thread.activityRunStatus ?? thread.status),
          )
          .filter(
            (thread) =>
              input.settled === undefined || threadSettlement(thread).settled === input.settled,
          )
          .filter(
            (thread) => input.snoozed === undefined || isSnoozed(thread, nowMs) === input.snoozed,
          )
          .filter(
            (thread) =>
              titleContains === undefined ||
              thread.title.toLocaleLowerCase().includes(titleContains),
          );
        const cursor = input.cursor ?? 0;
        const limit = input.limit ?? DEFAULT_THREAD_LIST_LIMIT;
        const page = filtered.slice(cursor, cursor + limit);
        const nextCursor = cursor + page.length < filtered.length ? cursor + page.length : null;
        return {
          projectId,
          currentThreadId: parent?.thread.id ?? null,
          threads: page.map((shell) => listItemFromShell(shell, nowMs)),
          nextCursor,
          total: filtered.length,
        } satisfies OrchestratorMcpThreadListResult;
      }),
    readThread: (scope, input) =>
      Effect.gen(function* () {
        const view = input.view ?? "messages";
        const workerView = view === "worker-progress" || view === "worker-messages";
        if (input.workerDetail && (scope.thread !== undefined || view !== "worker-progress" ||
            input.itemId === undefined || input.attemptRunId !== undefined))
          return yield* failure("invalid_request", "Choose one worker activity item in the client.");
        const runLimit = input.runLimit ?? DEFAULT_THREAD_RUN_LIMIT;
        const { parent, target, shell, runCount } = yield* loadReadableThread(
          scope,
          input.threadId,
          {
            recentRunLimit: Math.max(runLimit, 1),
            ...(input.attemptRunId === undefined ? {} : { keepRunIds: [input.attemptRunId] }),
          },
        );
        const attemptRun = input.attemptRunId === undefined ? undefined :
          target.runs.find((candidate) => candidate.id === input.attemptRunId);
        if (input.attemptRunId !== undefined && attemptRun === undefined)
          return yield* failure("invalid_request", "Choose an exact run in this thread.");
        const nativeAttemptReceipts = attemptRun === undefined ? undefined : {
          runId: attemptRun.id,
          requestMessageId: attemptRun.userMessageId,
          ...(yield* threadManagement.getNativeAttemptObservations(input.threadId, attemptRun.id)
            .pipe(Effect.mapError(threadManagementFailure))),
        };
        if (view === "project-conversation" &&
            (!input.threadId.startsWith("tot-project-bot:") || target.thread.forkedFrom !== null))
          return yield* failure("invalid_request", "Choose a project bot conversation.");
        if (workerView && /^tot-(?:chat|project-bot|persona|background):/u.test(target.thread.id))
          return yield* failure("invalid_request", "Choose a worker thread for work details.");
        if (input.beforeItemId !== undefined && (view !== "project-conversation" || !input.recent ||
            input.itemId !== undefined || input.afterPosition !== undefined))
          return yield* failure("invalid_request", "Choose the first item in the loaded project conversation.");
        const afterPosition = input.afterPosition ?? -1;
        const limit = input.limit ?? DEFAULT_THREAD_READ_LIMIT;
        const maxChars = input.maxCharsPerItem ?? DEFAULT_THREAD_ITEM_MAX_CHARS;
        const timeline = yield* threadManagement
          .getTimelinePage(input.threadId, {
            afterPosition,
            ...(input.recent ? { recent: true } : {}),
            ...(input.beforePosition === undefined ? {} : { beforePosition: input.beforePosition }),
            ...(input.beforeItemId === undefined ? {} : { beforeItemId: input.beforeItemId }),
            limit,
            view,
            ...(input.workerDetail ? { workerDetail: true as const } : {}),
            ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
          })
          .pipe(Effect.mapError(threadManagementFailure));
        const page = view === "worker-progress" ? timeline.items.filter((row) =>
          isWorkerProgressItem(row) && (!input.workerDetail || row.visibility === "local" &&
            row.sourceThreadId === input.threadId && workerProgressDescription(row.item) !== null)) : timeline.items;
        const mergeNotices = view === "project-conversation"
          ? page.flatMap(({ item }) => isMergeNotice(item) ? [item] : [])
          : [];
        const mergeTaskIds = [...new Set(mergeNotices.flatMap(({ source }) =>
          source.kind === "delegated_task" ? source.taskIds : []))];
        const mergeTasks = mergeTaskIds.length === 0 ? [] : yield* loadTasks(input.threadId, mergeTaskIds).pipe(
          Effect.map((records) => records.subagents),
          Effect.orElseSucceed(() => []),
        );
        const mergeWorkers = new Map(yield* Effect.forEach(
          [...new Set(mergeTasks.flatMap((task) => task.childThreadId === null ? [] : [task.childThreadId]))],
          (id) => threadManagement.getThreadRecords(id, []).pipe(
            Effect.map(({ thread }) => [[id, thread] as const]),
            Effect.orElseSucceed(() => []),
          ),
          { concurrency: 4 },
        ).pipe(Effect.map((rows) => rows.flat())));
        const loadedRunsById = new Map(target.runs.map((run) => [run.id, run]));
        const ensureRunsLoaded = (ids: ReadonlyArray<RunId>) => {
          const missing = [...new Set(ids.filter((id) => !loadedRunsById.has(id)))];
          if (missing.length === 0) return Effect.succeed(loadedRunsById);
          return threadManagement
            .getThreadRecords(target.thread.id, ["runs"], { runIds: missing })
            .pipe(
              Effect.mapError(threadManagementFailure),
              Effect.map(({ runs }) => {
                for (const run of runs) loadedRunsById.set(run.id, run);
                return loadedRunsById;
              }),
            );
        };
        const runsById = mergeNotices.length
          ? yield* ensureRunsLoaded(
              mergeNotices.flatMap((notice) => (notice.runId === null ? [] : [notice.runId])),
            )
          : loadedRunsById;
        const mergesByItem = new Map(mergeNotices.flatMap((notice) => {
          const pulls = mergedPullRequests(notice, shell, mergeTasks, mergeWorkers);
          if (!pulls.length) return [];
          const run = notice.runId === null ? undefined : runsById.get(notice.runId);
          return [[notice.id, {
            mergedPullRequests: pulls,
            mergeStartsRun: run !== undefined && deriveId.userTurnItem({ messageId: run.userMessageId }) === notice.id,
          }] as const];
        }));
        const messageIdsByThread = new Map<ThreadId, Array<MessageId>>();
        for (const row of timeline.earlierConversation ? [...page, timeline.earlierConversation] : page) {
          if (row.item.type !== "user_message" && row.item.type !== "assistant_message") continue;
          const ids = messageIdsByThread.get(row.sourceThreadId) ?? [];
          ids.push(row.item.messageId);
          messageIdsByThread.set(row.sourceThreadId, ids);
        }
        const sourceMessages = yield* Effect.forEach(
          [...messageIdsByThread],
          ([threadId, messageIds]) =>
            threadManagement.getThreadRecords(threadId, ["messages"], { messageIds }).pipe(
              Effect.map((records) => [threadId, records.messages] as const),
              Effect.mapError(threadManagementFailure),
            ),
          { concurrency: 1 },
        );
        const messagesByThreadId = new Map(sourceMessages);
        // Resolve only persisted message authors. A foreign project sender's identity is private.
        // Main/persona roots carry no shell title across the boundary. The client must confirm
        // the exact registered account identity before presenting a name.
        const senderIds = parent === undefined || parent.thread.projectId === shell.projectId
          ? [...new Set(sourceMessages.flatMap(([, messages]) => messages.flatMap((message) => {
              const id = recordedSender(message);
              return id === undefined ? [] : [id];
            })))]
          : [];
        const senders = new Map<ThreadId, { senderThreadId: ThreadId; senderThreadTitle?: string }>();
        yield* Effect.forEach(senderIds, (id) => Effect.gen(function* () {
            const sender = yield* threadManagement.getThreadShell(id).pipe(Effect.orElseSucceed(() => null));
            if (!sender || sender.deletedAt !== null) return;
            if (/^tot-(?:chat|persona):/u.test(id)) {
              if (parent === undefined || sender.projectId === shell.projectId)
                senders.set(id, { senderThreadId: id });
              return;
            }
            if (sender.projectId !== shell.projectId) return;
            let title = /^tot-(?:project-bot|background):/u.test(id) ? undefined : senderTitle(sender.title);
            const origin = sender.forkedFrom;
            if (!title && sender.title.startsWith('Act as the ') &&
                sender.lineage.relationshipToParent === "subagent" &&
                sender.lineage.parentThreadId === shell.id && origin?.type === "node") {
              const tasks = yield* loadTasks(shell.id, [origin.nodeId]).pipe(
                Effect.map(({ subagents }) => subagents),
                Effect.orElseSucceed(() => []),
              );
              const task = tasks.find((candidate) => candidate.origin === "app_owned" &&
                candidate.id === origin.nodeId && candidate.threadId === shell.id && candidate.childThreadId === id);
              const brief = task?.prompt?.replace(/^Act as the [\w-]+ sub-agent for this task\.\n\n/u, "") ?? null;
              title = senderTitle(task?.title ?? brief);
            }
            senders.set(id, { senderThreadId: id, ...(title ? { senderThreadTitle: title } : {}) });
        }), { concurrency: 4, discard: true });
        const returnedRunIds = new Set(
          page
            .filter((row) => row.sourceThreadId === target.thread.id)
            .map((row) => row.item.runId),
        );
        const projectInputs = new Map<RunId, {
          firstUserAt: number;
        }>();
        if (view !== "project-conversation" && input.threadId.startsWith("tot-project-bot:") &&
            target.thread.forkedFrom === null) {
          const replyRuns = [...new Set(page.flatMap(({ sourceThreadId, item }) =>
            sourceThreadId === target.thread.id && item.type === "assistant_message" && item.runId !== null
              ? [item.runId] : []))];
          if (replyRuns.length) {
            const { messages } = yield* threadManagement.getThreadRecords(target.thread.id, ["messages"], {
              messageRunIds: replyRuns, messageRoles: ["user"],
            }).pipe(Effect.mapError(threadManagementFailure));
            const replyRunMap = yield* ensureRunsLoaded(replyRuns);
            for (const message of messages)
              if (message.runId !== null && message.id === replyRunMap.get(message.runId)?.userMessageId &&
                  projectWorkerUpdateKind(message) === "coordination")
                projectInputs.set(message.runId, { firstUserAt: Infinity });
            for (const message of messages) {
              const route = message.runId === null ? undefined : projectInputs.get(message.runId);
              if (route && message.createdBy === "user")
                route.firstUserAt = Math.min(route.firstUserAt, DateTime.toEpochMillis(message.createdAt));
            }
          }
        }
        const taskIds = new Set<NodeId>();
        let targetWithPageRuns = target;
        if (
          parent !== undefined &&
          target.thread.lineage.parentThreadId === parent.thread.id &&
          target.thread.lineage.relationshipToParent === "subagent"
        ) {
          const pageRunMap = yield* ensureRunsLoaded(
            [...returnedRunIds].filter((id): id is RunId => id !== null),
          );
          if (pageRunMap.size > target.runs.length) {
            targetWithPageRuns = { ...target, runs: [...pageRunMap.values()] };
          }
          const originalId = target.thread.forkedFrom?.type === "node"
            ? target.thread.forkedFrom.nodeId
            : undefined;
          for (const run of targetWithPageRuns.runs) {
            if (!returnedRunIds.has(run.id)) continue;
            const taskId = run.delegatedTaskId ?? originalId;
            if (taskId !== undefined) taskIds.add(taskId);
          }
        }
        const tasks = parent === undefined || taskIds.size === 0
          ? []
          : directAppOwnedChildTasks(
              yield* loadTasks(parent.thread.id, [...taskIds]), targetWithPageRuns, returnedRunIds,
            );
        if (
          parent !== undefined &&
          scope.thread !== undefined &&
          tasks.length > 0 &&
          input.attemptRunId === undefined &&
          (input.textOffset ?? 0) === 0
        ) {
          const { contextTransfers } = yield* threadManagement
            .getThreadRecords(target.thread.id, ["contextTransfers"])
            .pipe(Effect.mapError(threadManagementFailure));
          const targetWithTransfers = { ...targetWithPageRuns, contextTransfers };
          for (const task of tasks) {
            const transfer = taskResultTransfer(parent.thread.id, targetWithTransfers, task);
            const resultRunId = transfer?.sourcePoint.runId ?? delegatedTaskRun(targetWithTransfers, task)?.id;
            const resultRunIds = resultRunId === undefined ? [] : [resultRunId];
            const resultRecords = yield* threadManagement
              .getThreadRecords(target.thread.id, ["messages", "turnItems"], {
                messageRoles: ["assistant"],
                messageRunIds: resultRunIds,
                turnItemRunIds: resultRunIds,
                turnItemTypes: ["assistant_message", "error"],
              })
              .pipe(Effect.mapError(threadManagementFailure));
            if (
              pageIncludesTerminalTaskResult({
                parentThreadId: parent.thread.id,
                page,
                task,
                target: { ...targetWithTransfers, ...resultRecords },
                maxChars,
              })
            ) {
              yield* readTask(
                scope as McpThreadInvocationScope,
                task.id,
                false,
                true,
                "thread-read-acknowledge",
              );
            }
          }
        }
        return {
          ...(nativeAttemptReceipts ? { nativeAttemptReceipts } : {}),
          thread: threadDetail(target, timeline.totalItems, shell, yield* Clock.currentTimeMillis, runCount),
          recentRuns: target.runs
            .toSorted((left, right) => right.ordinal - left.ordinal)
            .slice(0, runLimit)
            .map(threadRun),
          ...(timeline.earlierConversation && {
            earlierConversation: timelineItem({
              row: timeline.earlierConversation, workerProgress: true, maxChars, messagesByThreadId, senders,
            }),
          }),
          items: page.map((row) => {
            const route = row.sourceThreadId === target.thread.id && row.item.runId !== null
              ? projectInputs.get(row.item.runId) : undefined;
            return timelineItem({
              row,
              workerProgress: workerView,
              ...(row.sourceThreadId === target.thread.id && row.visibility === "local" && row.item.runId !== null &&
                timeline.attachmentRunIdsPending?.has(row.item.runId) ? { attachmentRunPending: true } : {}),
              ...(input.workerDetail ? { workerDetail: true } : {}),
              ...(route ? { projectCoordination: route } : {}),
              maxChars,
              messagesByThreadId,
              senders,
              merge: mergesByItem.get(row.item.id),
              ...(input.itemId === undefined ? {} : { textOffset: input.textOffset ?? 0 }),
            });
          }),
          nextPosition: page.at(-1)?.position ?? null,
          hasMore: timeline.hasMore,
        } satisfies OrchestratorMcpThreadReadResult;
      }),
    sendToThread: (scope, input) =>
      Effect.gen(function* () {
        const { parent, limits } = yield* loadCaller(scope);
        const shell = yield* threadManagement.getThreadShell(input.threadId)
          .pipe(Effect.mapError(threadManagementFailure));
        if (shell === null || shell.deletedAt !== null)
          return yield* failure("thread_not_found", `Thread ${input.threadId} was not found.`);
        const target = { thread: shell };
        yield* assertLiveCallerForOtherThread(scope, parent, target);
        yield* resolveRuntimeMode(limits.runtimeMode, target.thread.runtimeMode);
        yield* resolveInteractionMode(limits.interactionMode, target.thread.interactionMode);

        // A worker report must not steer or restart the project bot's current reply.
        // The user's own messages still use the normal active-turn steering path.
        const workerReport =
          target.thread.id.startsWith("tot-project-bot:") &&
          parent?.thread.lineage.parentThreadId === target.thread.id &&
          parent.thread.lineage.relationshipToParent === "subagent";
        if ((input.projectUpdate !== undefined || input.projectDiagnostic !== undefined) && !workerReport)
          return yield* failure("invalid_request", "Only a project worker can classify a message to its owning project bot.");
        let workerTaskId: NodeId | undefined;
        if (workerReport) {
          let sourceRun = ThreadManagementService.latestActiveRun(parent);
          if (!sourceRun?.delegatedTaskId && sourceRun?.restartContinuationOfRunId) {
            const { runs } = yield* threadManagement.getThreadRecords(parent.thread.id, ["runs"])
              .pipe(Effect.mapError(threadManagementFailure));
            while (sourceRun && !sourceRun.delegatedTaskId && sourceRun.restartContinuationOfRunId) {
              const { ordinal, restartContinuationOfRunId }: typeof runs[number] = sourceRun;
              sourceRun = runs.find((run) => run.id === restartContinuationOfRunId && run.ordinal < ordinal);
            }
          }
          const fork = parent.thread.forkedFrom;
          const taskId = sourceRun?.delegatedTaskId ??
            (sourceRun?.ordinal === 1 && fork?.type === "node" ? fork.nodeId : undefined);
          if (taskId === undefined || parent.thread.projectId !== target.thread.projectId)
            return yield* failure("task_not_found", "A worker message needs its active project assignment.");
          const { subagents } = yield* loadTasks(target.thread.id, [taskId]);
          const assignment = subagents.find((task) => task.id === taskId &&
            task.origin === "app_owned" && task.childThreadId === parent.thread.id &&
            task.completionDelivery?.state !== "disposed" &&
            (task.status === "pending" || task.status === "running" || task.status === "waiting"),
          );
          if (!assignment)
            return yield* failure("task_not_found", "The active assignment does not belong to this project bot.");
          workerTaskId = assignment.id;
        }
        const mode = workerReport ? "queue" : (input.mode ?? "auto");
        const key = yield* requestKey(input.clientRequestId);
        const projectFollowup = parent?.thread.id.startsWith("tot-project-bot:") &&
          target.thread.lineage.parentThreadId === parent.thread.id &&
          target.thread.lineage.relationshipToParent === "subagent" &&
          target.thread.projectId === parent.thread.projectId;
        const owner = workerTaskId ?? (projectFollowup ? input.workerInputId : undefined);
        const dispatchScope = parent && owner ? yield* projectScope(scope, parent.thread.id, owner) : scope;
        const send = { scope: dispatchScope, requestKey: key, operation: "thread-send" };
        const messageId = stableOperationMessageId(send);
        const commandId = stableCommandId(send);
        let evidence = "";
        let attachments: ChatAttachment[] = [];
        if ((input.workerReference || input.attachmentNames) && !projectFollowup)
          return yield* failure("invalid_request", "Only a project bot may forward references to its own worker.");
        // An authenticated worker's report can quote an earlier instruction, but it
        // does not transfer user authority back to its project bot.
        if (input.workerDocumentUnavailable && !(yield* threadManagement.hasReceipt(commandId)))
          return yield* failure("invalid_request", "Choose an unambiguous document name from this project.");
        if ((input.userEvidence || input.attachmentNames) && !workerReport) {
          const run = parent && ThreadManagementService.latestActiveRun(parent);
          if (!projectFollowup || !run)
            return yield* failure("invalid_request", "User evidence can accompany a project bot's follow-up to its own worker.");
          if (!(yield* threadManagement.hasReceipt(commandId)))
            ({ evidence, attachments } = yield* projectWorkerInputs(parent.thread.id, run.id, input, target.thread));
        }
        const report = workerTaskId === undefined ? undefined : projectWorkerMessage(input);
        if ((report?.update === "note" || report?.update === "progress") && workerTaskId !== undefined && parent) {
          yield* threadManagement.dispatch({
            type: "project.worker-note.record",
            commandId,
            threadId: input.threadId, senderThreadId: parent.thread.id, taskId: workerTaskId,
            messageId, text: report.text,
            ...(report.update === "progress" ? { display: true as const } : {}),
          }).pipe(Effect.mapError((error) => failure("orchestration_error", errorMessage(error))));
          return {
            threadId: input.threadId, messageId, runId: null, taskId: workerTaskId,
            status: "recorded", delivery: "recorded",
          } satisfies OrchestratorMcpThreadSendResult;
        }
        const result = yield* withWorkerFiles(input.threadId, attachments,
          copies => threadManagement.sendToThread({
            projectId: target.thread.projectId,
            commandId,
            threadId: input.threadId,
            ...(workerReport || input.resumeRunId === undefined ? {} : { resumeRunId: input.resumeRunId }),
            ...(parent === undefined ? {} : { senderThreadId: parent.thread.id }),
            ...(workerTaskId === undefined ? {} : { notification: {
              source: { kind: "delegated_task" as const, taskIds: [workerTaskId], ...(parent ? { childThreadId: parent.thread.id } : {}) },
              outcome: "updated" as const,
              summary: report?.update === "coordination" ? "Worker coordination" : "Worker message",
              detail: report?.text ?? input.message,
              projectUpdate: report?.update ?? "report",
            } }),
            messageId,
            text: report?.text ?? [input.message, evidence].filter(Boolean).join("\n\n"),
            attachments: copies,
            workerReference: input.workerReference,
            ...(projectFollowup && input.workerInputId ? { workerInputId: input.workerInputId } : {}),
            mode,
            createdBy: "agent",
            creationSource: workerTaskId === undefined ? "mcp" : "server",
          }),
          receipt => receipt.message.attachments,
        ).pipe(
            Effect.mapError((error) =>
              isThreadManagementError(error)
                ? threadManagementFailure(error)
                : failure(
                    "orchestration_error",
                    `Unable to send to thread ${input.threadId}: ${errorMessage(error)}`,
                  ),
            ),
          );
        return {
          threadId: input.threadId,
          messageId,
          runId: result.run.id,
          ...(result.run.delegatedTaskId === undefined
            ? {}
            : { taskId: result.run.delegatedTaskId }),
          status: result.run.status,
          delivery: result.delivery,
          ...(result.run.queueHeld === true ? { queueHeld: true } : {}),
        } satisfies OrchestratorMcpThreadSendResult;
      }),
    waitForThread: (scope, input) =>
      Effect.gen(function* () {
        const { target } = yield* loadScopedThread(scope, input.threadId);
        const result = yield* threadManagement
          .waitForThread({
            projectId: target.thread.projectId,
            threadId: input.threadId,
            ...(input.runId === undefined ? {} : { runId: input.runId }),
            timeoutMs: Math.min(
              MAX_WAIT_TIMEOUT_MS,
              Math.max(1, input.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS),
            ),
          })
          .pipe(Effect.mapError(threadManagementFailure));
        return {
          threadId: input.threadId,
          runId: result.run?.id ?? null,
          status: result.run === null ? "idle" : runOutcome(result.run),
          timedOut: result.timedOut,
        } satisfies OrchestratorMcpThreadWaitResult;
      }),
    interruptThread: (scope, input) =>
      Effect.gen(function* () {
        const { parent, limits, target } = yield* loadScopedThread(scope, input.threadId);
        yield* assertLiveCallerForOtherThread(scope, parent, target);
        yield* resolveRuntimeMode(limits.runtimeMode, target.thread.runtimeMode);
        yield* resolveInteractionMode(limits.interactionMode, target.thread.interactionMode);
        const key = yield* requestKey(input.clientRequestId);
        const result = yield* threadManagement
          .interruptThread({
            projectId: target.thread.projectId,
            commandId: stableCommandId({
              scope,
              requestKey: key,
              operation: "thread-interrupt",
            }),
            threadId: input.threadId,
            ...(input.runId === undefined ? {} : { runId: input.runId }),
            ...(input.reason === undefined ? {} : { reason: input.reason }),
          })
          .pipe(
            Effect.mapError((error) =>
              isThreadManagementError(error)
                ? threadManagementFailure(error)
                : failure(
                    "orchestration_error",
                    `Unable to interrupt thread ${input.threadId}: ${errorMessage(error)}`,
                  ),
            ),
          );
        if (result.type === "no_active_run") {
          return {
            threadId: input.threadId,
            runId: null,
            status: "no_active_run",
          } satisfies OrchestratorMcpThreadInterruptResult;
        }
        return {
          threadId: input.threadId,
          runId: result.run.id,
          status: result.type === "already_terminal" ? result.run.status : "interrupt_requested",
        } satisfies OrchestratorMcpThreadInterruptResult;
      }),
  });
});

export const layer: Layer.Layer<
  OrchestratorMcpService,
  never,
  | Crypto.Crypto
  | ThreadManagementService.ThreadManagementService
  | ThreadLaunchService.ThreadLaunchService
  | GitVcsDriver.GitVcsDriver
  | ProviderRegistry.ProviderRegistry
  | ProviderAdapterRegistry.ProviderAdapterRegistryV2
  | ScheduledTaskService.ScheduledTaskService
  | ProjectService.ProjectService
  | SecretRequests.SecretRequests
  | ServerSettings.ServerSettingsService
> = Layer.effect(OrchestratorMcpService, make);
