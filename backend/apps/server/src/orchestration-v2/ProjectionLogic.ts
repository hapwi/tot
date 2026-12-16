import type { OrchestrationV2ContextTransfer } from "@t3tools/contracts";
import { applyThreadPullRequestLinkUpdate } from "@t3tools/shared/threadPullRequests";
import * as Stream from "effect/Stream";
import type {
  OrchestrationV2SearchThreadInput,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2ThreadHistoryPage,
} from "@t3tools/contracts";
import {
  latestRootProviderFailure,
  latestUnheldRun,
  runRanAfter,
  threadErrorSummary,
  usageLimitRunPresentedAsLatest,
} from "@t3tools/shared/orchestrationV2ThreadError";
import { threadPullRequestsOf } from "@t3tools/shared/threadPullRequests";
import type {
  NativeFailureEvidence,
  NativeAttemptReceipts,
  OrchestrationV2AppThread,
  OrchestrationV2CheckpointScope,
  OrchestrationV2ExecutionNode,
  OrchestrationV2PlanArtifact,
  PlanId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShellSnapshot,
  OrchestrationV2ShellThreadStatus,
  OrchestrationV2ThreadShell,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
} from "@t3tools/contracts";
import {
  OrchestrationV2AppThreadJson as OrchestrationV2AppThreadJsonSchema,
  OrchestrationV2CheckpointJson as OrchestrationV2CheckpointJsonSchema,
  OrchestrationV2CheckpointScopeJson as OrchestrationV2CheckpointScopeJsonSchema,
  OrchestrationV2ContextHandoffJson as OrchestrationV2ContextHandoffJsonSchema,
  OrchestrationV2ContextTransferJson as OrchestrationV2ContextTransferJsonSchema,
  OrchestrationV2ConversationMessageJson as OrchestrationV2ConversationMessageJsonSchema,
  OrchestrationV2ExecutionNodeJson as OrchestrationV2ExecutionNodeJsonSchema,
  OrchestrationV2PlanArtifact as OrchestrationV2PlanArtifactSchema,
  OrchestrationV2ProviderSessionJson as OrchestrationV2ProviderSessionJsonSchema,
  OrchestrationV2ProviderThreadJson as OrchestrationV2ProviderThreadJsonSchema,
  OrchestrationV2ProviderTurnJson as OrchestrationV2ProviderTurnJsonSchema,
  OrchestrationV2RunAttemptJson as OrchestrationV2RunAttemptJsonSchema,
  OrchestrationV2RunJson as OrchestrationV2RunJsonSchema,
  OrchestrationV2RuntimeRequestJson as OrchestrationV2RuntimeRequestJsonSchema,
  OrchestrationV2SubagentJson as OrchestrationV2SubagentJsonSchema,
  OrchestrationV2TurnItemJson as OrchestrationV2TurnItemJsonSchema,
  orchestrationV2RunWorkStartedAt,
  RunId,
  MessageId,
  RuntimeRequestId,
  CheckpointScopeId,
  ThreadId,
  TurnItemId,
  NodeId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import {
  createOrchestrationV2TurnItemVisibility,
  isOrchestrationV2SupersededInterrupt,
} from "@t3tools/shared/orchestrationV2Timeline";
import { derivePendingBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class ProjectionStoreApplyEventError extends Schema.TaggedError<ProjectionStoreApplyEventError>()(
  "ProjectionStoreApplyEventError",
  {
    eventType: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to apply orchestration projection event ${this.eventType}.`;
  }
}

export class ProjectionStoreSetupError extends Schema.TaggedError<ProjectionStoreSetupError>()(
  "ProjectionStoreSetupError",
  {
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return "Failed to initialize orchestration projection store.";
  }
}

export class ProjectionStoreThreadNotFoundError extends Schema.TaggedError<ProjectionStoreThreadNotFoundError>()(
  "ProjectionStoreThreadNotFoundError",
  {
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return `No orchestration projection exists for thread ${this.threadId}.`;
  }
}

export class ProjectionStoreReadError extends Schema.TaggedError<ProjectionStoreReadError>()(
  "ProjectionStoreReadError",
  {
    threadId: ThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to read orchestration projection for thread ${this.threadId}.`;
  }
}

export const ProjectionStoreV2Error = Schema.Union([
  ProjectionStoreSetupError,
  ProjectionStoreApplyEventError,
  ProjectionStoreThreadNotFoundError,
  ProjectionStoreReadError,
]);
export type ProjectionStoreV2Error = typeof ProjectionStoreV2Error.Type;

export type ProjectionRecoveryKind =
  | "queued-runs"
  | "runtime"
  | "subagent-results"
  | "delegated-completions";

export type ProjectionLimitRecoveryCandidate = Pick<
  OrchestrationV2ThreadShell,
  | "id"
  | "status"
  | "lastErrorClass"
  | "latestRunId"
  | "usageLimitResetAt"
  | "archivedAt"
  | "settledOverride"
  | "pendingRuntimeRequest"
  | "latestRunCompletedAt"
  | "updatedAt"
  | "limitRecovery"
  | "snoozedUntil"
  | "lineage"
>;

export type ProjectionThreadPullRequests = Pick<
  OrchestrationV2AppThread,
  "id" | "projectId" | "lineage" | "settledOverride" | "settledAt" | "pullRequests"
>;

export type ProjectionSettlementCandidate = Pick<
  OrchestrationV2ThreadShell,
  | "id"
  | "projectId"
  | "branch"
  | "worktreePath"
  | "pullRequests"
  | "linkedPullRequest"
  | "branchPullRequest"
  | "createdAt"
  | "updatedAt"
  | "archivedAt"
  | "settledOverride"
  | "pinnedAt"
  | "autoSettleDisabledAt"
  | "snoozedUntil"
  | "snoozedAt"
  | "latestRunId"
  | "latestRunRequestedAt"
  | "latestRunStartedAt"
  | "latestRunCompletedAt"
  | "latestUserMessageAt"
  | "status"
  | "activityRunStartedAt"
  | "activityRunStatus"
  | "pendingRuntimeRequest"
  | "pendingBackgroundTasks"
> &
  Pick<OrchestrationV2AppThread, "lastSnoozeWakeAt"> & {
    readonly latestUserAuthoredMessageAt: DateTime.Utc | null;
  };

const ProjectionCheckpointContext = Schema.Struct({
  runs: Schema.Array(
    OrchestrationV2RunJsonSchema.mapFields(({ id, ordinal, status }) => ({ id, ordinal, status })),
  ),
  checkpointScopes: Schema.Array(
    OrchestrationV2CheckpointScopeJsonSchema.mapFields(({ id, runId, kind, cwd }) => ({
      id,
      runId,
      kind,
      cwd,
    })),
  ),
  checkpoints: Schema.Array(
    OrchestrationV2CheckpointJsonSchema.mapFields(
      ({ scopeId, runId, appRunOrdinal, status, ref }) => ({
        scopeId,
        runId,
        appRunOrdinal,
        status,
        ref,
      }),
    ),
  ),
});
export type ProjectionCheckpointContext = typeof ProjectionCheckpointContext.Type;
export const decodeCheckpointContext = Schema.decodeUnknownEffect(ProjectionCheckpointContext);

export interface ProjectionCheckpointCaptureContext {
  readonly run: OrchestrationV2Run | undefined;
  readonly rootNode: OrchestrationV2ExecutionNode | undefined;
  readonly scope: OrchestrationV2CheckpointScope | undefined;
  readonly providerThread: OrchestrationV2ProviderThread | undefined;
  readonly readyCheckpointOrdinals: ReadonlyArray<number>;
}

export interface ProjectionProviderControlContext {
  readonly providerThread: OrchestrationV2ThreadProjection["providerThreads"][number] | undefined;
  readonly providerTurn: OrchestrationV2ProviderTurn | undefined;
  readonly attempt: OrchestrationV2ThreadProjection["attempts"][number] | undefined;
  readonly message: OrchestrationV2ConversationMessage | undefined;
  readonly run: OrchestrationV2Run | undefined;
}

export interface ProjectionProviderControlTarget {
  readonly providerThreadId: ProviderThreadId;
  readonly providerTurnId: ProviderTurnId;
  readonly attemptId?: RunAttemptId;
  readonly messageId?: MessageId;
}

export type ProjectionRuntimeRecoveryState = Pick<
  OrchestrationV2ThreadProjection,
  | "thread"
  | "runs"
  | "attempts"
  | "nodes"
  | "subagents"
  | "providerSessions"
  | "providerThreads"
  | "providerTurns"
  | "runtimeRequests"
  | "messages"
  | "turnItems"
>;

export type ProjectionPendingUserInputs = Pick<
  OrchestrationV2ThreadProjection,
  "runtimeRequests" | "nodes" | "turnItems"
>;

export type ProjectionThreadProviderContext = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | "providerSessions" | "providerThreads"
>;
export interface ProjectionRuntimeResponseContext {
  readonly request: OrchestrationV2ThreadProjection["runtimeRequests"][number] | undefined;
  readonly node: OrchestrationV2ThreadProjection["nodes"][number] | undefined;
  readonly item: OrchestrationV2ThreadProjection["turnItems"][number] | undefined;
  readonly session: OrchestrationV2ThreadProjection["providerSessions"][number] | undefined;
}

export interface ProjectionRecordFilter {
  readonly messageRoles?: ReadonlyArray<OrchestrationV2ConversationMessage["role"]>;
  readonly turnItemRunId?: RunId;
  readonly messageIds?: ReadonlyArray<MessageId>;
  readonly messageRunIds?: ReadonlyArray<RunId | null>;
  readonly delegatedCompletionParentRunIds?: ReadonlyArray<RunId>;
  readonly delegatedCompletionOnly?: boolean;
  /** Recovery needs the owners of outstanding deliveries and the runs consuming them. */
  readonly deliveryRunsOnly?: boolean;
  /** Limit a parent's task and result records to the child being reconciled. */
  readonly resultChildId?: ThreadId;
  /** Return only the newest matching messages, keeping reads bounded. */
  readonly messageLimit?: number;
  readonly turnItemRunIds?: ReadonlyArray<RunId | null>;
  readonly runIds?: ReadonlyArray<RunId>;
  /** Read only named delegated tasks, without loading the parent's accumulated task prompts. */
  readonly subagentIds?: ReadonlyArray<NodeId>;
  readonly subagentResultTargetRunIds?: ReadonlyArray<RunId>;
  /** Status-only reads sort matching rows through the status index, rather than scanning history. */
  readonly runStatuses?: ReadonlyArray<OrchestrationV2Run["status"]>;
  /** Keeps active/queued runs, the newest `recentRunLimit` runs by ordinal, plus any explicit `runIds`. */
  readonly recentRunLimit?: number;
  readonly runtimeRequestStatuses?: ReadonlyArray<OrchestrationV2ThreadProjection["runtimeRequests"][number]["status"]>;
  readonly turnItemTypes?: ReadonlyArray<OrchestrationV2TurnItem["type"]>;
  readonly turnItemStatuses?: ReadonlyArray<OrchestrationV2TurnItem["status"]>;
  readonly contextTransferStatuses?: ReadonlyArray<OrchestrationV2ContextTransfer["status"]>;
  readonly omitSettledLeafNodes?: boolean;
  /**
   * Adapted from T3 Code (MIT): skips already-settled subagent tasks whose completion delivery
   * has completed and whose parent run is no longer active.
   */
  readonly omitSettledSubagents?: boolean;
  /**
   * Adapted from T3 Code (MIT): skips provider threads belonging only to settled subagents and
   * uses indexed UNION seeks instead of scanning all nodes and provider_threads.
   */
  readonly omitSettledSubagentRecords?: boolean;
  /**
   * Adapted from T3 Code (MIT): narrows attempts, nodes, messages, provider turns, and
   * user_message turn items to live, queued, latest, latest-executed, named, and keepMessageId
   * runs so long threads do not decode thousands of historical items on every send.
   */
  readonly sinceLastCompaction?: {
    readonly keepRunIds: ReadonlyArray<RunId>;
    /** Keeps the run that already holds this message, for a message that is sent again. */
    readonly keepMessageId?: MessageId;
  };
}

type ProjectionNode =OrchestrationV2ThreadProjection["nodes"][number];
type ProjectionRun = OrchestrationV2ThreadProjection["runs"][number];
const settledLeafNodeKinds: ReadonlySet<ProjectionNode["kind"]> = new Set([
  "tool_call",
  "assistant_message",
  "reasoning",
]);
const settledNodeStatuses: ReadonlySet<ProjectionNode["status"]> = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);
export const activeRunStatuses: ReadonlySet<ProjectionRun["status"]> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

// In-memory twin of the omitSettledLeafNodes SQL clause in readCanonicalProjection.
export const isSettledLeafNode = (node: ProjectionNode, runs: ReadonlyArray<ProjectionRun>) =>
  settledLeafNodeKinds.has(node.kind) &&
  settledNodeStatuses.has(node.status) &&
  node.runId !== null &&
  !runs.some((run) => run.id === node.runId && activeRunStatuses.has(run.status));
export type ProjectionRecordField = Exclude<
  keyof OrchestrationV2ThreadProjection,
  "thread" | "updatedAt" | "visibleTurnItems"
>;
export type ProjectionRecords<K extends ProjectionRecordField> = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | K
>;

export interface ProjectionTimelinePageOptions {
  readonly recent?: boolean;
  readonly beforePosition?: number;
  readonly beforeItemId?: TurnItemId;
  readonly afterPosition?: number;
  readonly itemId?: TurnItemId;
  readonly workerDetail?: true;
  readonly view?: "messages" | "activity" | "project-conversation" | "worker-progress" | "worker-messages";
  readonly limit: number;
}
export interface ProjectionTimelinePage {
  readonly items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly earlierConversation?: OrchestrationV2ProjectedTurnItem;
  readonly totalItems: number;
  readonly hasMore: boolean;
}

export interface ShellSnapshotOptions {
  readonly location?: "active" | "archive";
  readonly projectId?: ProjectId;
  readonly unsettledOnly?: boolean;
}

export type TotOutcomeScope = {
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly nativeThreadId: string;
};

export interface ProjectionStoreV2Shape {
  readonly searchThreadStream: (
    input: OrchestrationV2SearchThreadInput,
  ) => Stream.Stream<OrchestrationV2SearchThreadResult, ProjectionStoreV2Error>;
  readonly searchThread: (
    input: OrchestrationV2SearchThreadInput,
  ) => Effect.Effect<OrchestrationV2SearchThreadResult, ProjectionStoreV2Error>;
  readonly getNativeAttemptObservations: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<Pick<NativeAttemptReceipts, "total" | "items">, ProjectionStoreV2Error>;
  readonly getNativeFailureEvidence: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<NativeFailureEvidence | undefined, ProjectionStoreV2Error>;
  readonly getThreadAttachmentIds: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<string>, ProjectionStoreV2Error>;
  readonly getThreadHistoryPage: (
    threadId: ThreadId,
    cursor: string,
    throughEntryId?: string,
    conversationOnly?: boolean,
  ) => Effect.Effect<OrchestrationV2ThreadHistoryPage, ProjectionStoreV2Error>;
  readonly getTimelinePage: (
    threadId: ThreadId,
    options: ProjectionTimelinePageOptions,
  ) => Effect.Effect<ProjectionTimelinePage, ProjectionStoreV2Error>;
  readonly getMessageCount: (threadId: ThreadId) => Effect.Effect<number, ProjectionStoreV2Error>;
  readonly getRunCount: (threadId: ThreadId) => Effect.Effect<number, ProjectionStoreV2Error>;
  readonly getNextTurnItemOrdinal: (
    threadId: ThreadId,
  ) => Effect.Effect<number, ProjectionStoreV2Error>;
  readonly getTurnItem: (input: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) => Effect.Effect<OrchestrationV2TurnItem | null, ProjectionStoreV2Error>;
  readonly getThreadRecords: <K extends ProjectionRecordField>(
    threadId: ThreadId,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) => Effect.Effect<ProjectionRecords<K>, ProjectionStoreV2Error>;

  readonly apply: (
    event: OrchestrationV2DomainEvent,
  ) => Effect.Effect<void, ProjectionStoreV2Error>;
  readonly getShellSnapshot: (
    options?: ShellSnapshotOptions,
  ) => Effect.Effect<OrchestrationV2ThreadShellSnapshot, ProjectionStoreV2Error>;
  /**
   * Callers that combine the shell with other reads run this inside their own
   * transaction and the returned decode after it commits, so the shared
   * connection is not held while thousands of rows are converted.
   */
  readonly readShellSnapshot: (
    options?: ShellSnapshotOptions,
  ) => Effect.Effect<
    Effect.Effect<OrchestrationV2ThreadShellSnapshot, ProjectionStoreV2Error>,
    ProjectionStoreV2Error
  >;
  readonly getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadShell | null, ProjectionStoreV2Error>;
  readonly getThread: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2AppThread, ProjectionStoreV2Error>;
  readonly getLimitRecoveryCandidates: (options: {
    readonly now: DateTime.Utc;
    readonly autoResume: boolean;
    readonly snooze: boolean;
    readonly projectWorkers?: boolean;
  }) => Effect.Effect<ReadonlyArray<ProjectionLimitRecoveryCandidate>, ProjectionStoreV2Error>;
  readonly getSettlementCandidates: (
    threadId?: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ProjectionSettlementCandidate>, ProjectionStoreV2Error>;
  readonly getThreadsWithPullRequests: (
    threadId?: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ProjectionThreadPullRequests>, ProjectionStoreV2Error>;
  readonly getThreadWorktreePaths: (includeArchived?: boolean) => Effect.Effect<
    ReadonlyArray<{ readonly threadId: ThreadId; readonly worktreePath: string }>,
    ProjectionStoreV2Error
  >;
  readonly getTurnStartContext: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<
    Pick<
      OrchestrationV2ThreadProjection,
      | "thread"
      | "runs"
      | "attempts"
      | "nodes"
      | "subagents"
      | "providerSessions"
      | "providerThreads"
      | "providerTurns"
      | "messages"
      | "checkpointScopes"
      | "contextHandoffs"
      | "contextTransfers"
      | "turnItems"
    > & {
      readonly hasConversation: boolean;
      /**
       * Handoffs already delivered to a native thread are read without their stored history and
       * omitted item IDs; getContextHandoffs loads those in full when a turn needs them.
       */
      readonly slimContextHandoffIds?: ReadonlySet<string>;
      /** Runs, attempts and provider turns hold recent and unsettled history only. */
      readonly boundedRunHistory?: boolean;
    },
    ProjectionStoreV2Error
  >;
  readonly getContextHandoffs: (
    threadId: ThreadId,
    handoffIds: ReadonlyArray<string>,
  ) => Effect.Effect<
    OrchestrationV2ThreadProjection["contextHandoffs"],
    ProjectionStoreV2Error
  >;
  readonly getUnacknowledgedTotOutcomes: (
    scope: TotOutcomeScope,
    since: DateTime.Utc,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2ConversationMessage>, ProjectionStoreV2Error>;
  readonly acknowledgeTotOutcomes: (
    scope: TotOutcomeScope,
    messageIds: ReadonlyArray<MessageId>,
  ) => Effect.Effect<void, ProjectionStoreV2Error>;
  readonly getTurnStartHistory: (
    threadId: ThreadId,
    runIds?: ReadonlyArray<RunId>,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2TurnItem>, ProjectionStoreV2Error>;
  readonly getThreadProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadProjection, ProjectionStoreV2Error>;
  readonly getRuntimeRecoveryProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<ProjectionRuntimeRecoveryState, ProjectionStoreV2Error>;
  readonly getPendingNativeUserInputs: (
    threadId: ThreadId,
    providerTurnId: ProviderTurnId,
  ) => Effect.Effect<ProjectionPendingUserInputs, ProjectionStoreV2Error>;
  readonly getPlan: (
    threadId: ThreadId,
    planId: PlanId,
  ) => Effect.Effect<OrchestrationV2PlanArtifact | undefined, ProjectionStoreV2Error>;
  readonly hasUnpairedRunInterruptRequest: (
    threadId: ThreadId,
    requestId: TurnItemId,
    resultId: TurnItemId,
  ) => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly isNodeStored: (
    node: OrchestrationV2ExecutionNode,
  ) => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly getRuntimeRequest: (
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  ) => Effect.Effect<
    OrchestrationV2ThreadProjection["runtimeRequests"][number] | undefined,
    ProjectionStoreV2Error
  >;
  readonly getProviderControlContext: (
    threadId: ThreadId,
    target: ProjectionProviderControlTarget,
  ) => Effect.Effect<ProjectionProviderControlContext, ProjectionStoreV2Error>;
  readonly getRunningTurnContext: (
    threadId: ThreadId,
  ) => Effect.Effect<
    Pick<ProjectionProviderControlContext, "run" | "providerThread" | "providerTurn">,
    ProjectionStoreV2Error
  >;
  readonly getThreadProviderContext: (
    threadId: ThreadId,
    targetInstanceId?: ProviderInstanceId,
  ) => Effect.Effect<ProjectionThreadProviderContext, ProjectionStoreV2Error>;
  readonly getRuntimeResponseContext: (
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  ) => Effect.Effect<ProjectionRuntimeResponseContext, ProjectionStoreV2Error>;
  readonly getCheckpointContext: (
    threadId: ThreadId,
  ) => Effect.Effect<ProjectionCheckpointContext, ProjectionStoreV2Error>;
  readonly getCheckpointCaptureContext: (
    threadId: ThreadId,
    target: { readonly runId: RunId; readonly scopeId: CheckpointScopeId },
  ) => Effect.Effect<ProjectionCheckpointCaptureContext, ProjectionStoreV2Error>;
  readonly getRunMessage: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<OrchestrationV2ConversationMessage | undefined, ProjectionStoreV2Error>;
  readonly canStartQueuedRun: (
    threadId: ThreadId,
  ) => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly getRecoveryThreadIds: (
    kind: ProjectionRecoveryKind,
  ) => Effect.Effect<ReadonlyArray<ThreadId>, ProjectionStoreV2Error>;
  readonly getUnreadableThreadIds: () => Effect.Effect<
    ReadonlyArray<ThreadId>,
    ProjectionStoreV2Error
  >;
  readonly getThreadSnapshot: (threadId: ThreadId) => Effect.Effect<
    {
      readonly schemaVersion: number;
      readonly snapshotSequence: number;
      readonly projection: OrchestrationV2ThreadProjection;
    },
    ProjectionStoreV2Error
  >;
  readonly getThreadSnapshotWindow: (
    threadId: ThreadId,
    options: {
      readonly rowLimit: number;
      readonly userTurnLimit?: number | undefined;
      readonly anchorItemId?: TurnItemId | undefined;
      readonly anchorThreadId?: ThreadId | undefined;
      readonly requiredRunId?: RunId | undefined;
    },
  ) => Effect.Effect<
    {
      readonly schemaVersion: number;
      readonly snapshotSequence: number;
      readonly projection: OrchestrationV2ThreadProjection;
    },
    ProjectionStoreV2Error
  >;
}

export const ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION = 2;

export const isNonCompactionInput = (message: OrchestrationV2ConversationMessage) =>
  message.role === "user" &&
  (message.text.trim().toLowerCase() !== "/compact" || message.attachments.length > 0);

/** Recent runs (and provider turns) turn start reads; older settled history is loaded on demand. */
export const TURN_START_RECENT_RUNS = 64;

export function turnStartMessageIds(
  runs: ReadonlyArray<OrchestrationV2Run>,
  handoffs: OrchestrationV2ThreadProjection["contextHandoffs"],
  run: OrchestrationV2Run,
): ReadonlyArray<MessageId> {
  const ids = new Set([run.userMessageId]);
  // Historical compaction inputs only affect deferred handoffs and delivery of restart notes.
  const handoffRuns = new Set(
    handoffs
      .filter((handoff) =>
        handoff.status === "ready" &&
        handoff.toProviderThreadId === run.providerThreadId &&
        handoff.delivery === undefined,
      )
      .map((handoff) => handoff.targetRunId),
  );
  let firstNote: OrchestrationV2Run | undefined;
  if (run.providerThreadId !== null && run.restartContinuationOfRunId === undefined) {
    for (const source of runs) {
      if (source.providerThreadId === run.providerThreadId &&
          (source.restartCancelledBackgroundWork?.length ?? 0) > 0 &&
          runRanAfter(run, source) &&
          (firstNote === undefined || runRanAfter(firstNote, source))) {
        firstNote = source;
      }
    }
  }
  for (const source of runs) {
    if (
      (source.status === "completed" && handoffRuns.has(source.id)) ||
      (source.providerThreadId === run.providerThreadId &&
        source.status !== "rolled_back" &&
        source.activeAttemptId !== null &&
          firstNote !== undefined &&
          runRanAfter(source, firstNote))
    ) {
      ids.add(source.userMessageId);
    }
  }
  return [...ids];
}

export function needsRecovery(
  projection: OrchestrationV2ThreadProjection,
  kind: ProjectionRecoveryKind,
  parent?: Pick<OrchestrationV2ThreadProjection, "subagents" | "contextTransfers">,
): boolean {
  if (projection.thread.deletedAt !== null) return false;
  switch (kind) {
    case "queued-runs":
      return (
        projection.thread.archivedAt === null &&
        projection.runs.some((run) => run.status === "queued") &&
        !projection.runs.some((run) =>
          ["preparing", "starting", "running", "waiting"].includes(run.status),
        )
      );
    case "delegated-completions":
      return projection.runs.some((run) => run.delegatedCompletion?.delivery != null);
    case "subagent-results": {
      const parentThreadId = projection.thread.lineage.parentThreadId;
      return (
        projection.thread.lineage.relationshipToParent === "subagent" &&
        parentThreadId !== null &&
        projection.thread.forkedFrom?.type === "node" &&
        ((parent?.subagents ?? []).some(
          (task) =>
            task.origin === "app_owned" &&
            task.result === null &&
            task.childThreadId === projection.thread.id &&
            projection.runs.some(
              (run) =>
                run.delegatedTaskId === task.id &&
                ["completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(
                  run.status,
                ),
            ),
        ) ||
          (["completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(
            latestUnheldRun(projection.runs)?.status ?? "idle",
          ) &&
            ![...projection.contextTransfers, ...(parent?.contextTransfers ?? [])].some(
              (transfer) =>
                transfer.type === "subagent_result" &&
                transfer.sourceThreadId === projection.thread.id &&
                transfer.targetThreadId === parentThreadId,
            )))
      );
    }
    case "runtime":
      return (
        projection.runs.some(
          (run) =>
            ["preparing", "starting", "running", "waiting"].includes(run.status) ||
            (run.status === "queued" && run.queueHeld !== true),
        ) ||
        projection.runtimeRequests.some((request) => request.status === "pending") ||
        projection.subagents.some(
          (subagent) =>
            subagent.origin === "provider_native" &&
            ["pending", "running", "waiting"].includes(subagent.status),
        ) ||
        projection.providerSessions.some(
          (session) => session.status !== "stopped" && session.status !== "error",
        ) ||
        projection.providerThreads.some(
          (thread) =>
            thread.status === "active" || (thread.pendingBackgroundTasks?.length ?? 0) > 0,
        ) ||
        projection.turnItems.some(
          (item) =>
            ["command_execution", "dynamic_tool", "subagent"].includes(item.type) &&
            ["pending", "running", "waiting"].includes(item.status) &&
            !projection.runs.some((run) => run.id === item.runId && run.status === "rolled_back"),
        )
      );
  }
}

function upsertById<T extends { readonly id: string }>(items: ReadonlyArray<T>, next: T): Array<T> {
  let index = -1;
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]!.id === next.id) {
      index = i;
      break;
    }
  }
  const updated = items.slice();
  if (index === -1) {
    updated.push(next);
  } else {
    updated[index] = next;
  }
  return updated;
}

function findRunStatusFromEnd(
  runs: ReadonlyArray<OrchestrationV2Run>,
  runId: OrchestrationV2TurnItem["runId"],
): OrchestrationV2Run["status"] | undefined {
  if (runId === null) return undefined;
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i]!;
    if (run.id === runId) return run.status;
  }
  return undefined;
}

function applyTurnItemIncremental(
  projection: OrchestrationV2ThreadProjection,
  occurredAt: DateTime.Utc,
  item: OrchestrationV2TurnItem,
): OrchestrationV2ThreadProjection {
  const prevItems = projection.turnItems;
  let existingIndex = -1;
  for (let i = prevItems.length - 1; i >= 0; i--) {
    if (prevItems[i]!.id === item.id) {
      existingIndex = i;
      break;
    }
  }
  const turnItems = prevItems.slice();
  if (existingIndex === -1) {
    turnItems.push(item);
  } else {
    turnItems[existingIndex] = item;
  }
  const thread = { ...projection.thread, updatedAt: occurredAt };

  const prevVisible = projection.visibleTurnItems;
  if (
    item.type === "run_interrupt_request" ||
    item.type === "run_interrupt_result" ||
    (prevVisible.length === 0 && prevItems.length > 0)
  ) {
    return withLocalVisibleTurnItems({
      ...projection,
      thread,
      updatedAt: occurredAt,
      turnItems,
    });
  }

  const runStatus = findRunStatusFromEnd(projection.runs, item.runId);
  const visible =
    runStatus !== "rolled_back" &&
    !(runStatus === "cancelled" && item.type === "user_message" && item.inputIntent === "queued_turn");

  if (existingIndex === -1) {
    let visibleTurnItems = prevVisible;
    if (visible) {
      const nextVisible = prevVisible.slice();
      nextVisible.push({
        position: prevVisible.length,
        visibility: "local",
        sourceThreadId: item.threadId,
        sourceItemId: item.id,
        item,
      });
      visibleTurnItems = nextVisible;
    }
    return { ...projection, thread, updatedAt: occurredAt, turnItems, visibleTurnItems };
  }

  let visibleIndex = -1;
  for (let i = prevVisible.length - 1; i >= 0; i--) {
    if (prevVisible[i]!.sourceItemId === item.id) {
      visibleIndex = i;
      break;
    }
  }
  if (visible && visibleIndex !== -1) {
    const existingRow = prevVisible[visibleIndex]!;
    const visibleTurnItems = prevVisible.slice();
    visibleTurnItems[visibleIndex] = { ...existingRow, item };
    return { ...projection, thread, updatedAt: occurredAt, turnItems, visibleTurnItems };
  }
  if (!visible && visibleIndex === -1) {
    return { ...projection, thread, updatedAt: occurredAt, turnItems };
  }
  return withLocalVisibleTurnItems({
    ...projection,
    thread,
    updatedAt: occurredAt,
    turnItems,
  });
}

export function upsertProviderTurn(
  turns: ReadonlyArray<OrchestrationV2ProviderTurn>,
  next: OrchestrationV2ProviderTurn,
): Array<OrchestrationV2ProviderTurn> {
  const current = turns.find((turn) => turn.id === next.id);
  return upsertById(turns, {
    ...next,
    ...((next.tokenUsage ?? current?.tokenUsage) === undefined
      ? {}
      : { tokenUsage: next.tokenUsage ?? current?.tokenUsage }),
  });
}

/** A stale run snapshot must not erase fields that other events recorded on the run. */
function preserveRunRecordedFields(
  current: OrchestrationV2Run | undefined,
  next: OrchestrationV2Run,
): OrchestrationV2Run {
  if (current === undefined) return next;
  return {
    ...next,
    ...(next.delegatedCompletion === undefined && current.delegatedCompletion !== undefined
      ? { delegatedCompletion: current.delegatedCompletion }
      : {}),
    ...(next.delegatedTaskId === undefined && current.delegatedTaskId !== undefined
      ? { delegatedTaskId: current.delegatedTaskId }
      : {}),
    ...(next.restartCancelledBackgroundWork === undefined &&
    current.restartCancelledBackgroundWork !== undefined
      ? { restartCancelledBackgroundWork: current.restartCancelledBackgroundWork }
      : {}),
  };
}

function preserveCompletionDelivery(
  current: OrchestrationV2Subagent | undefined,
  next: OrchestrationV2Subagent,
): OrchestrationV2Subagent {
  if (next.completionDelivery !== undefined || current?.completionDelivery === undefined) {
    return next;
  }
  return { ...next, completionDelivery: current.completionDelivery };
}

export function emptyProjection(
  event: Extract<OrchestrationV2DomainEvent, { readonly type: "thread.created" }>,
): OrchestrationV2ThreadProjection {
  return {
    thread: event.payload,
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
    updatedAt: event.occurredAt,
  };
}

export function isQueuedProviderThreadPlaceholder(providerThread: OrchestrationV2ProviderThread): boolean {
  return (
    providerThread.status === "not_loaded" &&
    providerThread.firstRunOrdinal === null &&
    providerThread.nativeThreadRef === null &&
    providerThread.providerSessionId === null
  );
}

export function applyToProjection(
  projection: OrchestrationV2ThreadProjection,
  event: OrchestrationV2DomainEvent,
): OrchestrationV2ThreadProjection {
  if (event.type === "turn-item.updated") {
    return applyTurnItemIncremental(projection, event.occurredAt, event.payload);
  }
  const base = {
    ...projection,
    thread: {
      ...projection.thread,
      updatedAt: event.occurredAt,
    },
    updatedAt: event.occurredAt,
  };

  switch (event.type) {
    case "thread.pull-request-link-updated":
      return {
        ...base,
        thread: applyThreadPullRequestLinkUpdate(projection.thread, event.payload),
      };
    case "thread.created":
    case "thread.archived":
    case "thread.unarchived":
    case "thread.deleted":
    case "thread.settled":
    case "thread.unsettled":
    case "thread.snoozed":
    case "thread.unsnoozed":
    case "thread.auto-settle-set":
    case "thread.pinned":
    case "thread.unpinned":
    case "thread.pin-reordered":
    case "thread.active-reordered":
    case "thread.metadata-updated":
    case "thread.pull-request-synced":
    case "thread.runtime-mode-updated":
    case "thread.interaction-mode-updated":
    case "thread.model-selection-updated":
    case "thread.provider-switched":
      return {
        ...base,
        thread: event.payload,
      };
    case "thread.visited":
    case "thread.marked-unread":
      return {
        ...projection,
        thread: event.payload,
      };
    case "run.created":
    case "run.updated": {
      const existingRun = base.runs.find((run) => run.id === event.payload.id);
      const nextRun = preserveRunRecordedFields(existingRun, event.payload);
      const nextProjection = {
        ...base,
        runs: upsertById(base.runs, nextRun),
      };
      const visibilityMayChange =
        existingRun?.status !== nextRun.status &&
        (existingRun?.status === "rolled_back" ||
          existingRun?.status === "cancelled" ||
          nextRun.status === "rolled_back" ||
          nextRun.status === "cancelled");
      return visibilityMayChange ? withLocalVisibleTurnItems(nextProjection) : nextProjection;
    }
    case "run.background-work-cancelled":
      return {
        ...base,
        runs: base.runs.map((run) =>
          run.id === event.payload.runId
            ? {
                ...run,
                restartCancelledBackgroundWork: event.payload.restartCancelledBackgroundWork,
              }
            : run,
        ),
      };
    case "run-attempt.created":
    case "run-attempt.updated": {
      const existingAttempt = base.attempts.find((attempt) => attempt.id === event.payload.id);
      const nextProjection = {
        ...base,
        attempts: upsertById(base.attempts, event.payload),
      };
      const visibilityMayChange =
        existingAttempt?.status !== event.payload.status &&
        (existingAttempt?.status === "superseded" || event.payload.status === "superseded");
      return visibilityMayChange ? withLocalVisibleTurnItems(nextProjection) : nextProjection;
    }
    case "node.updated":
      return {
        ...base,
        nodes: upsertById(base.nodes, event.payload),
      };
    case "subagent.updated":
      return {
        ...base,
        subagents: upsertById(
          base.subagents,
          preserveCompletionDelivery(
            base.subagents.find((task) => task.id === event.payload.id),
            event.payload,
          ),
        ),
      };
    case "provider-session.attached":
    case "provider-session.updated":
      return {
        ...base,
        providerSessions: upsertById(base.providerSessions, event.payload),
      };
    case "provider-session.detached":
      return {
        ...base,
        providerSessions: base.providerSessions.filter(
          (session) => session.id !== event.payload.providerSessionId,
        ),
      };
    case "provider-thread.updated":
      return {
        ...base,
        thread:
          event.payload.appThreadId === base.thread.id &&
          !isQueuedProviderThreadPlaceholder(event.payload)
            ? {
                ...base.thread,
                activeProviderThreadId: event.payload.id,
              }
            : base.thread,
        providerThreads: upsertById(base.providerThreads, event.payload),
      };
    case "provider-turn.updated":
      return {
        ...base,
        providerTurns: upsertProviderTurn(base.providerTurns, event.payload),
      };
    case "runtime-request.updated":
      return {
        ...base,
        runtimeRequests: upsertById(base.runtimeRequests, event.payload),
      };
    case "message.updated":
      return {
        ...base,
        messages: upsertById(base.messages, event.payload),
      };
    case "plan.updated":
      return {
        ...base,
        plans: upsertById(base.plans, event.payload),
      };
    case "checkpoint-scope.created":
      return {
        ...base,
        checkpointScopes: upsertById(base.checkpointScopes, event.payload),
      };
    case "checkpoint.captured":
      return {
        ...base,
        checkpoints: upsertById(base.checkpoints, event.payload),
      };
    case "checkpoint.rollback-requested":
      return base;
    case "context-handoff.updated":
      return {
        ...base,
        contextHandoffs: upsertById(base.contextHandoffs, event.payload),
      };
    case "context-transfer.created":
    case "context-transfer.updated":
      return {
        ...base,
        contextTransfers: upsertById(base.contextTransfers, event.payload),
      };
  }
}

/**
 * Provider sessions are process-scoped: one session row can be bound to several app
 * threads. Updating that row changes what every bound thread reads, even though the
 * application event itself belongs to one thread stream. Provider thread owners are global
 * too: the latest event wins across app threads.
 */
export interface ProjectionReplayState {
  readonly projections: Map<ThreadId, OrchestrationV2ThreadProjection>;
  readonly providerSessionThreadIds: Map<ProviderSessionId, ReadonlySet<ThreadId>>;
  readonly providerThreadInstanceIds: Map<ProviderThreadId, ProviderInstanceId>;
}

export function makeProjectionReplayState(): ProjectionReplayState {
  return {
    projections: new Map(),
    providerSessionThreadIds: new Map(),
    providerThreadInstanceIds: new Map(),
  };
}

export function applyToProjectionReplayState(
  state: ProjectionReplayState,
  event: OrchestrationV2DomainEvent,
): boolean {
  if (event.type === "thread.created" && !state.projections.has(event.threadId)) {
    state.projections.set(event.threadId, emptyProjection(event));
    return true;
  }

  const current = state.projections.get(event.threadId);
  if (current === undefined) {
    return false;
  }

  let next = applyToProjection(current, event);
  if (event.type === "provider-session.updated") {
    const boundThreadIds = state.providerSessionThreadIds.get(event.payload.id);
    if (boundThreadIds?.has(event.threadId) !== true) {
      next = { ...next, providerSessions: current.providerSessions };
    }
  }
  state.projections.set(event.threadId, next);

  switch (event.type) {
    case "provider-thread.updated": {
      state.providerThreadInstanceIds.set(event.payload.id, event.payload.providerInstanceId);
      // SQL's upsert moves the provider-thread row and its roster to appThreadId.
      for (const [threadId, projection] of state.projections) {
        if (threadId === event.payload.appThreadId) {
          if (threadId !== event.threadId) {
            state.projections.set(threadId, applyToProjection(projection, event));
          }
          continue;
        }
        const providerThreads = projection.providerThreads.filter(
          (thread) => thread.id !== event.payload.id,
        );
        if (providerThreads.length !== projection.providerThreads.length) {
          state.projections.set(threadId, { ...projection, providerThreads });
        }
      }
      break;
    }
    case "provider-session.attached": {
      const boundThreadIds = new Set(state.providerSessionThreadIds.get(event.payload.id) ?? []);
      boundThreadIds.add(event.threadId);
      state.providerSessionThreadIds.set(event.payload.id, boundThreadIds);
      for (const threadId of boundThreadIds) {
        if (threadId === event.threadId) continue;
        const projection = state.projections.get(threadId);
        if (projection === undefined) continue;
        state.projections.set(threadId, {
          ...projection,
          providerSessions: upsertById(projection.providerSessions, event.payload),
        });
      }
      break;
    }
    case "provider-session.updated": {
      const boundThreadIds = state.providerSessionThreadIds.get(event.payload.id) ?? [];
      for (const threadId of boundThreadIds) {
        if (threadId === event.threadId) continue;
        const projection = state.projections.get(threadId);
        if (projection === undefined) continue;
        state.projections.set(threadId, {
          ...projection,
          providerSessions: upsertById(projection.providerSessions, event.payload),
        });
      }
      break;
    }
    case "provider-session.detached": {
      const boundThreadIds = new Set(
        state.providerSessionThreadIds.get(event.payload.providerSessionId) ?? [],
      );
      boundThreadIds.delete(event.threadId);
      if (boundThreadIds.size === 0) {
        state.providerSessionThreadIds.delete(event.payload.providerSessionId);
      } else {
        state.providerSessionThreadIds.set(event.payload.providerSessionId, boundThreadIds);
      }
      break;
    }
  }

  return true;
}

export type PayloadRow = {
  readonly payload_json: string;
};

export type ShellPendingTurnItemRow = PayloadRow & {
  readonly thread_id: string;
  readonly owning_provider_instance_id: string | null;
};

export type ShellThreadRow = {
  readonly thread_id: string;
  readonly payload_json: string;
  readonly forked_from_run_source_thread_id: string | null;
  readonly latest_run_id: string | null;
  readonly latest_run_status: string | null;
  readonly displayed_run_model: string | null;
  readonly displayed_run_provider_instance_id: string | null;
  readonly blocking_run_model: string | null;
  readonly blocking_run_provider_instance_id: string | null;
  readonly latest_run_requested_at: string | null;
  readonly latest_run_started_at: string | null;
  readonly latest_run_completed_at: string | null;
  readonly active_run_id: string | null;
  readonly held_queue_count: number;
  readonly activity_run_status: string | null;
  readonly activity_run_started_at: string | null;
  readonly last_error: string | null;
  readonly terminal_failure_payload_json: string | null;
  readonly blocking_run_id: string | null;
  readonly blocking_run_requested_at: string | null;
  readonly blocking_run_started_at: string | null;
  readonly blocking_run_completed_at: string | null;
  readonly blocking_failure_payload_json: string | null;
  readonly pending_request_payload_json: string | null;
  readonly pending_secret_request_payload_json: string | null;
  readonly latest_user_message_at: string | null;
  readonly latest_user_authored_message_at: string | null;
  readonly has_actionable_proposed_plan: number;
  readonly item_count: number;
  readonly runless_item_count: number;
};

export type ShellRunRow = {
  readonly thread_id: string;
  readonly run_id: string;
  readonly ordinal: number;
};

export type SettlementThreadRow = Pick<
  ShellThreadRow,
  | "thread_id"
  | "payload_json"
  | "latest_run_id"
  | "latest_run_status"
  | "latest_run_requested_at"
  | "latest_run_started_at"
  | "latest_run_completed_at"
  | "latest_user_message_at"
  | "latest_user_authored_message_at"
>;

export type ShellRunItemCountRow = {
  readonly thread_id: string;
  readonly run_id: string;
  readonly item_count: number;
};

export const encodeTimelineSources = (
  sources: ReadonlyArray<{ readonly threadId: string; readonly id: string }>,
) => Effect.succeed(JSON.stringify(sources));
export const encodeIdList = (ids: ReadonlyArray<string>): string => JSON.stringify(ids);
export const encodeFailedRunLookups = (
  lookups: ReadonlyArray<{
    readonly threadId: string;
    readonly runId: string;
    readonly nodeId: string | null;
  }>,
): string => JSON.stringify(lookups);

export const encodeThreadPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2AppThreadJsonSchema),
);
export const encodeThreadUpdatedAt = Schema.encodeEffect(
  OrchestrationV2AppThreadJsonSchema.fields.updatedAt,
);
export const encodeRunPayload = Schema.encodeEffect(Schema.fromJsonString(OrchestrationV2RunJsonSchema));
export const encodeRestartCancelledBackgroundWork = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2RunJsonSchema.fields.restartCancelledBackgroundWork),
);
export const encodeRunAttemptPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2RunAttemptJsonSchema),
);
export const encodeNodePayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ExecutionNodeJsonSchema),
);
export const encodeSubagentPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2SubagentJsonSchema),
);
export const encodeProviderSessionPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ProviderSessionJsonSchema),
);
export const encodeProviderThreadPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ProviderThreadJsonSchema),
);
export const encodeProviderTurnPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ProviderTurnJsonSchema),
);
export const encodeRuntimeRequestPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2RuntimeRequestJsonSchema),
);
const strictEncodeMessagePayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJsonSchema),
);
export const encodeMessagePayload = (
  payload: OrchestrationV2ConversationMessage,
) =>
  DateTime.isDateTime(payload.createdAt) && DateTime.isDateTime(payload.updatedAt)
    ? Effect.succeed(JSON.stringify(payload))
    : strictEncodeMessagePayload(payload);
export const encodePlanPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2PlanArtifactSchema),
);
const strictEncodeTurnItemPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2TurnItemJsonSchema),
);
export const encodeTurnItemPayload = (payload: OrchestrationV2TurnItem) =>
  DateTime.isDateTime(payload.updatedAt)
    ? Effect.succeed(JSON.stringify(payload))
    : strictEncodeTurnItemPayload(payload);
export const encodeCheckpointScopePayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2CheckpointScopeJsonSchema),
);
export const encodeCheckpointPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2CheckpointJsonSchema),
);
export const encodeContextHandoffPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ContextHandoffJsonSchema),
);
export const encodeContextTransferPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ContextTransferJsonSchema),
);

export const strictDecodeThreadPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2AppThreadJsonSchema),
);
export const strictDecodeRunPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2RunJsonSchema),
);
export const strictDecodeRunAttemptPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2RunAttemptJsonSchema),
);
export const strictDecodeNodePayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ExecutionNodeJsonSchema),
);
export const strictDecodeSubagentPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2SubagentJsonSchema),
);
export const strictDecodeProviderSessionPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ProviderSessionJsonSchema),
);
export const strictDecodeProviderThreadPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ProviderThreadJsonSchema),
);
export const strictDecodeProviderTurnPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ProviderTurnJsonSchema),
);
export const strictDecodeRuntimeRequestPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2RuntimeRequestJsonSchema),
);
export const strictDecodeMessagePayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJsonSchema),
);
const decodePlanArtifact = Schema.decodeUnknownEffect(OrchestrationV2PlanArtifactSchema);
export const strictDecodePlanPayload = (json: string) => decodePlanArtifact(parseEncodedPayload(json));
export const strictDecodeTurnItemPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2TurnItemJsonSchema),
);
export const strictDecodeCheckpointScopePayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2CheckpointScopeJsonSchema),
);
export const strictDecodeCheckpointPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2CheckpointJsonSchema),
);
export const strictDecodeContextHandoffPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ContextHandoffJsonSchema),
);
export const strictDecodeContextTransferPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ContextTransferJsonSchema),
);

type FastPayloadDecoder<A, E> = ((json: string) => Effect.Effect<A, E>) & {
  readonly syncFast?: (json: string) => A | undefined;
};

const ISO_CACHE_SIZE = 4;
const isoCacheKeys: Array<string> = ["", "", "", ""];
const isoCacheValues: Array<DateTime.Utc | undefined> = [undefined, undefined, undefined, undefined];
let isoCacheNext = 0;

function parseIsoUtcFast(value: unknown): DateTime.Utc | undefined {
  if (typeof value !== "string" || value.length < 10) return undefined;
  for (let i = 0; i < ISO_CACHE_SIZE; i++) {
    if (isoCacheKeys[i] === value) return isoCacheValues[i];
  }
  let ms: number;
  if (
    value.length === 24 &&
    value.charCodeAt(4) === 45 &&
    value.charCodeAt(7) === 45 &&
    value.charCodeAt(10) === 84 &&
    value.charCodeAt(13) === 58 &&
    value.charCodeAt(16) === 58 &&
    value.charCodeAt(19) === 46 &&
    value.charCodeAt(23) === 90
  ) {
    const c0 = value.charCodeAt(0) - 48;
    const c1 = value.charCodeAt(1) - 48;
    const c2 = value.charCodeAt(2) - 48;
    const c3 = value.charCodeAt(3) - 48;
    const m0 = value.charCodeAt(5) - 48;
    const m1 = value.charCodeAt(6) - 48;
    const d0 = value.charCodeAt(8) - 48;
    const d1 = value.charCodeAt(9) - 48;
    const h0 = value.charCodeAt(11) - 48;
    const h1 = value.charCodeAt(12) - 48;
    const n0 = value.charCodeAt(14) - 48;
    const n1 = value.charCodeAt(15) - 48;
    const s0 = value.charCodeAt(17) - 48;
    const s1 = value.charCodeAt(18) - 48;
    const f0 = value.charCodeAt(20) - 48;
    const f1 = value.charCodeAt(21) - 48;
    const f2 = value.charCodeAt(22) - 48;
    if (
      (c0 | c1 | c2 | c3 | m0 | m1 | d0 | d1 | h0 | h1 | n0 | n1 | s0 | s1 | f0 | f1 | f2) >= 0 &&
      c0 <= 9 && c1 <= 9 && c2 <= 9 && c3 <= 9 &&
      m0 <= 9 && m1 <= 9 && d0 <= 9 && d1 <= 9 &&
      h0 <= 9 && h1 <= 9 && n0 <= 9 && n1 <= 9 &&
      s0 <= 9 && s1 <= 9 && f0 <= 9 && f1 <= 9 && f2 <= 9
    ) {
      const month = m0 * 10 + m1;
      const day = d0 * 10 + d1;
      const hour = h0 * 10 + h1;
      const minute = n0 * 10 + n1;
      const second = s0 * 10 + s1;
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour <= 23 && minute <= 59 && second <= 59) {
        ms = Date.UTC(
          c0 * 1000 + c1 * 100 + c2 * 10 + c3,
          month - 1,
          day,
          hour,
          minute,
          second,
          f0 * 100 + f1 * 10 + f2,
        );
      } else {
        ms = Date.parse(value);
      }
    } else {
      ms = Date.parse(value);
    }
  } else {
    ms = Date.parse(value);
  }
  if (Number.isNaN(ms)) return undefined;
  const dt = DateTime.makeUnsafe(ms);
  isoCacheKeys[isoCacheNext] = value;
  isoCacheValues[isoCacheNext] = dt;
  isoCacheNext = (isoCacheNext + 1) & (ISO_CACHE_SIZE - 1);
  return dt;
}

function hydrateRequiredDate(raw: Record<string, unknown>, key: string): boolean {
  const dt = parseIsoUtcFast(raw[key]);
  if (dt === undefined) return false;
  raw[key] = dt;
  return true;
}

function hydrateNullableDate(raw: Record<string, unknown>, key: string): boolean {
  const value = raw[key];
  if (value === null) return true;
  const dt = parseIsoUtcFast(value);
  if (dt === undefined) return false;
  raw[key] = dt;
  return true;
}

function hydrateDefaultNullDate(raw: Record<string, unknown>, key: string): boolean {
  const value = raw[key];
  if (value === undefined || value === null) {
    raw[key] = null;
    return true;
  }
  const dt = parseIsoUtcFast(value);
  if (dt === undefined) return false;
  raw[key] = dt;
  return true;
}

function hydrateOptionalNullableDate(raw: Record<string, unknown>, key: string): boolean {
  if (!(key in raw) || raw[key] === undefined || raw[key] === null) return true;
  const dt = parseIsoUtcFast(raw[key]);
  if (dt === undefined) return false;
  raw[key] = dt;
  return true;
}

function parseJsonObjectFast(json: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(json) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function makeFastDecoder<A, E>(
  strict: (json: string) => Effect.Effect<A, E>,
  syncFast: (json: string) => A | undefined,
): FastPayloadDecoder<A, E> {
  const decoder = ((json: string) => {
    const fast = syncFast(json);
    return fast !== undefined ? Effect.succeed(fast) : strict(json);
  }) as FastPayloadDecoder<A, E>;
  (decoder as { syncFast?: (json: string) => A | undefined }).syncFast = syncFast;
  return decoder;
}

const VALID_TURN_ITEM_TYPES = new Set([
  "notification",
  "user_message",
  "assistant_message",
  "reasoning",
  "proposed_plan",
  "todo_list",
  "user_input_request",
  "file_change",
  "command_execution",
  "file_search",
  "web_search",
  "approval_request",
  "checkpoint",
  "run_interrupt_request",
  "run_interrupt_result",
  "system_notice",
  "error",
  "compaction",
  "handoff",
  "fork",
  "thread_created",
  "secret_request",
  "subagent",
  "dynamic_tool",
]);

export const decodeThreadPayload = makeFastDecoder(strictDecodeThreadPayload, (json) => {
  const raw = parseJsonObjectFast(json);
  if (
    raw === undefined ||
    typeof raw.id !== "string" ||
    typeof raw.projectId !== "string" ||
    typeof raw.title !== "string" ||
    typeof raw.providerInstanceId !== "string" ||
    !hydrateRequiredDate(raw, "createdAt") ||
    !hydrateRequiredDate(raw, "updatedAt") ||
    !hydrateNullableDate(raw, "archivedAt") ||
    !hydrateNullableDate(raw, "deletedAt") ||
    !hydrateDefaultNullDate(raw, "settledAt") ||
    !hydrateDefaultNullDate(raw, "lastVisitedAt") ||
    !hydrateOptionalNullableDate(raw, "unsettledAt") ||
    !hydrateOptionalNullableDate(raw, "snoozedUntil") ||
    !hydrateOptionalNullableDate(raw, "snoozedAt") ||
    !hydrateOptionalNullableDate(raw, "lastSnoozeWakeAt") ||
    !hydrateOptionalNullableDate(raw, "pinnedAt") ||
    !hydrateOptionalNullableDate(raw, "autoSettleDisabledAt")
  ) {
    return undefined;
  }
  if (raw.settledOverride === undefined) raw.settledOverride = null;
  if (raw.runtimePolicy === undefined) raw.runtimePolicy = { enforcement: "client-boundary" };
  const regen = raw.titleRegeneration;
  if (regen !== undefined && regen !== null) {
    if (
      typeof regen !== "object" ||
      Array.isArray(regen) ||
      !hydrateRequiredDate(regen as Record<string, unknown>, "startedAt")
    ) {
      return undefined;
    }
  }
  return raw as unknown as OrchestrationV2ThreadProjection["thread"];
});

export const decodeRunPayload = makeFastDecoder(strictDecodeRunPayload, (json) => {
  const raw = parseJsonObjectFast(json);
  if (
    raw === undefined ||
    typeof raw.id !== "string" ||
    typeof raw.threadId !== "string" ||
    typeof raw.status !== "string" ||
    typeof raw.ordinal !== "number" ||
    !hydrateRequiredDate(raw, "requestedAt") ||
    !hydrateNullableDate(raw, "startedAt") ||
    !hydrateNullableDate(raw, "completedAt")
  ) {
    return undefined;
  }
  if ("workStartedAt" in raw && raw.workStartedAt !== undefined) {
    if (!hydrateRequiredDate(raw, "workStartedAt")) return undefined;
  }
  return raw as unknown as OrchestrationV2Run;
});

export const decodeRunAttemptPayload = makeFastDecoder(strictDecodeRunAttemptPayload, (json) => {
  const raw = parseJsonObjectFast(json);
  if (
    raw === undefined ||
    typeof raw.id !== "string" ||
    typeof raw.runId !== "string" ||
    typeof raw.status !== "string" ||
    !hydrateNullableDate(raw, "startedAt") ||
    !hydrateNullableDate(raw, "completedAt")
  ) {
    return undefined;
  }
  return raw as unknown as OrchestrationV2ThreadProjection["attempts"][number];
});

export const decodeNodePayload = makeFastDecoder(strictDecodeNodePayload, (json) => {
  const raw = parseJsonObjectFast(json);
  if (
    raw === undefined ||
    typeof raw.id !== "string" ||
    typeof raw.threadId !== "string" ||
    typeof raw.kind !== "string" ||
    !hydrateNullableDate(raw, "startedAt") ||
    !hydrateNullableDate(raw, "completedAt")
  ) {
    return undefined;
  }
  return raw as unknown as OrchestrationV2ThreadProjection["nodes"][number];
});

export const decodeSubagentPayload = makeFastDecoder(strictDecodeSubagentPayload, (json) => {
  const raw = parseJsonObjectFast(json);
  if (
    raw === undefined ||
    typeof raw.id !== "string" ||
    typeof raw.threadId !== "string" ||
    typeof raw.status !== "string" ||
    !hydrateNullableDate(raw, "startedAt") ||
    !hydrateNullableDate(raw, "completedAt") ||
    !hydrateRequiredDate(raw, "updatedAt")
  ) {
    return undefined;
  }
  return raw as unknown as OrchestrationV2Subagent;
});

export const decodeProviderSessionPayload = makeFastDecoder(
  strictDecodeProviderSessionPayload,
  (json) => {
    const raw = parseJsonObjectFast(json);
    if (
      raw === undefined ||
      typeof raw.id !== "string" ||
      typeof raw.providerInstanceId !== "string" ||
      !hydrateRequiredDate(raw, "createdAt") ||
      !hydrateRequiredDate(raw, "updatedAt")
    ) {
      return undefined;
    }
    return raw as unknown as OrchestrationV2ThreadProjection["providerSessions"][number];
  },
);

export const decodeProviderThreadPayload = makeFastDecoder(
  strictDecodeProviderThreadPayload,
  (json) => {
    const raw = parseJsonObjectFast(json);
    if (
      raw === undefined ||
      typeof raw.id !== "string" ||
      typeof raw.providerInstanceId !== "string" ||
      typeof raw.status !== "string" ||
      !hydrateRequiredDate(raw, "createdAt") ||
      !hydrateRequiredDate(raw, "updatedAt")
    ) {
      return undefined;
    }
    if (raw.pendingBackgroundTasks === undefined) raw.pendingBackgroundTasks = [];
    if (raw.contextUsage === undefined) raw.contextUsage = null;
    if (raw.nativeMetadata === undefined) raw.nativeMetadata = null;
    if (raw.goal === undefined) raw.goal = null;
    return raw as unknown as OrchestrationV2ProviderThread;
  },
);

export const decodeProviderTurnPayload = makeFastDecoder(
  strictDecodeProviderTurnPayload,
  (json) => {
    const raw = parseJsonObjectFast(json);
    if (
      raw === undefined ||
      typeof raw.id !== "string" ||
      typeof raw.providerThreadId !== "string" ||
      !hydrateNullableDate(raw, "startedAt") ||
      !hydrateNullableDate(raw, "completedAt")
    ) {
      return undefined;
    }
    return raw as unknown as OrchestrationV2ProviderTurn;
  },
);

export const decodeRuntimeRequestPayload = makeFastDecoder(
  strictDecodeRuntimeRequestPayload,
  (json) => {
    const raw = parseJsonObjectFast(json);
    if (
      raw === undefined ||
      typeof raw.id !== "string" ||
      typeof raw.nodeId !== "string" ||
      typeof raw.status !== "string" ||
      !hydrateRequiredDate(raw, "createdAt") ||
      !hydrateNullableDate(raw, "resolvedAt")
    ) {
      return undefined;
    }
    return raw as unknown as OrchestrationV2ThreadProjection["runtimeRequests"][number];
  },
);

export const decodeMessagePayload = makeFastDecoder(strictDecodeMessagePayload, (json) => {
  const raw = parseJsonObjectFast(json);
  if (
    raw === undefined ||
    typeof raw.id !== "string" ||
    typeof raw.threadId !== "string" ||
    typeof raw.role !== "string" ||
    typeof raw.text !== "string" ||
    !hydrateRequiredDate(raw, "createdAt") ||
    !hydrateRequiredDate(raw, "updatedAt")
  ) {
    return undefined;
  }
  return raw as unknown as OrchestrationV2ConversationMessage;
});

export const decodePlanPayload = makeFastDecoder(strictDecodePlanPayload, (json) => {
  const raw = parseJsonObjectFast(json);
  if (
    raw === undefined ||
    typeof raw.id !== "string" ||
    typeof raw.threadId !== "string" ||
    typeof raw.kind !== "string"
  ) {
    return undefined;
  }
  return raw as unknown as OrchestrationV2ThreadProjection["plans"][number];
});

export const decodeTurnItemPayload = makeFastDecoder(strictDecodeTurnItemPayload, (json) => {
  const raw = parseJsonObjectFast(json);
  if (
    raw === undefined ||
    typeof raw.id !== "string" ||
    typeof raw.threadId !== "string" ||
    typeof raw.type !== "string" ||
    !VALID_TURN_ITEM_TYPES.has(raw.type) ||
    typeof raw.ordinal !== "number" ||
    typeof raw.status !== "string" ||
    !hydrateNullableDate(raw, "startedAt") ||
    !hydrateNullableDate(raw, "completedAt") ||
    !hydrateRequiredDate(raw, "updatedAt")
  ) {
    return undefined;
  }
  switch (raw.type) {
    case "user_message":
      if (
        typeof raw.createdBy !== "string" ||
        typeof raw.creationSource !== "string" ||
        typeof raw.inputIntent !== "string" ||
        typeof raw.messageId !== "string" ||
        typeof raw.text !== "string" ||
        !Array.isArray(raw.attachments)
      ) {
        return undefined;
      }
      break;
    case "assistant_message":
      if (
        typeof raw.messageId !== "string" ||
        typeof raw.text !== "string" ||
        typeof raw.streaming !== "boolean"
      ) {
        return undefined;
      }
      break;
    case "reasoning":
      if (typeof raw.text !== "string" || typeof raw.streaming !== "boolean") return undefined;
      break;
    case "command_execution":
      if (typeof raw.input !== "string") return undefined;
      break;
    case "file_change":
      if (typeof raw.fileName !== "string" || raw.fileName.trim().length === 0) return undefined;
      break;
    case "error":
      if (typeof raw.failure !== "object" || raw.failure === null) return undefined;
      break;
    default:
      break;
  }
  return raw as unknown as OrchestrationV2TurnItem;
});

export const decodeCheckpointScopePayload = makeFastDecoder(
  strictDecodeCheckpointScopePayload,
  (json) => {
    const raw = parseJsonObjectFast(json);
    if (
      raw === undefined ||
      typeof raw.id !== "string" ||
      typeof raw.threadId !== "string" ||
      !hydrateRequiredDate(raw, "createdAt")
    ) {
      return undefined;
    }
    return raw as unknown as OrchestrationV2ThreadProjection["checkpointScopes"][number];
  },
);

export const decodeCheckpointPayload = makeFastDecoder(strictDecodeCheckpointPayload, (json) => {
  const raw = parseJsonObjectFast(json);
  if (
    raw === undefined ||
    typeof raw.id !== "string" ||
    typeof raw.scopeId !== "string" ||
    !hydrateRequiredDate(raw, "capturedAt")
  ) {
    return undefined;
  }
  return raw as unknown as OrchestrationV2ThreadProjection["checkpoints"][number];
});

export const decodeContextHandoffPayload = makeFastDecoder(
  strictDecodeContextHandoffPayload,
  (json) => {
    const raw = parseJsonObjectFast(json);
    if (
      raw === undefined ||
      typeof raw.id !== "string" ||
      !hydrateRequiredDate(raw, "createdAt") ||
      !hydrateRequiredDate(raw, "updatedAt")
    ) {
      return undefined;
    }
    return raw as unknown as OrchestrationV2ThreadProjection["contextHandoffs"][number];
  },
);

export const decodeContextTransferPayload = makeFastDecoder(
  strictDecodeContextTransferPayload,
  (json) => {
    const raw = parseJsonObjectFast(json);
    if (
      raw === undefined ||
      typeof raw.id !== "string" ||
      !hydrateRequiredDate(raw, "createdAt") ||
      !hydrateRequiredDate(raw, "updatedAt") ||
      !hydrateNullableDate(raw, "consumedAt")
    ) {
      return undefined;
    }
    return raw as unknown as OrchestrationV2ThreadProjection["contextTransfers"][number];
  },
);

export const isProjectionStoreThreadNotFoundError = Schema.is(ProjectionStoreThreadNotFoundError);
export const isProjectionStoreReadError = Schema.is(ProjectionStoreReadError);

export function parseEncodedPayload(json: string): Record<string, unknown> {
  return JSON.parse(json) as Record<string, unknown>;
}

export function stringField(payload: Record<string, unknown>, field: string): string {
  const value = payload[field];
  return typeof value === "string" ? value : String(value);
}

export function nullableStringField(payload: Record<string, unknown>, field: string): string | null {
  const value = payload[field];
  if (value === null || value === undefined) {
    return null;
  }
  return typeof value === "string" ? value : String(value);
}

export function booleanInt(value: boolean): 0 | 1 {
  return value ? 1 : 0;
}

export const decodeRows =
  <A, E>(decode: FastPayloadDecoder<A, E>, threadId: ThreadId) =>
  (rows: ReadonlyArray<PayloadRow>): Effect.Effect<Array<A>, ProjectionStoreReadError> => {
    if (rows.length === 0) return Effect.succeed([]);
    const syncFast = decode.syncFast;
    if (syncFast !== undefined) {
      return Effect.suspend(() => {
        const result: Array<A> = [];
        for (let i = 0; i < rows.length; i++) {
          const decoded = syncFast(rows[i]!.payload_json);
          if (decoded === undefined) {
            return Effect.forEach(rows.slice(i), (row) => decode(row.payload_json)).pipe(
              Effect.map((tail) => {
                for (let j = 0; j < tail.length; j++) result.push(tail[j]!);
                return result;
              }),
              Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause })),
            );
          }
          result.push(decoded);
        }
        return Effect.succeed(result);
      });
    }
    return Effect.forEach(rows, (row) => decode(row.payload_json)).pipe(
      Effect.mapError(
        (cause) =>
          new ProjectionStoreReadError({
            threadId,
            cause,
          }),
      ),
    );
  };

function messageIdForTurnItem(item: OrchestrationV2TurnItem): string | null {
  switch (item.type) {
    case "user_message":
    case "assistant_message":
      return item.messageId;
    default:
      return null;
  }
}

export function sortMessagesByTurnItemOrder(
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  messageOrdinals = new Map<string, number>(),
): Array<OrchestrationV2ConversationMessage> {
  for (const turnItem of turnItems) {
    const messageId = messageIdForTurnItem(turnItem);
    if (messageId === null) {
      continue;
    }
    const existing = messageOrdinals.get(messageId);
    if (existing === undefined || turnItem.ordinal < existing) {
      messageOrdinals.set(messageId, turnItem.ordinal);
    }
  }

  return messages.toSorted((left, right) => {
    const leftOrdinal = messageOrdinals.get(left.id) ?? Number.MAX_SAFE_INTEGER;
    const rightOrdinal = messageOrdinals.get(right.id) ?? Number.MAX_SAFE_INTEGER;
    if (leftOrdinal !== rightOrdinal) {
      return leftOrdinal - rightOrdinal;
    }

    const leftCreatedAt = DateTime.toEpochMillis(left.createdAt);
    const rightCreatedAt = DateTime.toEpochMillis(right.createdAt);
    if (leftCreatedAt !== rightCreatedAt) {
      return leftCreatedAt - rightCreatedAt;
    }

    return left.id.localeCompare(right.id);
  });
}

function activeLocalTurnItems(
  projection: OrchestrationV2ThreadProjection,
): Array<OrchestrationV2ProjectedTurnItem> {
  const isVisible = createOrchestrationV2TurnItemVisibility({
    runs: projection.runs,
    attempts: projection.attempts,
    items: projection.turnItems,
  });
  return projection.turnItems.filter(isVisible).map((item, position) => ({
    position,
    visibility: "local" as const,
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
    item,
  }));
}

function localVisibleTurnItems(
  projection: OrchestrationV2ThreadProjection,
): Array<OrchestrationV2ProjectedTurnItem> {
  return activeLocalTurnItems(projection);
}

function inheritedVisibleTurnItemsFromLocalItems(
  items: ReadonlyArray<OrchestrationV2TurnItem>,
): Array<Omit<OrchestrationV2ProjectedTurnItem, "position">> {
  return items.map((item) => ({
    visibility: "inherited" as const,
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
    item,
  }));
}

export function withLocalVisibleTurnItems(
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection {
  return {
    ...projection,
    visibleTurnItems: localVisibleTurnItems(projection),
  };
}

function renumberVisibleTurnItems(
  rows: ReadonlyArray<Omit<OrchestrationV2ProjectedTurnItem, "position">>,
): Array<OrchestrationV2ProjectedTurnItem> {
  return rows.map((row, position) => ({ ...row, position }));
}

export function makeForkMarkerTurnItem(input: {
  readonly targetProjection: Pick<OrchestrationV2ThreadProjection, "thread">;
  readonly sourceThreadId: ThreadId;
  readonly sourceRunId: NonNullable<OrchestrationV2TurnItem["runId"]>;
}): Extract<OrchestrationV2TurnItem, { type: "fork" }> {
  const createdAt = input.targetProjection.thread.createdAt;
  return {
    id: TurnItemId.make(`turn-item:fork:${input.targetProjection.thread.id}`),
    threadId: input.targetProjection.thread.id,
    runId: null,
    nodeId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: "Forked from conversation",
    startedAt: null,
    completedAt: createdAt,
    updatedAt: createdAt,
    type: "fork",
    source: { type: "run", threadId: input.sourceThreadId, runId: input.sourceRunId },
    targetThreadId: input.targetProjection.thread.id,
  };
}

export function isTurnItemAtOrBeforeRun(input: {
  readonly historyOrigin: OrchestrationV2ThreadProjection["thread"]["historyOrigin"];
  readonly itemRunId: OrchestrationV2TurnItem["runId"];
  readonly runOrdinalById: ReadonlyMap<NonNullable<OrchestrationV2TurnItem["runId"]>, number>;
  readonly sourceRunOrdinal: number;
}): boolean {
  if (input.itemRunId === null) {
    return input.historyOrigin === "v1_import";
  }
  const ordinal = input.runOrdinalById.get(input.itemRunId);
  return ordinal !== undefined && ordinal <= input.sourceRunOrdinal;
}

function visibleTurnItemsThroughRun(input: {
  readonly sourceProjection: OrchestrationV2ThreadProjection;
  readonly sourceRunId: NonNullable<OrchestrationV2TurnItem["runId"]>;
}): Array<Omit<OrchestrationV2ProjectedTurnItem, "position">> {
  const sourceRun = input.sourceProjection.runs.find((run) => run.id === input.sourceRunId);
  if (sourceRun === undefined) {
    return [];
  }

  const runOrdinalById = new Map(input.sourceProjection.runs.map((run) => [run.id, run.ordinal]));
  const inheritedPrefix = input.sourceProjection.visibleTurnItems
    .filter(
      (row) => row.item.threadId !== input.sourceProjection.thread.id || row.item.type === "fork",
    )
    .map((row) => ({
      visibility: "inherited" as const,
      sourceThreadId: row.sourceThreadId,
      sourceItemId: row.sourceItemId,
      item: row.item,
    }));
  const localPrefix = inheritedVisibleTurnItemsFromLocalItems(
    input.sourceProjection.turnItems.filter((item) => {
      if (
        isOrchestrationV2SupersededInterrupt({
          item,
          attempts: input.sourceProjection.attempts,
          items: input.sourceProjection.turnItems,
        })
      ) {
        return false;
      }
      return isTurnItemAtOrBeforeRun({
        historyOrigin: input.sourceProjection.thread.historyOrigin,
        itemRunId: item.runId,
        runOrdinalById,
        sourceRunOrdinal: sourceRun.ordinal,
      });
    }),
  );

  return [...inheritedPrefix, ...localPrefix];
}

export function buildVisibleTurnItems(input: {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly sourceProjection: OrchestrationV2ThreadProjection | null;
}): Array<OrchestrationV2ProjectedTurnItem> {
  const forkedFrom = input.projection.thread.forkedFrom;
  if (forkedFrom?.type !== "run" || input.sourceProjection === null) {
    return localVisibleTurnItems(input.projection);
  }

  const inherited = visibleTurnItemsThroughRun({
    sourceProjection: input.sourceProjection,
    sourceRunId: forkedFrom.runId,
  });
  const markerItem = makeForkMarkerTurnItem({
    targetProjection: input.projection,
    sourceThreadId: forkedFrom.threadId,
    sourceRunId: forkedFrom.runId,
  });
  const local = activeLocalTurnItems(input.projection).map((row) => ({
    visibility: "local" as const,
    sourceThreadId: row.sourceThreadId,
    sourceItemId: row.sourceItemId,
    item: row.item,
  }));

  return renumberVisibleTurnItems([
    ...inherited,
    {
      visibility: "synthetic",
      sourceThreadId: forkedFrom.threadId,
      sourceItemId: markerItem.id,
      item: markerItem,
    },
    ...local,
  ]);
}

export function secretRequestAsPendingInput(
  item: OrchestrationV2TurnItem | null,
): OrchestrationV2ThreadProjection["runtimeRequests"][number] | null {
  if (item?.type !== "secret_request" || item.nodeId === null) return null;
  return {
    id: RuntimeRequestId.make(item.id),
    nodeId: item.nodeId,
    providerTurnId: item.providerTurnId,
    nativeRequestRef: null,
    kind: "user_input",
    status: "pending",
    responseCapability: { type: "message" },
    createdAt: item.startedAt ?? item.updatedAt,
    resolvedAt: null,
  };
}

export function threadShellFromProjection(
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadShell {
  const providerSession =
    projection.providerSessions
      .filter((session) => session.providerInstanceId === projection.thread.providerInstanceId)
      .toSorted(
        (left, right) =>
          DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
      )[0] ?? null;
  const latestRun =
    usageLimitRunPresentedAsLatest(
      projection.runs,
      projection.turnItems,
      providerSession?.lastError ?? null,
    ) ?? latestUnheldRun(projection.runs);
  const activeRun =
    projection.runs
      .filter(isInterruptibleRunForShell)
      .toSorted((left, right) => right.ordinal - left.ordinal)[0] ?? null;
  const heldQueueCount = projection.runs.filter(
    (run) => run.status === "queued" && run.queueHeld === true,
  ).length;
  const activityRun =
    projection.runs
      .filter(isActivityRunForShell)
      .toSorted((left, right) => right.ordinal - left.ordinal)[0] ?? null;
  const liveRunIds = new Set(projection.runs.filter(isActivityRunForShell).map((run) => run.id));
  const pendingRuntimeRequest =
    projection.runtimeRequests
      .filter((request) => request.status === "pending")
      .toSorted(
        (left, right) =>
          DateTime.toEpochMillis(right.createdAt) - DateTime.toEpochMillis(left.createdAt),
      )[0] ??
    secretRequestAsPendingInput(
      projection.turnItems
        .filter(
          (item) =>
            item.type === "secret_request" &&
            item.status === "waiting" &&
            item.runId !== null &&
            liveRunIds.has(item.runId),
        )
        .toSorted(
          (left, right) =>
            DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
        )[0] ?? null,
    );
  const userMessages = projection.messages
    .filter((message) => message.role === "user")
    .toSorted(
      (left, right) =>
        DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
    );
  const latestUserMessage = userMessages[0] ?? null;
  const pendingBackgroundTasks = derivePendingBackgroundWork({
    latestRun,
    providerThreads: projection.providerThreads,
    turnItems: projection.turnItems,
    activeProviderThreadId: projection.thread.activeProviderThreadId,
    runs: projection.runs,
    pullRequests: projection.thread.pullRequests,
  });
  return {
    createdBy: projection.thread.createdBy,
    creationSource: projection.thread.creationSource,
    id: projection.thread.id,
    projectId: projection.thread.projectId,
    title: projection.thread.title,
    providerInstanceId: projection.thread.providerInstanceId,
    modelSelection: projection.thread.modelSelection,
    runtimeMode: projection.thread.runtimeMode,
    interactionMode: projection.thread.interactionMode,
    branch: projection.thread.branch,
    worktreePath: projection.thread.worktreePath,
    pullRequests: threadPullRequestsOf(projection.thread),
    ...(projection.thread.linkedPullRequest === undefined
      ? {}
      : { linkedPullRequest: projection.thread.linkedPullRequest }),
    ...(projection.thread.branchPullRequest === undefined
      ? {}
      : { branchPullRequest: projection.thread.branchPullRequest }),
    ...(projection.thread.activeOrderKey === undefined
      ? {}
      : { activeOrderKey: projection.thread.activeOrderKey }),
    lineage: projection.thread.lineage,
    forkedFrom: projection.thread.forkedFrom,
    activeProviderThreadId: projection.thread.activeProviderThreadId,
    ...(projection.thread.historyOrigin === undefined
      ? {}
      : { historyOrigin: projection.thread.historyOrigin }),
    latestRunId: latestRun?.id ?? null,
    displayedRunModel: (activityRun ?? latestRun)?.modelSelection.model ?? null,
    displayedRunProviderInstanceId: (activityRun ?? latestRun)?.providerInstanceId ?? null,
    latestRunRequestedAt: latestRun?.requestedAt ?? null,
    latestRunStartedAt: latestRun?.startedAt ?? null,
    latestRunCompletedAt: latestRun?.completedAt ?? null,
    activeRunId: activeRun?.id ?? null,
    ...(heldQueueCount ? { heldQueueCount } : {}),
    activityRunStatus: activityRun?.status ?? null,
    activityRunStartedAt:
      activityRun === null ? null : orchestrationV2RunWorkStartedAt(activityRun),
    status: latestRun?.status ?? "idle",
    ...threadErrorSummary(
      latestRootProviderFailure(latestRun, projection.turnItems),
      providerSession?.lastError ?? null,
    ),
    pendingRuntimeRequest:
      pendingRuntimeRequest === null
        ? null
        : {
            id: pendingRuntimeRequest.id,
            kind: pendingRuntimeRequest.kind,
            createdAt: pendingRuntimeRequest.createdAt,
          },
    // Thread detail owns message bodies. Keeping them out of shell rows makes
    // initial hydration and streaming updates independent of transcript size.
    latestVisibleMessage: null,
    latestUserMessageAt: latestUserMessage?.updatedAt ?? null,
    latestUserAuthoredMessageAt:
      userMessages.find((message) => message.createdBy === "user")?.updatedAt ?? null,
    hasActionableProposedPlan: projection.plans.some(
      (plan) => plan.kind === "proposed_plan" && plan.status === "active",
    ),
    pendingBackgroundTasks: [...pendingBackgroundTasks],
    providerInstanceHistory: providerInstanceHistoryForShell({
      threadId: projection.thread.id,
      providerThreads: projection.providerThreads,
    }),
    goal: activeProviderGoalForShell(
      projection.providerThreads,
      projection.thread.activeProviderThreadId,
    ),
    itemCount: activeLocalTurnItems(projection).length,
    visibleItemCount: projection.visibleTurnItems.length,
    createdAt: projection.thread.createdAt,
    updatedAt: projection.updatedAt,
    archivedAt: projection.thread.archivedAt,
    settledOverride: projection.thread.settledOverride,
    settledAt: projection.thread.settledAt,
    unsettledAt: projection.thread.unsettledAt ?? null,
    snoozedUntil: projection.thread.snoozedUntil ?? null,
    snoozedAt: projection.thread.snoozedAt ?? null,
    pinnedAt: projection.thread.pinnedAt ?? null,

    autoSettleDisabledAt: projection.thread.autoSettleDisabledAt ?? null,
    pinOrderKey: projection.thread.pinOrderKey ?? null,
    lastVisitedAt: projection.thread.lastVisitedAt,
    titleRegeneration: projection.thread.titleRegeneration ?? null,
    limitRecovery: projection.thread.limitRecovery ?? null,
    deletedAt: projection.thread.deletedAt,
  };
}

export function providerInstanceHistoryForShell(input: {
  readonly threadId: ThreadId;
  readonly providerThreads: ReadonlyArray<
    OrchestrationV2ThreadProjection["providerThreads"][number]
  >;
}): ReadonlyArray<ProviderInstanceId> {
  const history: Array<ProviderInstanceId> = [];
  const seen = new Set<ProviderInstanceId>();
  for (const providerThread of input.providerThreads
    .filter((thread) => thread.appThreadId === input.threadId && thread.ownerNodeId === null)
    .toSorted(
      (left, right) =>
        DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt) ||
        left.id.localeCompare(right.id),
    )) {
    if (!seen.has(providerThread.providerInstanceId)) {
      seen.add(providerThread.providerInstanceId);
      history.push(providerThread.providerInstanceId);
    }
  }
  return history;
}

export function activeProviderGoalForShell(
  providerThreads: ReadonlyArray<OrchestrationV2ThreadProjection["providerThreads"][number]>,
  activeProviderThreadId: OrchestrationV2ThreadProjection["thread"]["activeProviderThreadId"],
): OrchestrationV2ThreadShell["goal"] {
  return providerThreads.find((thread) => thread.id === activeProviderThreadId)?.goal ?? null;
}

function isInterruptibleRunForShell(run: OrchestrationV2ThreadProjection["runs"][number]): boolean {
  return run.status === "preparing" || run.status === "starting" || run.status === "running";
}

type ShellActivityRunStatus = "preparing" | "running" | "starting" | "waiting";

export function isActivityRunForShell(
  run: OrchestrationV2ThreadProjection["runs"][number],
): run is OrchestrationV2ThreadProjection["runs"][number] & {
  readonly status: ShellActivityRunStatus;
} {
  return isInterruptibleRunForShell(run) || run.status === "waiting";
}

export type ShellThreadState = {
  readonly thread: OrchestrationV2ThreadProjection["thread"];
  readonly latestRunId: RunId | null;
  readonly latestRunStatus: OrchestrationV2ShellThreadStatus;
  readonly displayedRunModel: string | null;
  readonly displayedRunProviderInstanceId: ProviderInstanceId | null;
  readonly latestRunRequestedAt: DateTime.Utc | null;
  readonly latestRunStartedAt: DateTime.Utc | null;
  readonly latestRunCompletedAt: DateTime.Utc | null;
  readonly activeRunId: RunId | null;
  readonly heldQueueCount: number;
  readonly activityRunStatus: ShellActivityRunStatus | null;
  readonly activityRunStartedAt: DateTime.Utc | null;
  readonly lastError: string | null;
  readonly lastErrorClass: OrchestrationV2ThreadShell["lastErrorClass"];
  readonly usageLimitResetAt: OrchestrationV2ThreadShell["usageLimitResetAt"];
  readonly pendingRuntimeRequest: OrchestrationV2ThreadProjection["runtimeRequests"][number] | null;
  readonly latestUserMessageAt: DateTime.Utc | null;
  readonly latestUserAuthoredMessageAt: DateTime.Utc | null;
  readonly hasActionableProposedPlan: boolean;
  readonly pendingBackgroundTasks: OrchestrationV2ThreadShell["pendingBackgroundTasks"];
  readonly providerInstanceHistory: OrchestrationV2ThreadShell["providerInstanceHistory"];
  readonly goal: OrchestrationV2ThreadShell["goal"];
  readonly itemCount: number;
  readonly runlessItemCount: number;
  readonly updatedAt: OrchestrationV2ThreadProjection["updatedAt"];
  readonly runOrdinalById: ReadonlyMap<RunId, number>;
  readonly itemCountByRunId: ReadonlyMap<RunId, number>;
};

export function shellStatusFromStoredRunStatus(status: string | null): OrchestrationV2ShellThreadStatus {
  switch (status) {
    case null:
      return "idle";
    case "preparing":
    case "queued":
    case "starting":
    case "running":
    case "waiting":
    case "completed":
    case "interrupted":
    case "failed":
    case "cancelled":
    case "rolled_back":
      return status;
    default:
      return "failed";
  }
}

function itemCountThroughRun(input: {
  readonly state: ShellThreadState;
  readonly runId: RunId;
}): number {
  const runOrdinal = input.state.runOrdinalById.get(input.runId);
  if (runOrdinal === undefined) {
    return 0;
  }

  let count = input.state.thread.historyOrigin === "v1_import" ? input.state.runlessItemCount : 0;
  for (const [runId, itemCount] of input.state.itemCountByRunId) {
    const itemRunOrdinal = input.state.runOrdinalById.get(runId);
    if (itemRunOrdinal !== undefined && itemRunOrdinal <= runOrdinal) {
      count += itemCount;
    }
  }
  return count;
}

export function shellForkSourceIds(
  rows: ReadonlyArray<{ readonly forked_from_run_source_thread_id: string | null }>,
): ReadonlyArray<ThreadId> {
  return [
    ...new Set(
      rows.flatMap((row) =>
        row.forked_from_run_source_thread_id === null
          ? []
          : [ThreadId.make(row.forked_from_run_source_thread_id)],
      ),
    ),
  ];
}

export function visibleItemCountForShell(input: {
  readonly threadId: ThreadId;
  readonly statesByThreadId: ReadonlyMap<ThreadId, ShellThreadState>;
  readonly seenThreadIds?: ReadonlySet<ThreadId>;
}): number {
  const state = input.statesByThreadId.get(input.threadId);
  if (state === undefined) {
    return 0;
  }

  const forkedFrom = state.thread.forkedFrom;
  if (forkedFrom?.type !== "run") {
    return state.itemCount;
  }

  const seenThreadIds = input.seenThreadIds ?? new Set<ThreadId>();
  if (seenThreadIds.has(state.thread.id)) {
    return state.itemCount;
  }

  const sourceState = input.statesByThreadId.get(forkedFrom.threadId);
  if (sourceState === undefined) {
    return state.itemCount;
  }

  const sourceForkedFrom = sourceState.thread.forkedFrom;
  const inheritedPrefixCount =
    sourceForkedFrom?.type === "run"
      ? visibleItemCountForShell({
          threadId: sourceState.thread.id,
          statesByThreadId: input.statesByThreadId,
          seenThreadIds: new Set([...seenThreadIds, state.thread.id]),
        }) - sourceState.itemCount
      : 0;

  return (
    inheritedPrefixCount +
    itemCountThroughRun({ state: sourceState, runId: forkedFrom.runId }) +
    1 +
    state.itemCount
  );
}

export function shellFromState(input: {
  readonly state: ShellThreadState;
  readonly visibleItemCount: number;
}): OrchestrationV2ThreadShell {
  return {
    createdBy: input.state.thread.createdBy,
    creationSource: input.state.thread.creationSource,
    id: input.state.thread.id,
    projectId: input.state.thread.projectId,
    title: input.state.thread.title,
    providerInstanceId: input.state.thread.providerInstanceId,
    modelSelection: input.state.thread.modelSelection,
    runtimeMode: input.state.thread.runtimeMode,
    interactionMode: input.state.thread.interactionMode,
    branch: input.state.thread.branch,
    worktreePath: input.state.thread.worktreePath,
    pullRequests: threadPullRequestsOf(input.state.thread),
    ...(input.state.thread.linkedPullRequest === undefined
      ? {}
      : { linkedPullRequest: input.state.thread.linkedPullRequest }),
    ...(input.state.thread.branchPullRequest === undefined
      ? {}
      : { branchPullRequest: input.state.thread.branchPullRequest }),
    ...(input.state.thread.activeOrderKey === undefined
      ? {}
      : { activeOrderKey: input.state.thread.activeOrderKey }),
    lineage: input.state.thread.lineage,
    forkedFrom: input.state.thread.forkedFrom,
    activeProviderThreadId: input.state.thread.activeProviderThreadId,
    ...(input.state.thread.historyOrigin === undefined
      ? {}
      : { historyOrigin: input.state.thread.historyOrigin }),
    latestRunId: input.state.latestRunId,
    displayedRunModel: input.state.displayedRunModel,
    displayedRunProviderInstanceId: input.state.displayedRunProviderInstanceId,
    latestRunRequestedAt: input.state.latestRunRequestedAt,
    latestRunStartedAt: input.state.latestRunStartedAt,
    latestRunCompletedAt: input.state.latestRunCompletedAt,
    activeRunId: input.state.activeRunId,
    ...(input.state.heldQueueCount ? { heldQueueCount: input.state.heldQueueCount } : {}),
    activityRunStatus: input.state.activityRunStatus,
    activityRunStartedAt: input.state.activityRunStartedAt,
    status: input.state.latestRunStatus,
    lastError: input.state.lastError,
    lastErrorClass: input.state.lastErrorClass,
    usageLimitResetAt: input.state.usageLimitResetAt,
    pendingRuntimeRequest:
      input.state.pendingRuntimeRequest === null
        ? null
        : {
            id: input.state.pendingRuntimeRequest.id,
            kind: input.state.pendingRuntimeRequest.kind,
            createdAt: input.state.pendingRuntimeRequest.createdAt,
          },
    latestVisibleMessage: null,
    latestUserMessageAt: input.state.latestUserMessageAt,
    latestUserAuthoredMessageAt: input.state.latestUserAuthoredMessageAt,
    hasActionableProposedPlan: input.state.hasActionableProposedPlan,
    pendingBackgroundTasks: input.state.pendingBackgroundTasks,
    providerInstanceHistory: input.state.providerInstanceHistory,
    goal: input.state.goal,
    itemCount: input.state.itemCount,
    visibleItemCount: input.visibleItemCount,
    createdAt: input.state.thread.createdAt,
    updatedAt: input.state.updatedAt,
    archivedAt: input.state.thread.archivedAt,
    settledOverride: input.state.thread.settledOverride,
    settledAt: input.state.thread.settledAt,
    unsettledAt: input.state.thread.unsettledAt ?? null,
    snoozedUntil: input.state.thread.snoozedUntil ?? null,
    snoozedAt: input.state.thread.snoozedAt ?? null,
    pinnedAt: input.state.thread.pinnedAt ?? null,

    autoSettleDisabledAt: input.state.thread.autoSettleDisabledAt ?? null,
    pinOrderKey: input.state.thread.pinOrderKey ?? null,
    lastVisitedAt: input.state.thread.lastVisitedAt,
    titleRegeneration: input.state.thread.titleRegeneration ?? null,
    limitRecovery: input.state.thread.limitRecovery ?? null,
    deletedAt: input.state.thread.deletedAt,
  };
}

