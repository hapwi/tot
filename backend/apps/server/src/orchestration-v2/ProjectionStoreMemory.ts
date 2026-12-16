import { nativeAttemptObservation, projectNativeFailureEvidence } from "./nativeFailureEvidence.ts";
import { isWorkerConversation, isWorkerMessageCandidate, isWorkerProgressItem } from "./workerProgress.ts";
import { derive as deriveId } from "@t3tools/provider-core/server/IdAllocator";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { projectTurnItemForWire } from "./WireProjection.ts";
import * as Stream from "effect/Stream";
import { makeThreadFind, findProjectedThreadItems } from "./ThreadFind.ts";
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
  ProviderDriverKind,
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
  nativeFailureToolNames,
  NATIVE_FAILURE_EVIDENCE_LIMIT,
  PROJECT_UPDATE_PREFIX,
  stripProjectUpdatePrefix,
  RunId,
  MessageId,
  RuntimeRequestId,
  CheckpointScopeId,
  ThreadId,
  TurnItemId,
  NodeId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";
import { threadHtmlRenderAttachmentIds } from "../attachmentStore.ts";
import {
  decodeThreadHistoryCursor,
  isThreadHistoryUserTurn,
  isConversationHistoryItem,
  threadHistoryTurnStarts,
  THREAD_HISTORY_MAX_RAW_TURNS,
  missingInterruptRequestRuns,
  missingInterruptRequests,
  olderHistoryPagePolicy,
  selectHistoryPageFromCursor,
  selectRecentTimelineWindow,
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_TURN_SNAPSHOT_ROW_LIMIT,
} from "./threadHistoryPaging.ts";

import {
  type ProjectionRecords,
  type ProjectionReplayState,
  type ProjectionStoreV2Shape,
  type ProjectionThreadPullRequests,
  type TotOutcomeScope,
  ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
  ProjectionStoreReadError,
  ProjectionStoreThreadNotFoundError,
  activeRunStatuses,
  applyToProjectionReplayState,
  buildVisibleTurnItems,
  isActivityRunForShell,
  isNonCompactionInput,
  isSettledLeafNode,
  makeProjectionReplayState,
  needsRecovery,
  threadShellFromProjection,
  turnStartMessageIds,
  withLocalVisibleTurnItems,
} from "./ProjectionLogic.ts";

import type { ProjectionStoreV2 } from "./ProjectionStore.ts";

export const makeProjectionStoreMemory: Effect.Effect<ProjectionStoreV2["Service"]> = Effect.gen(
  function* () {
  const replayState = yield* Ref.make(makeProjectionReplayState());
  const outcomeReceipts = new Set<string>();
  const outcomeKey = (scope: TotOutcomeScope, id: MessageId) =>
    JSON.stringify([scope.threadId, scope.providerThreadId, scope.nativeThreadId, id]);
  const nativeAttempts = new Map<ThreadId, Map<RunId, Map<TurnItemId, { observation: NativeAttemptReceipts["items"][number]; ordinal: number }>>>();
  const sequence = yield* Ref.make(0);

  const service: ProjectionStoreV2Shape = {
    apply: (event) =>
      Effect.gen(function* () {
        const result = yield* Ref.modify(replayState, (existing) => {
          const next: ProjectionReplayState = {
            projections: new Map(existing.projections),
            providerSessionThreadIds: new Map(existing.providerSessionThreadIds),
            providerThreadInstanceIds: new Map(existing.providerThreadInstanceIds),
          };
          if (!applyToProjectionReplayState(next, event)) {
            return [
              new ProjectionStoreThreadNotFoundError({ threadId: event.threadId }),
              existing,
            ] as const;
          }
          return [undefined, next] as const;
        });

        if (result) {
          return yield* result;
        }
        if (event.type === "turn-item.updated" && event.payload.attemptFailureSource) {
          const item = event.payload;
          const observation = nativeAttemptObservation(item, DateTime.formatIso(event.occurredAt));
          if (item.runId !== null && observation) {
            const runs = nativeAttempts.get(item.threadId) ?? new Map();
            const attempts = runs.get(item.runId) ?? new Map();
            if (!attempts.has(item.id)) attempts.set(item.id, { observation, ordinal: item.ordinal });
            runs.set(item.runId, attempts);
            nativeAttempts.set(item.threadId, runs);
          }
        }
        yield* Ref.update(sequence, (current) => current + 1);
      }),
    getShellSnapshot: (options) =>
      Effect.gen(function* () {
        const existing = (yield* Ref.get(replayState)).projections;
        const selectedThreadIds = [...existing.entries()]
          .filter(([, projection]) => {
            if (
              options?.projectId !== undefined &&
              projection.thread.projectId !== options.projectId
            ) {
              return false;
            }
            if (
              options?.unsettledOnly &&
              (projection.thread.settledAt !== null ||
                projection.thread.settledOverride === "settled")
            ) {
              return false;
            }
            if (options?.location === "active") return projection.thread.archivedAt === null;
            if (options?.location === "archive") return projection.thread.archivedAt !== null;
            return true;
          })
          .map(([threadId]) => threadId);
        const shells = yield* Effect.forEach(
          selectedThreadIds.toSorted((left, right) => String(left).localeCompare(String(right))),
          (threadId) =>
            service.getThreadProjection(threadId).pipe(Effect.map(threadShellFromProjection)),
        );
        const visible = shells.filter((thread) => thread.deletedAt === null);
        return {
          schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
          snapshotSequence: yield* Ref.get(sequence),
          threads: visible.filter((thread) => thread.archivedAt === null),
          archivedThreads: visible.filter((thread) => thread.archivedAt !== null),
        };
      }),
    readShellSnapshot: (options) =>
      service.getShellSnapshot(options).pipe(Effect.map(Effect.succeed)),
    getThreadShell: (threadId) =>
      Effect.gen(function* () {
        const existing = (yield* Ref.get(replayState)).projections;
        if (!existing.has(threadId)) {
          return null;
        }
        const shell = yield* service
          .getThreadProjection(threadId)
          .pipe(Effect.map(threadShellFromProjection));
        return shell.deletedAt === null ? shell : null;
      }),
    getThread: (threadId) =>
      Effect.gen(function* () {
        const projection = (yield* Ref.get(replayState)).projections.get(threadId);
        if (projection === undefined) {
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        }
        return projection.thread;
      }),
    getSettlementCandidates: (threadId) =>
      Effect.gen(function* () {
        const projections = (yield* Ref.get(replayState)).projections;
        return [...projections.values()]
          .filter(
            ({ thread, runs, runtimeRequests }) =>
              (threadId === undefined || thread.id === threadId) &&
              thread.deletedAt === null &&
              thread.archivedAt === null &&
              thread.settledOverride === null &&
              thread.pinnedAt == null &&
              thread.autoSettleDisabledAt == null &&
              !runs.some(isActivityRunForShell) &&
              !runtimeRequests.some((request) => request.status === "pending"),
          )
          .map((projection) => {
            const shell = threadShellFromProjection(projection);
            return {
              ...shell,
              lastSnoozeWakeAt: projection.thread.lastSnoozeWakeAt ?? null,
              latestUserAuthoredMessageAt: shell.latestUserAuthoredMessageAt ?? null,
            };
          })
          .toSorted(
            (left, right) =>
              DateTime.toEpochMillis(left.updatedAt) - DateTime.toEpochMillis(right.updatedAt) ||
              left.id.localeCompare(right.id),
          );
      }),
    getThreadWorktreePaths: (includeArchived) =>
      Ref.get(replayState).pipe(
        Effect.map((state) =>
          [...state.projections.values()].flatMap(({ thread }) =>
            thread.deletedAt === null &&
            (includeArchived || thread.archivedAt === null) &&
            thread.worktreePath !== null
              ? [{ threadId: thread.id, worktreePath: thread.worktreePath }]
              : [],
          ),
        ),
      ),
    getThreadsWithPullRequests: (threadId) =>
      Ref.get(replayState).pipe(
        Effect.map((state) =>
          [...state.projections.values()]
            .map(({ thread }) => thread)
            .filter(
              (thread) =>
                (threadId === undefined || thread.id === threadId) &&
                thread.deletedAt === null &&
                thread.archivedAt === null &&
                thread.settledAt == null &&
                (thread.pullRequests ?? []).length > 0,
            )
            .toSorted(
              (left, right) =>
                DateTime.toEpochMillis(left.updatedAt) -
                  DateTime.toEpochMillis(right.updatedAt) || left.id.localeCompare(right.id),
            )
            .map((thread): ProjectionThreadPullRequests => ({
              id: thread.id,
              projectId: thread.projectId,
              lineage: thread.lineage,
              settledOverride: thread.settledOverride,
              settledAt: thread.settledAt,
              pullRequests: thread.pullRequests ?? [],
            })),
        ),
      ),
    getLimitRecoveryCandidates: (options) =>
      Ref.get(replayState).pipe(
        Effect.map((state) =>
          [...state.projections.values()]
            .filter(
              ({ thread }) =>
                thread.deletedAt === null &&
                thread.archivedAt === null &&
                thread.settledOverride !== "settled",
            )
            .map(threadShellFromProjection)
            .filter(
              (thread) =>
                thread.status === "failed" &&
                thread.lastErrorClass === "usage_limit" &&
                thread.usageLimitResetAt !== null &&
                thread.pendingRuntimeRequest === null,
            )
            .filter((thread) => {
              const resetMs = Date.parse(thread.usageLimitResetAt!);
              const nowMs = DateTime.toEpochMillis(options.now);
              if (
                !Number.isFinite(resetMs) ||
                resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
              )
                return false;
              if (
                thread.limitRecovery?.runId !== thread.latestRunId ||
                thread.limitRecovery.resetAt !== thread.usageLimitResetAt
              ) {
                if (nowMs - resetMs > 24 * 60 * 60 * 1000) return false;
                return options.autoResume || (options.snooze && resetMs > nowMs) ||
                  (options.projectWorkers === true &&
                    thread.lineage.relationshipToParent === "subagent" &&
                    thread.lineage.parentThreadId?.startsWith("tot-project-bot:") === true);
              }
              return (
                thread.limitRecovery.autoResume &&
                resetMs <= nowMs &&
                (thread.snoozedUntil == null ||
                  DateTime.toEpochMillis(thread.snoozedUntil) <= nowMs)
              );
            })
            .toSorted((left, right) => left.id.localeCompare(right.id)),
        ),
      ),
    getRecoveryThreadIds: (kind) =>
      Effect.gen(function* () {
        const projections = (yield* Ref.get(replayState)).projections;
        return [...projections.values()]
          .filter((projection) =>
            needsRecovery(
              projection,
              kind,
              projection.thread.lineage.parentThreadId === null
                ? undefined
                : projections.get(projection.thread.lineage.parentThreadId),
            ),
          )
          .toSorted(
            (left, right) =>
              DateTime.toEpochMillis(left.thread.updatedAt) -
                DateTime.toEpochMillis(right.thread.updatedAt) ||
              left.thread.id.localeCompare(right.thread.id),
          )
          .map((projection) => projection.thread.id);
      }),
    getUnreadableThreadIds: () => Effect.succeed([]),
    getPendingNativeUserInputs: (threadId, providerTurnId) =>
      Effect.gen(function* () {
        const projection = (yield* Ref.get(replayState)).projections.get(threadId);
        if (projection === undefined) return { runtimeRequests: [], nodes: [], turnItems: [] };
        const runtimeRequests = projection.runtimeRequests.filter(
          (request) =>
            request.providerTurnId === providerTurnId &&
            request.kind === "user_input" &&
            request.status === "pending" &&
            request.responseCapability.type !== "message",
        );
        const requestIds = new Set(runtimeRequests.map((request) => request.id));
        const nodeIds = new Set(runtimeRequests.map((request) => request.nodeId));
        return {
          runtimeRequests,
          nodes: projection.nodes.filter((node) => nodeIds.has(node.id)),
          turnItems: projection.turnItems.filter(
            (item) => item.type === "user_input_request" && requestIds.has(item.requestId),
          ),
        };
      }),
    getPlan: (threadId, planId) =>
      Effect.gen(function* () {
        const projection = (yield* Ref.get(replayState)).projections.get(threadId);
        if (projection === undefined)
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        return projection.plans.find((plan) => plan.id === planId);
      }),
    hasUnpairedRunInterruptRequest: (threadId, requestId, resultId) =>
      Effect.gen(function* () {
        const projection = (yield* Ref.get(replayState)).projections.get(threadId);
        return (
          projection !== undefined &&
          projection.turnItems.some((item) => item.id === requestId) &&
          !projection.turnItems.some((item) => item.id === resultId)
        );
      }),
    isNodeStored: (node) =>
      Ref.get(replayState).pipe(
        Effect.map((state) => {
          const stored = state.projections
            .get(node.threadId)
            ?.nodes.find((candidate) => candidate.id === node.id);
          return stored !== undefined && Equal.equals(stored, node);
        }),
      ),
    getMessageCount: (threadId) =>
      Ref.get(replayState).pipe(
        Effect.map((state) => state.projections.get(threadId)?.messages.length ?? 0),
      ),
    getRunCount: (threadId) =>
      Ref.get(replayState).pipe(
        Effect.map((state) => state.projections.get(threadId)?.runs.length ?? 0),
      ),
    getNextTurnItemOrdinal: (threadId) =>
      Ref.get(replayState).pipe(
        Effect.map(
          (state) =>
            (state.projections
              .get(threadId)
              ?.turnItems.reduce((max, item) => Math.max(max, item.ordinal), 0) ?? 0) + 1,
        ),
      ),
    getTurnItem: ({ threadId, itemId }) =>
      Ref.get(replayState).pipe(
        Effect.map(
          (state) =>
            state.projections.get(threadId)?.turnItems.find((item) => item.id === itemId) ?? null,
        ),
      ),
    getNativeAttemptObservations: (threadId, runId) => Effect.sync(() => {
      const attempts = nativeAttempts.get(threadId)?.get(runId);
      return {
        total: attempts?.size ?? 0,
        items: [...(attempts?.values() ?? [])].slice(-NATIVE_FAILURE_EVIDENCE_LIMIT).map((row) => row.observation),
      };
    }),
    getNativeFailureEvidence: (threadId, runId) =>
      Ref.get(replayState).pipe(Effect.map((state) => {
        const projection = state.projections.get(threadId);
        return projection && projectNativeFailureEvidence(
          runId, projection.turnItems, projection.runtimeRequests,
          [...(nativeAttempts.get(threadId)?.get(runId)?.values() ?? [])],
        );
      })),
    getThreadAttachmentIds: (threadId) =>
      service.getThreadProjection(threadId).pipe(
        Effect.map((projection) => [
          ...new Set([
            ...projection.messages.flatMap((message) =>
              message.attachments.map((attachment) => attachment.id),
            ),
            ...threadHtmlRenderAttachmentIds(
              threadId,
              projection.turnItems.flatMap((item) =>
                item.type === "dynamic_tool" ? [item] : [],
              ),
            ),
          ]),
        ]),
      ),
    getThreadRecords: (threadId, fields, filter) =>
      Effect.gen(function* () {
        const projection = (yield* Ref.get(replayState)).projections.get(threadId);
        if (projection === undefined)
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        const membership = {
          messageRunIds: filter?.messageRunIds && new Set(filter.messageRunIds),
          messageIds: filter?.messageIds && new Set(filter.messageIds),
          messageRoles: filter?.messageRoles && new Set(filter.messageRoles),
          delegatedCompletionParentRunIds: filter?.delegatedCompletionParentRunIds &&
            new Set(filter.delegatedCompletionParentRunIds),
          runIds: filter?.runIds && new Set(filter.runIds),
          runStatuses: filter?.runStatuses && new Set(filter.runStatuses),
          subagentIds: filter?.subagentIds && new Set(filter.subagentIds),
          subagentResultTargetRunIds: filter?.subagentResultTargetRunIds &&
            new Set<RunId | null>(filter.subagentResultTargetRunIds),
          turnItemRunIds: filter?.turnItemRunIds && new Set(filter.turnItemRunIds),
          turnItemTypes: filter?.turnItemTypes && new Set(filter.turnItemTypes),
          turnItemStatuses: filter?.turnItemStatuses && new Set(filter.turnItemStatuses),
        };
        const deliveryIds = filter?.deliveryRunsOnly
          ? new Set(projection.runs.flatMap((run) =>
              run.delegatedCompletion?.delivery ? [run.delegatedCompletion.delivery.messageId] : []))
          : undefined;
        const selected = {
          ...projection,
          messages: projection.messages.filter(
            (row) =>
              (membership.messageRunIds === undefined ||
                membership.messageRunIds.has(row.runId)) &&
              (membership.messageIds === undefined || membership.messageIds.has(row.id)) &&
              (!filter?.delegatedCompletionOnly || row.delegatedCompletion !== undefined) &&
              (membership.delegatedCompletionParentRunIds === undefined ||
                (row.delegatedCompletion !== undefined &&
                  membership.delegatedCompletionParentRunIds.has(row.delegatedCompletion.parentRunId))) &&
              (membership.messageRoles === undefined || membership.messageRoles.has(row.role)),
          ).sort((a, b) => DateTime.toEpochMillis(a.createdAt) - DateTime.toEpochMillis(b.createdAt) || a.id.localeCompare(b.id))
            .slice(filter?.messageLimit === undefined ? 0 : -Math.max(1, Math.min(513, filter.messageLimit))),
          runtimeRequests: projection.runtimeRequests.filter(row =>
            filter?.runtimeRequestStatuses?.includes(row.status) ?? true),
          runs:
            filter?.recentRunLimit !== undefined && membership.runStatuses === undefined
              ? (() => {
                  const topIds = new Set(
                    projection.runs
                      .toSorted((left, right) => right.ordinal - left.ordinal)
                      .slice(0, Math.max(1, filter.recentRunLimit))
                      .map((run) => run.id),
                  );
                  return projection.runs.filter(
                    (row) =>
                      activeRunStatuses.has(row.status) ||
                      topIds.has(row.id) ||
                      membership.runIds?.has(row.id) === true,
                  );
                })()
              : projection.runs.filter(
                  (row) =>
                    (deliveryIds === undefined || row.delegatedCompletion?.delivery != null ||
                      deliveryIds.has(row.userMessageId)) &&
                    (membership.runIds === undefined || membership.runIds.has(row.id)) &&
                    (membership.runStatuses === undefined ||
                      membership.runStatuses.has(row.status)),
                ),
          subagents: projection.subagents.filter(row =>
            (filter?.resultChildId === undefined || row.childThreadId === filter.resultChildId) &&
            (membership.subagentIds === undefined || membership.subagentIds.has(row.id))),
          contextTransfers: projection.contextTransfers.filter(row =>
            (filter?.resultChildId === undefined || (row.type === "subagent_result" &&
              row.targetThreadId === threadId && row.sourceThreadId === filter.resultChildId)) &&
            (membership.subagentResultTargetRunIds === undefined ||
            (row.type === "subagent_result" && row.targetThreadId === threadId &&
              membership.subagentResultTargetRunIds.has(row.targetRunId)))),
          turnItems: projection.turnItems.filter(
            (row) =>
              (membership.turnItemRunIds === undefined ||
                membership.turnItemRunIds.has(row.runId)) &&
              (membership.turnItemTypes === undefined || membership.turnItemTypes.has(row.type)) &&
              (membership.turnItemStatuses === undefined ||
                membership.turnItemStatuses.has(row.status)) &&
              (filter?.turnItemRunId === undefined || filter.turnItemRunId === row.runId),
          ),
          nodes:
            filter?.omitSettledLeafNodes === true
              ? projection.nodes.filter((node) => !isSettledLeafNode(node, projection.runs))
              : projection.nodes,
        };
        return Object.fromEntries([
          ["thread", projection.thread],
          ...fields.map((field) => [field, selected[field]]),
        ]) as ProjectionRecords<(typeof fields)[number]>;
      }),
    getRuntimeRequest: (threadId, requestId) =>
      Effect.gen(function* () {
        const projection = (yield* Ref.get(replayState)).projections.get(threadId);
        if (projection === undefined)
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        return projection.runtimeRequests.find((request) => request.id === requestId);
      }),
    getProviderControlContext: (threadId, target) =>
      Effect.gen(function* () {
        const projection = (yield* Ref.get(replayState)).projections.get(threadId);
        if (projection === undefined)
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        const providerTurn = projection.providerTurns.find(
          (turn) => turn.id === target.providerTurnId,
        );
        return {
          providerThread: projection.providerThreads.find(
            (thread) => thread.id === target.providerThreadId,
          ),
          providerTurn,
          attempt:
            target.attemptId === undefined
              ? undefined
              : projection.attempts.find((attempt) => attempt.id === target.attemptId),
          message:
            target.messageId === undefined
              ? undefined
              : projection.messages.find((message) => message.id === target.messageId),
          run:
            target.messageId === undefined || providerTurn === undefined
              ? undefined
              : projection.runs.find((run) => run.activeAttemptId === providerTurn.runAttemptId),
        };
      }),
    getRunningTurnContext: (threadId) =>
      Effect.gen(function* () {
        const projection = (yield* Ref.get(replayState)).projections.get(threadId);
        if (projection === undefined)
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        const run = projection.runs.find((run) => run.status === "running");
        return {
          run,
          providerThread: projection.providerThreads.find(
            (thread) => thread.id === run?.providerThreadId,
          ),
          providerTurn: projection.providerTurns.find(
            (turn) =>
              turn.providerThreadId === run?.providerThreadId &&
              turn.runAttemptId === run?.activeAttemptId &&
              turn.nodeId === run?.rootNodeId &&
              turn.status === "running",
          ),
        };
      }),
    getThreadProviderContext: (threadId, targetInstanceId) =>
      Effect.gen(function* () {
        const projection = (yield* Ref.get(replayState)).projections.get(threadId);
        if (projection === undefined)
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        const target = projection.providerThreads
          .filter(
            (thread) =>
              thread.appThreadId === threadId &&
              thread.ownerNodeId === null &&
              thread.providerInstanceId === targetInstanceId,
          )
          .toSorted(
            (a, b) =>
              DateTime.toEpochMillis(b.updatedAt) - DateTime.toEpochMillis(a.updatedAt) ||
              a.id.localeCompare(b.id),
          )[0];
        return {
          thread: projection.thread,
          providerSessions: projection.providerSessions,
          providerThreads:
            targetInstanceId === undefined
              ? []
              : projection.providerThreads.filter(
                  (thread) =>
                    thread.id === projection.thread.activeProviderThreadId ||
                    thread.id === target?.id,
                ),
        };
      }),
    getRuntimeResponseContext: (threadId, requestId) =>
      Effect.gen(function* () {
        const projection = (yield* Ref.get(replayState)).projections.get(threadId);
        if (projection === undefined)
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        const request = projection.runtimeRequests.find((request) => request.id === requestId);
        return {
          request,
          node: projection.nodes.find((node) => node.id === request?.nodeId),
          item: projection.turnItems.find(
            (item) =>
              item.nodeId === request?.nodeId &&
              (item.type === "approval_request" || item.type === "user_input_request") &&
              item.requestId === requestId,
          ),
          session: projection.providerSessions.find(
            (session) =>
              request?.responseCapability.type === "live" &&
              session.id === request.responseCapability.providerSessionId,
          ),
        };
      }),
    getCheckpointContext: (threadId) =>
      Effect.gen(function* () {
        const projection = (yield* Ref.get(replayState)).projections.get(threadId);
        if (projection === undefined) {
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        }
        return {
          runs: projection.runs.map(({ id, ordinal, status }) => ({ id, ordinal, status })),
          checkpointScopes: projection.checkpointScopes.map(({ id, runId, kind, cwd }) => ({
            id,
            runId,
            kind,
            cwd,
          })),
          checkpoints: projection.checkpoints.map(
            ({ scopeId, runId, appRunOrdinal, status, ref }) => ({
              scopeId,
              runId,
              appRunOrdinal,
              status,
              ref,
            }),
          ),
        };
      }),
    getCheckpointCaptureContext: (threadId, target) =>
      Effect.gen(function* () {
        const projection = (yield* Ref.get(replayState)).projections.get(threadId);
        if (projection === undefined)
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        const run = projection.runs.find((candidate) => candidate.id === target.runId);
        return {
          run,
          rootNode: projection.nodes.find((candidate) => candidate.id === run?.rootNodeId),
          scope: projection.checkpointScopes.find((candidate) => candidate.id === target.scopeId),
          providerThread: projection.providerThreads.find(
            (candidate) => candidate.id === run?.providerThreadId,
          ),
          readyCheckpointOrdinals: projection.checkpoints
            .filter(
              (candidate) => candidate.scopeId === target.scopeId && candidate.status === "ready",
            )
            .map((candidate) => candidate.ordinalWithinScope),
        };
      }),
    getRunMessage: (threadId, runId) =>
      Effect.gen(function* () {
        const projection = (yield* Ref.get(replayState)).projections.get(threadId);
        if (projection === undefined)
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        const run = projection.runs.find((candidate) => candidate.id === runId);
        return projection.messages.find((message) => message.id === run?.userMessageId);
      }),
    canStartQueuedRun: (threadId) =>
      Effect.gen(function* () {
        const projection = (yield* Ref.get(replayState)).projections.get(threadId);
        if (projection === undefined)
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        return (
          projection.thread.archivedAt === null &&
          projection.thread.deletedAt === null &&
          projection.runs.some((run) => run.status === "queued") &&
          !projection.runs.some(
            (run) =>
              run.status === "preparing" ||
              run.status === "starting" ||
              run.status === "running" ||
              run.status === "waiting" ||
              (run.status === "queued" && run.queueHeld === true),
          )
        );
      }),
    getThreadProjection: (threadId) =>
      Effect.gen(function* () {
        const { projections: existing, providerThreadInstanceIds } = yield* Ref.get(replayState);
        const readProjection = (
          targetThreadId: ThreadId,
          seenThreadIds: ReadonlySet<ThreadId>,
        ): OrchestrationV2ThreadProjection | null => {
          const projection = existing.get(targetThreadId);
          if (!projection) {
            return null;
          }
          const forkedFrom = projection.thread.forkedFrom;
          if (forkedFrom?.type !== "run" || seenThreadIds.has(forkedFrom.threadId)) {
            return withLocalVisibleTurnItems(projection);
          }
          const sourceProjection = readProjection(
            forkedFrom.threadId,
            new Set([...seenThreadIds, targetThreadId]),
          );
          return {
            ...projection,
            visibleTurnItems: buildVisibleTurnItems({
              projection,
              sourceProjection,
            }),
          };
        };
        const projection = readProjection(threadId, new Set());
        if (!projection) {
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        }
        // Match the SQL shell join, including provider threads stored on child app threads.
        return {
          ...projection,
          turnItems: projection.turnItems.map((item) => {
            const owner =
              item.type !== "subagent" || item.providerThreadId === null
                ? undefined
                : providerThreadInstanceIds.get(item.providerThreadId);
            return owner === undefined ? item : { ...item, owningProviderInstanceId: owner };
          }),
        };
      }),
    getContextHandoffs: (threadId, handoffIds) =>
      service.getThreadProjection(threadId).pipe(
        Effect.map((projection) =>
          projection.contextHandoffs.filter((handoff) => handoffIds.includes(handoff.id)),
        ),
      ),
    getTurnStartContext: (threadId, runId) =>
      service.getThreadProjection(threadId).pipe(
        Effect.map((projection) => {
          const run = projection.runs.find((candidate) => candidate.id === runId);
          const ids = new Set(run === undefined ? [] : turnStartMessageIds(
            projection.runs, projection.contextHandoffs, run,
          ));
          return {
            ...projection,
            messages: projection.messages.filter((message) => ids.has(message.id) &&
              (message.id === run?.userMessageId ||
                (message.role === "user" && message.text.trim().toLowerCase() === "/compact"))),
            hasConversation: projection.messages.some(isNonCompactionInput),
            turnItems: projection.turnItems.filter((item) => item.runId === runId),
          };
        }),
      ),
    getUnacknowledgedTotOutcomes: (scope, since) =>
      service.getThreadRecords(scope.threadId, ["messages"], {
        messageRoles: ["assistant"], messageRunIds: [null],
      }).pipe(Effect.map(({ messages }) => messages.filter((message) =>
        message.creationSource === "server" && message.createdBy === "agent" && !message.streaming &&
        (!scope.threadId.startsWith("tot-project-bot:") || message.id.startsWith("project-assignment-result:")) &&
        message.context?.totVoice !== true && !message.id.startsWith("act-as-progress:") && message.text.trim() &&
        DateTime.toEpochMillis(message.createdAt) >= DateTime.toEpochMillis(since) &&
        !outcomeReceipts.has(outcomeKey(scope, message.id)),
      ).slice(-24))),
    acknowledgeTotOutcomes: (scope, ids) =>
      Effect.sync(() => { for (const id of ids) outcomeReceipts.add(outcomeKey(scope, id)); }),
    getTurnStartHistory: (threadId, runIds) =>
      { const selectedRunIds = runIds === undefined ? undefined : new Set(runIds);
return (service
        .getThreadProjection(threadId)
        .pipe(
          Effect.map((projection) =>
            projection.turnItems.filter(
              (item) =>
                [
                  "user_message",
                  "assistant_message",
                  "command_execution",
                  "error",
                  "run_interrupt_result",
                  "file_change",
                  "proposed_plan",
                ].includes(item.type) &&
                (runIds === undefined || (item.runId !== null && selectedRunIds!.has(item.runId))),
            ),
          ),
        ));
},
    getRuntimeRecoveryProjection: (threadId) => service.getThreadProjection(threadId),
    getThreadSnapshot: (threadId) =>
      service.getThreadProjection(threadId).pipe(
        Effect.flatMap((projection) =>
          Ref.get(sequence).pipe(
            Effect.map((snapshotSequence) => ({
              schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
              snapshotSequence,
              projection,
            })),
          ),
        ),
      ),
    searchThreadStream: (input) => Stream.fromEffect(service.searchThread(input)),
    searchThread: (input) =>
      service
        .getThreadSnapshot(input.threadId)
        .pipe(
          Effect.flatMap(({ projection, snapshotSequence }) =>
            projection.thread.deletedAt !== null
              ? Effect.fail(new ProjectionStoreThreadNotFoundError({ threadId: input.threadId }))
              : Effect.succeed(
                  findProjectedThreadItems(
                    projection.visibleTurnItems,
                    input,
                    snapshotSequence,
                    projection.thread.worktreePath ?? undefined,
                  ),
                ),
          ),
        ),
    getThreadHistoryPage: (threadId, cursor, throughEntryId, conversationOnly) =>
      service.getThreadSnapshot(threadId).pipe(
        Effect.flatMap(({ projection, snapshotSequence }) =>
          Effect.gen(function* () {
            if (projection.thread.deletedAt !== null)
              return yield* new ProjectionStoreThreadNotFoundError({ threadId });
            return yield* Effect.try({
              try: () => {
                const visible = projection.visibleTurnItems.map((row) => ({
                  ...row,
                  item: projectTurnItemForWire(row.item),
                }));
                const page = selectHistoryPageFromCursor({
                  items: visible,
                  cursor,
                  throughEntryId,
                  snapshotSequence,
                });
                const items = [
                  ...missingInterruptRequests(visible, page.items),
                  ...page.items,
                ].map((row, position) => ({ ...row, position }));
                return {
                  ...page,
                  snapshotSequence,
                  items: conversationOnly
                    ? items.filter((row) => isConversationHistoryItem(row.item))
                    : items,
                };
              },
              catch: (cause) => new ProjectionStoreReadError({ threadId, cause }),
            });
          }),
        ),
      ),
    getTimelinePage: (threadId, options) =>
      service.getThreadProjection(threadId).pipe(
        Effect.flatMap((projection) => {
          const workerMessages = options.view === "worker-messages";
          const ordered = workerMessages || options.view === "worker-progress"
            ? projection.visibleTurnItems.map((row) => ({ ...row, workerOrder: row.position }))
            : projection.visibleTurnItems;
          const candidates = workerMessages ? ordered.filter(isWorkerMessageCandidate)
            .map((row, position) => ({ ...row, position })) : ordered;
          const anchor = options.beforeItemId === undefined ? undefined :
            candidates.find((row) => row.sourceItemId === options.beforeItemId)?.position;
          if (options.beforeItemId !== undefined && anchor === undefined)
            return Effect.fail(new ProjectionStoreReadError({ threadId }));
          const before = anchor ?? options.beforePosition;
          const matching = candidates.filter((row) =>
            options.itemId === undefined
              ? row.position > (options.afterPosition ?? -1) &&
                  (before === undefined || row.position < before) &&
                (workerMessages ? isWorkerConversation(row) && isWorkerProgressItem(row) : options.view === "worker-progress"
                  ? isWorkerProgressItem(row)
                  : options.view === "activity" ||
                    ["user_message", "assistant_message", "proposed_plan"].includes(row.item.type))
              : row.sourceItemId === options.itemId &&
                (workerMessages ? isWorkerConversation(row) && isWorkerProgressItem(row) :
                  options.view !== "worker-progress" || isWorkerProgressItem(row)),
          );
          return Effect.succeed({
            items: options.recent ? matching.slice(-options.limit) : matching.slice(0, options.limit),
            totalItems: candidates.length,
            hasMore: matching.length > options.limit,
          });
        }),
      ),
    getThreadSnapshotWindow: (threadId, options) =>
      service.getThreadSnapshot(threadId).pipe(
        Effect.map((snapshot) => {
          const anchorIndex =
            options.anchorItemId === undefined
              ? snapshot.projection.visibleTurnItems.length
              : snapshot.projection.visibleTurnItems.findIndex(
                  (row) => row.sourceItemId === options.anchorItemId,
                ) + 1;
          const candidates = snapshot.projection.visibleTurnItems.slice(0, anchorIndex);
          const turnStarts = threadHistoryTurnStarts(candidates.map((row) => row.item));
          const turnAnchors =
            options.userTurnLimit === undefined
              ? []
              : candidates.flatMap((_row, index) => (turnStarts[index] ? [index] : []));
          const rawStart = turnAnchors.at(-(THREAD_HISTORY_MAX_RAW_TURNS + 2)) ?? 0;
          const anchors = turnAnchors.filter(
            (index) => index >= rawStart && isThreadHistoryUserTurn(candidates[index]!.item),
          );
          const anchorLimit = (options.userTurnLimit ?? 0) + 2;
          const start =
            anchors.length > 0
              ? anchors.length < anchorLimit
                ? rawStart
                : anchors.at(-anchorLimit)!
              : Math.max(0, anchorIndex - options.rowLimit);
          const latestTurnRows = anchors.length > 0 ? anchorIndex - anchors.at(-1)! : 0;
          const rowLimit =
            options.rowLimit > 0 &&
            latestTurnRows > 0 &&
            latestTurnRows <= THREAD_HISTORY_PAGE_POLICY.maxTurnItems
              ? THREAD_HISTORY_TURN_SNAPSHOT_ROW_LIMIT
              : options.rowLimit;
          const visibleTurnItems = candidates.slice(
            Math.max(start, anchorIndex - Math.max(0, rowLimit)),
          );
          return {
            ...snapshot,
            projection: { ...snapshot.projection, visibleTurnItems },
          };
        }),
      ),
  };

  return service;
});
