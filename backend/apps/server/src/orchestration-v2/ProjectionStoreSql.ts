import { nativeAttemptObservation } from "./nativeFailureEvidence.ts";
import {
  isWorkerConversation,
  isWorkerMessageCandidate,
  isWorkerProgressItem,
} from "./workerProgress.ts";
import { derive as deriveId } from "@t3tools/provider-core/server/IdAllocator";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { applyThreadPullRequestLinkUpdate } from "@t3tools/shared/threadPullRequests";
import { projectTurnItemForWire } from "./WireProjection.ts";
import { makeThreadFind } from "./ThreadFind.ts";
import { threadErrorSummary } from "@t3tools/shared/orchestrationV2ThreadError";
import type {
  NativeFailureEvidence,
  NativeAttemptReceipts,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ProviderDriverKind,
} from "@t3tools/contracts";
import {
  nativeFailureToolNames,
  NATIVE_FAILURE_EVIDENCE_LIMIT,
  PROJECT_UPDATE_PREFIX,
  stripProjectUpdatePrefix,
  RunId,
  MessageId,
  RuntimeRequestId,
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
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";
import { MCP_APP_OUTPUT_KEY } from "@t3tools/shared/mcpApp";
import { threadHtmlRenderAttachmentIds } from "../attachmentStore.ts";
import {
  decodeThreadHistoryCursor,
  isThreadHistoryUserTurn,
  isConversationHistoryItem,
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
  type PayloadRow,
  type ProjectionLimitRecoveryCandidate,
  type ProjectionRecordField,
  type ProjectionRecordFilter,
  type ProjectionRecords,
  type ProjectionRecoveryKind,
  type ProjectionRuntimeRecoveryState,
  type ProjectionSettlementCandidate,
  type ProjectionStoreV2Error,
  type ProjectionStoreV2Shape,
  type ProjectionThreadPullRequests,
  type ProjectionTimelinePage,
  type ProjectionTimelinePageOptions,
  type SettlementThreadRow,
  type ShellPendingTurnItemRow,
  type ShellRunItemCountRow,
  type ShellRunRow,
  type ShellSnapshotOptions,
  type ShellThreadRow,
  type ShellThreadState,
  ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
  ProjectionStoreApplyEventError,
  ProjectionStoreReadError,
  ProjectionStoreSetupError,
  ProjectionStoreThreadNotFoundError,
  TURN_START_RECENT_RUNS,
  activeProviderGoalForShell,
  activeRunStatuses,
  booleanInt,
  buildVisibleTurnItems,
  decodeCheckpointContext,
  decodeCheckpointPayload,
  decodeCheckpointScopePayload,
  decodeContextHandoffPayload,
  decodeContextTransferPayload,
  decodeMessagePayload,
  decodeNodePayload,
  decodePlanPayload,
  decodeProviderSessionPayload,
  decodeProviderThreadPayload,
  decodeProviderTurnPayload,
  decodeRows,
  decodeRunAttemptPayload,
  decodeRunPayload,
  decodeRuntimeRequestPayload,
  decodeSubagentPayload,
  decodeThreadPayload,
  decodeTurnItemPayload,
  encodeCheckpointPayload,
  encodeCheckpointScopePayload,
  encodeContextHandoffPayload,
  encodeContextTransferPayload,
  encodeFailedRunLookups,
  encodeIdList,
  encodeMessagePayload,
  encodeNodePayload,
  encodePlanPayload,
  encodeProviderSessionPayload,
  encodeProviderThreadPayload,
  encodeProviderTurnPayload,
  encodeRestartCancelledBackgroundWork,
  encodeRunAttemptPayload,
  encodeRunPayload,
  encodeRuntimeRequestPayload,
  encodeSubagentPayload,
  encodeThreadPayload,
  encodeThreadUpdatedAt,
  encodeTimelineSources,
  encodeTurnItemPayload,
  isNonCompactionInput,
  isProjectionStoreReadError,
  isProjectionStoreThreadNotFoundError,
  isQueuedProviderThreadPlaceholder,
  isTurnItemAtOrBeforeRun,
  makeForkMarkerTurnItem,
  nullableStringField,
  parseEncodedPayload,
  providerInstanceHistoryForShell,
  secretRequestAsPendingInput,
  shellForkSourceIds,
  shellFromState,
  shellStatusFromStoredRunStatus,
  sortMessagesByTurnItemOrder,
  strictDecodeCheckpointPayload,
  strictDecodeCheckpointScopePayload,
  strictDecodeContextHandoffPayload,
  strictDecodeContextTransferPayload,
  strictDecodeMessagePayload,
  strictDecodeNodePayload,
  strictDecodePlanPayload,
  strictDecodeProviderSessionPayload,
  strictDecodeProviderThreadPayload,
  strictDecodeProviderTurnPayload,
  strictDecodeRunAttemptPayload,
  strictDecodeRunPayload,
  strictDecodeRuntimeRequestPayload,
  strictDecodeSubagentPayload,
  strictDecodeThreadPayload,
  strictDecodeTurnItemPayload,
  stringField,
  turnStartMessageIds,
  upsertProviderTurn,
  visibleItemCountForShell,
  withLocalVisibleTurnItems,
} from "./ProjectionLogic.ts";

import type * as Scope from "effect/Scope";
import type { ProjectionStoreV2 } from "./ProjectionStore.ts";

export const makeProjectionStoreSql: Effect.Effect<
  ProjectionStoreV2["Service"],
  never,
  SqlClient.SqlClient | Scope.Scope
> = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // For run upserts: a snapshot without `path` keeps the value another event recorded there.
  const keepRecordedRunField = (payload: Statement.Fragment, path: string) => sql`
    CASE
      WHEN json_type(excluded.payload_json, ${path}) IS NULL
        AND json_type(orchestration_v2_projection_runs.payload_json, ${path}) IS NOT NULL
      THEN json_set(
        ${payload},
        ${path},
        json_extract(orchestration_v2_projection_runs.payload_json, ${path})
      )
      ELSE ${payload}
    END
  `;

  type ProjectConversationEntry = { readonly message_id: string; readonly id: TurnItemId };
  type ProjectConversationPrefix = {
    readonly cutoffCreatedAt: string;
    readonly cutoffItemOrdinal: number;
    readonly cutoffRunOrdinal: number;
    readonly index: ReadonlyArray<ProjectConversationEntry>;
    readonly previous: { readonly runId: string | null; readonly text: string } | undefined;
    readonly seen: ReadonlySet<string>;
  };
  type CachedProjectConversation = {
    readonly dataVersion: number;
    readonly totalChanges: number;
    readonly globalApplyCounter: number;
    readonly msgCount: number;
    readonly msgMaxRowid: number | null;
    readonly itemMaxOrdinal: number | null;
    readonly runCount: number;
    readonly rolledBackCount: number;
    readonly index: ReadonlyArray<ProjectConversationEntry>;
    recentlyUsed: boolean;
    readonly prefix: ProjectConversationPrefix | undefined;
    dirty: boolean;
    tailSafe: boolean;
  };
  const PROJECT_CONVERSATION_CACHE_MAX = 16;
  const projectConversationCache = new Map<ThreadId, CachedProjectConversation>();
  // These are reconstructible paging indexes. Keep hot conversations incremental,
  // but give cold ones at most two sweeps, even if no other thread is opened.
  yield* Effect.gen(function* () {
    yield* Effect.sleep("5 minutes");
    for (const [id, cached] of projectConversationCache) {
      if (!cached.recentlyUsed) projectConversationCache.delete(id);
      else cached.recentlyUsed = false;
    }
  }).pipe(Effect.forever, Effect.forkScoped);
  let globalProjectConversationApplyCounter = 0;

  const noteProjectConversationEvent = (event: OrchestrationV2DomainEvent) => {
    globalProjectConversationApplyCounter += 1;
    const threadId = event.threadId;
    const cached = projectConversationCache.get(threadId);
    if (cached === undefined) return;
    switch (event.type) {
      case "message.updated": {
        cached.dirty = true;
        const prefix = cached.prefix;
        const createdAt = DateTime.formatIso(event.payload.createdAt);
        if (prefix === undefined || createdAt < prefix.cutoffCreatedAt) {
          cached.tailSafe = false;
        }
        break;
      }
      case "turn-item.updated": {
        const itemType = event.payload.type;
        if (
          itemType !== "user_message" &&
          itemType !== "assistant_message" &&
          itemType !== "notification"
        ) {
          break;
        }
        cached.dirty = true;
        const prefix = cached.prefix;
        const startedAt =
          event.payload.startedAt === null
            ? undefined
            : DateTime.formatIso(event.payload.startedAt);
        if (
          prefix === undefined ||
          event.payload.ordinal < prefix.cutoffItemOrdinal ||
          (startedAt !== undefined && startedAt < prefix.cutoffCreatedAt)
        ) {
          cached.tailSafe = false;
        }
        break;
      }
      case "run.created":
      case "run.updated": {
        cached.dirty = true;
        const prefix = cached.prefix;
        if (
          prefix === undefined ||
          event.payload.status === "rolled_back" ||
          event.payload.ordinal < prefix.cutoffRunOrdinal
        ) {
          cached.tailSafe = false;
        }
        break;
      }
      case "thread.created":
      case "thread.deleted":
        projectConversationCache.delete(threadId);
        break;
      default:
        break;
    }
  };

  const apply: ProjectionStoreV2Shape["apply"] = (event) =>
    Effect.gen(function* () {
      switch (event.type) {
        case "thread.pull-request-link-updated": {
          const thread = yield* getThread(event.threadId);
          yield* apply({
            ...event,
            type: "thread.pull-request-synced",
            payload: applyThreadPullRequestLinkUpdate(thread, event.payload),
          });
          break;
        }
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
        case "thread.visited":
        case "thread.marked-unread":
        case "thread.metadata-updated":
        case "thread.pull-request-synced":
        case "thread.runtime-mode-updated":
        case "thread.interaction-mode-updated":
        case "thread.model-selection-updated":
        case "thread.provider-switched": {
          const payloadJson = yield* encodeThreadPayload(event.payload);
          const payload = parseEncodedPayload(payloadJson);
          yield* sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id,
              project_id,
              title,
              default_provider,
              provider_instance_id,
              runtime_mode,
              interaction_mode,
              active_provider_thread_id,
              created_at,
              updated_at,
              archived_at,
              deleted_at,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.payload.projectId},
              ${event.payload.title},
              ${event.payload.providerInstanceId},
              ${event.payload.providerInstanceId},
              ${event.payload.runtimeMode},
              ${event.payload.interactionMode},
              ${event.payload.activeProviderThreadId},
              ${stringField(payload, "createdAt")},
              ${stringField(payload, "updatedAt")},
              ${nullableStringField(payload, "archivedAt")},
              ${nullableStringField(payload, "deletedAt")},
              ${payloadJson}
            )
            ON CONFLICT(thread_id)
            DO UPDATE SET
              project_id = excluded.project_id,
              title = excluded.title,
              default_provider = excluded.default_provider,
              provider_instance_id = excluded.provider_instance_id,
              runtime_mode = excluded.runtime_mode,
              interaction_mode = excluded.interaction_mode,
              active_provider_thread_id = excluded.active_provider_thread_id,
              created_at = excluded.created_at,
              updated_at = excluded.updated_at,
              archived_at = excluded.archived_at,
              deleted_at = excluded.deleted_at,
              payload_json = excluded.payload_json
          `;
          break;
        }
        case "run.created":
        case "run.updated": {
          const payloadJson = yield* encodeRunPayload(event.payload);
          const payload = parseEncodedPayload(payloadJson);
          yield* sql`
            INSERT INTO orchestration_v2_projection_runs (
              run_id,
              thread_id,
              ordinal,
              provider,
              provider_instance_id,
              provider_thread_id,
              status,
              requested_at,
              completed_at,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.payload.threadId},
              ${event.payload.ordinal},
              ${event.payload.providerInstanceId},
              ${event.payload.providerInstanceId},
              ${event.payload.providerThreadId},
              ${event.payload.status},
              ${stringField(payload, "requestedAt")},
              ${nullableStringField(payload, "completedAt")},
              ${payloadJson}
            )
            ON CONFLICT(run_id)
            DO UPDATE SET
              thread_id = excluded.thread_id,
              ordinal = excluded.ordinal,
              provider = excluded.provider,
              provider_instance_id = excluded.provider_instance_id,
              provider_thread_id = excluded.provider_thread_id,
              status = excluded.status,
              requested_at = excluded.requested_at,
              completed_at = excluded.completed_at,
              payload_json = ${keepRecordedRunField(
                keepRecordedRunField(
                  keepRecordedRunField(sql`excluded.payload_json`, "$.delegatedCompletion"),
                  "$.delegatedTaskId",
                ),
                "$.restartCancelledBackgroundWork",
              )}
          `;
          break;
        }
        case "run.background-work-cancelled": {
          // Only this field changes, so a concurrent lifecycle write is never regressed.
          const workJson = yield* encodeRestartCancelledBackgroundWork(
            event.payload.restartCancelledBackgroundWork,
          );
          yield* sql`
            UPDATE orchestration_v2_projection_runs
            SET payload_json = json_set(
              payload_json,
              '$.restartCancelledBackgroundWork',
              json(${workJson})
            )
            WHERE run_id = ${event.payload.runId} AND thread_id = ${event.threadId}
          `;
          break;
        }
        case "run-attempt.created":
        case "run-attempt.updated": {
          const payloadJson = yield* encodeRunAttemptPayload(event.payload);
          yield* sql`
            INSERT INTO orchestration_v2_projection_run_attempts (
              attempt_id,
              thread_id,
              run_id,
              attempt_ordinal,
              root_node_id,
              provider,
              provider_instance_id,
              provider_thread_id,
              provider_turn_id,
              status,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.threadId},
              ${event.payload.runId},
              ${event.payload.attemptOrdinal},
              ${event.payload.rootNodeId},
              ${event.payload.providerInstanceId},
              ${event.payload.providerInstanceId},
              ${event.payload.providerThreadId},
              ${event.payload.providerTurnId},
              ${event.payload.status},
              ${payloadJson}
            )
            ON CONFLICT(attempt_id)
            DO UPDATE SET
              thread_id = excluded.thread_id,
              run_id = excluded.run_id,
              attempt_ordinal = excluded.attempt_ordinal,
              root_node_id = excluded.root_node_id,
              provider = excluded.provider,
              provider_instance_id = excluded.provider_instance_id,
              provider_thread_id = excluded.provider_thread_id,
              provider_turn_id = excluded.provider_turn_id,
              status = excluded.status,
              payload_json = excluded.payload_json
          `;
          break;
        }
        case "node.updated": {
          const payloadJson = yield* encodeNodePayload(event.payload);
          const payload = parseEncodedPayload(payloadJson);
          yield* sql`
            INSERT INTO orchestration_v2_projection_nodes (
              node_id,
              thread_id,
              run_id,
              parent_node_id,
              root_node_id,
              kind,
              status,
              provider_thread_id,
              provider_turn_id,
              runtime_request_id,
              checkpoint_scope_id,
              started_at,
              completed_at,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.payload.threadId},
              ${event.payload.runId},
              ${event.payload.parentNodeId},
              ${event.payload.rootNodeId},
              ${event.payload.kind},
              ${event.payload.status},
              ${event.payload.providerThreadId},
              ${event.payload.providerTurnId},
              ${event.payload.runtimeRequestId},
              ${event.payload.checkpointScopeId},
              ${nullableStringField(payload, "startedAt")},
              ${nullableStringField(payload, "completedAt")},
              ${payloadJson}
            )
            ON CONFLICT(node_id)
            DO UPDATE SET
              thread_id = excluded.thread_id,
              run_id = excluded.run_id,
              parent_node_id = excluded.parent_node_id,
              root_node_id = excluded.root_node_id,
              kind = excluded.kind,
              status = excluded.status,
              provider_thread_id = excluded.provider_thread_id,
              provider_turn_id = excluded.provider_turn_id,
              runtime_request_id = excluded.runtime_request_id,
              checkpoint_scope_id = excluded.checkpoint_scope_id,
              started_at = excluded.started_at,
              completed_at = excluded.completed_at,
              payload_json = excluded.payload_json
          `;
          break;
        }
        case "subagent.updated": {
          const payloadJson = yield* encodeSubagentPayload(event.payload);
          const payload = parseEncodedPayload(payloadJson);
          yield* sql`
            INSERT INTO orchestration_v2_projection_subagents (
              subagent_id,
              thread_id,
              run_id,
              parent_node_id,
              provider,
              driver,
              provider_instance_id,
              provider_thread_id,
              child_thread_id,
              origin,
              status,
              started_at,
              completed_at,
              updated_at,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.payload.threadId},
              ${event.payload.runId},
              ${event.payload.parentNodeId},
              ${event.payload.providerInstanceId},
              ${event.payload.driver},
              ${event.payload.providerInstanceId},
              ${event.payload.providerThreadId},
              ${event.payload.childThreadId},
              ${event.payload.origin},
              ${event.payload.status},
              ${nullableStringField(payload, "startedAt")},
              ${nullableStringField(payload, "completedAt")},
              ${stringField(payload, "updatedAt")},
              ${payloadJson}
            )
            ON CONFLICT(subagent_id)
            DO UPDATE SET
              thread_id = excluded.thread_id,
              run_id = excluded.run_id,
              parent_node_id = excluded.parent_node_id,
              provider = excluded.provider,
              driver = excluded.driver,
              provider_instance_id = excluded.provider_instance_id,
              provider_thread_id = excluded.provider_thread_id,
              child_thread_id = excluded.child_thread_id,
              origin = excluded.origin,
              status = excluded.status,
              started_at = excluded.started_at,
              completed_at = excluded.completed_at,
              updated_at = excluded.updated_at,
              payload_json = CASE
                WHEN json_type(excluded.payload_json, '$.completionDelivery') IS NULL
                  AND json_type(orchestration_v2_projection_subagents.payload_json, '$.completionDelivery') IS NOT NULL
                THEN json_set(
                  excluded.payload_json,
                  '$.completionDelivery',
                  json_extract(
                    orchestration_v2_projection_subagents.payload_json,
                    '$.completionDelivery'
                  )
                )
                ELSE excluded.payload_json
              END
          `;
          break;
        }
        case "provider-session.attached":
        case "provider-session.updated": {
          const payloadJson = yield* encodeProviderSessionPayload(event.payload);
          const payload = parseEncodedPayload(payloadJson);
          yield* sql`
            INSERT INTO orchestration_v2_projection_provider_sessions (
              provider_session_id,
              thread_id,
              provider,
              driver,
              provider_instance_id,
              status,
              model,
              updated_at,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.threadId},
              ${event.payload.providerInstanceId},
              ${event.payload.driver},
              ${event.payload.providerInstanceId},
              ${event.payload.status},
              ${event.payload.model},
              ${stringField(payload, "updatedAt")},
              ${payloadJson}
            )
            ON CONFLICT(provider_session_id)
            DO UPDATE SET
              thread_id = excluded.thread_id,
              provider = excluded.provider,
              driver = excluded.driver,
              provider_instance_id = excluded.provider_instance_id,
              status = excluded.status,
              model = excluded.model,
              updated_at = excluded.updated_at,
              payload_json = excluded.payload_json
          `;
          if (event.type === "provider-session.attached") {
            yield* sql`
              INSERT OR IGNORE INTO orchestration_v2_projection_provider_session_bindings (
                provider_session_id,
                thread_id
              )
              VALUES (${event.payload.id}, ${event.threadId})
            `;
          }
          break;
        }
        case "provider-session.detached": {
          yield* sql`
            DELETE FROM orchestration_v2_projection_provider_session_bindings
            WHERE provider_session_id = ${event.payload.providerSessionId}
              AND thread_id = ${event.threadId}
          `;
          break;
        }
        case "provider-thread.updated": {
          const payloadJson = yield* encodeProviderThreadPayload(event.payload);
          const payload = parseEncodedPayload(payloadJson);
          yield* sql`
            INSERT INTO orchestration_v2_projection_provider_threads (
              provider_thread_id,
              thread_id,
              owner_node_id,
              provider,
              driver,
              provider_instance_id,
              provider_session_id,
              status,
              first_run_ordinal,
              last_run_ordinal,
              updated_at,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.payload.appThreadId},
              ${event.payload.ownerNodeId},
              ${event.payload.providerInstanceId},
              ${event.payload.driver},
              ${event.payload.providerInstanceId},
              ${event.payload.providerSessionId},
              ${event.payload.status},
              ${event.payload.firstRunOrdinal},
              ${event.payload.lastRunOrdinal},
              ${stringField(payload, "updatedAt")},
              ${payloadJson}
            )
            ON CONFLICT(provider_thread_id)
            DO UPDATE SET
              thread_id = excluded.thread_id,
              owner_node_id = excluded.owner_node_id,
              provider = excluded.provider,
              driver = excluded.driver,
              provider_instance_id = excluded.provider_instance_id,
              provider_session_id = excluded.provider_session_id,
              status = excluded.status,
              first_run_ordinal = excluded.first_run_ordinal,
              last_run_ordinal = excluded.last_run_ordinal,
              updated_at = excluded.updated_at,
              payload_json = excluded.payload_json
          `;
          if (
            event.payload.appThreadId !== null &&
            !isQueuedProviderThreadPlaceholder(event.payload)
          ) {
            const threadRows = yield* sql<PayloadRow>`
              SELECT payload_json
              FROM orchestration_v2_projection_threads
              WHERE thread_id = ${event.payload.appThreadId}
              LIMIT 1
            `;
            const threadRow = threadRows[0];
            if (threadRow !== undefined) {
              const thread = yield* decodeThreadPayload(threadRow.payload_json);
              const updatedThread = {
                ...thread,
                activeProviderThreadId: event.payload.id,
                updatedAt: event.payload.updatedAt,
              };
              const updatedThreadPayloadJson = yield* encodeThreadPayload(updatedThread);
              yield* sql`
                UPDATE orchestration_v2_projection_threads
                SET
                  active_provider_thread_id = ${event.payload.id},
                  updated_at = ${stringField(parseEncodedPayload(updatedThreadPayloadJson), "updatedAt")},
                  payload_json = ${updatedThreadPayloadJson}
                WHERE thread_id = ${event.payload.appThreadId}
              `;
            }
          }
          break;
        }
        case "provider-turn.updated": {
          const existingRows =
            event.payload.tokenUsage === undefined
              ? yield* sql<PayloadRow>`
                  SELECT payload_json
                  FROM orchestration_v2_projection_provider_turns
                  WHERE provider_turn_id = ${event.payload.id}
                  LIMIT 1
                `
              : [];
          const existing = existingRows[0];
          const providerTurn =
            existing === undefined
              ? event.payload
              : upsertProviderTurn(
                  [yield* decodeProviderTurnPayload(existing.payload_json)],
                  event.payload,
                )[0]!;
          const payloadJson = yield* encodeProviderTurnPayload(providerTurn);
          const payload = parseEncodedPayload(payloadJson);
          yield* sql`
            INSERT INTO orchestration_v2_projection_provider_turns (
              provider_turn_id,
              thread_id,
              provider_thread_id,
              node_id,
              run_attempt_id,
              ordinal,
              status,
              started_at,
              completed_at,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.threadId},
              ${providerTurn.providerThreadId},
              ${providerTurn.nodeId},
              ${providerTurn.runAttemptId},
              ${providerTurn.ordinal},
              ${providerTurn.status},
              ${nullableStringField(payload, "startedAt")},
              ${nullableStringField(payload, "completedAt")},
              ${payloadJson}
            )
            ON CONFLICT(provider_turn_id)
            DO UPDATE SET
              thread_id = excluded.thread_id,
              provider_thread_id = excluded.provider_thread_id,
              node_id = excluded.node_id,
              run_attempt_id = excluded.run_attempt_id,
              ordinal = excluded.ordinal,
              status = excluded.status,
              started_at = excluded.started_at,
              completed_at = excluded.completed_at,
              payload_json = excluded.payload_json
          `;
          break;
        }
        case "runtime-request.updated": {
          const payloadJson = yield* encodeRuntimeRequestPayload(event.payload);
          const payload = parseEncodedPayload(payloadJson);
          yield* sql`
            INSERT INTO orchestration_v2_projection_runtime_requests (
              runtime_request_id,
              thread_id,
              node_id,
              provider_turn_id,
              kind,
              status,
              created_at,
              resolved_at,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.threadId},
              ${event.payload.nodeId},
              ${event.payload.providerTurnId},
              ${event.payload.kind},
              ${event.payload.status},
              ${stringField(payload, "createdAt")},
              ${nullableStringField(payload, "resolvedAt")},
              ${payloadJson}
            )
            ON CONFLICT(runtime_request_id)
            DO UPDATE SET
              thread_id = excluded.thread_id,
              node_id = excluded.node_id,
              provider_turn_id = excluded.provider_turn_id,
              kind = excluded.kind,
              status = excluded.status,
              created_at = excluded.created_at,
              resolved_at = excluded.resolved_at,
              payload_json = excluded.payload_json
          `;
          break;
        }
        case "message.updated": {
          const payloadJson = yield* encodeMessagePayload(event.payload);
          const createdAt = DateTime.formatIso(event.payload.createdAt);
          const updatedAt = DateTime.formatIso(event.payload.updatedAt);
          yield* sql`
            INSERT INTO orchestration_v2_projection_messages (
              message_id,
              thread_id,
              run_id,
              node_id,
              role,
              streaming,
              created_at,
              updated_at,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.payload.threadId},
              ${event.payload.runId},
              ${event.payload.nodeId},
              ${event.payload.role},
              ${booleanInt(event.payload.streaming)},
              ${createdAt},
              ${updatedAt},
              ${payloadJson}
            )
            ON CONFLICT(message_id)
            DO UPDATE SET
              thread_id = excluded.thread_id,
              run_id = excluded.run_id,
              node_id = excluded.node_id,
              role = excluded.role,
              streaming = excluded.streaming,
              created_at = excluded.created_at,
              updated_at = excluded.updated_at,
              payload_json = excluded.payload_json
          `;
          break;
        }
        case "plan.updated": {
          const payloadJson = yield* encodePlanPayload(event.payload);
          yield* sql`
            INSERT INTO orchestration_v2_projection_plans (
              plan_id,
              thread_id,
              run_id,
              node_id,
              kind,
              status,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.payload.threadId},
              ${event.payload.runId},
              ${event.payload.nodeId},
              ${event.payload.kind},
              ${event.payload.status},
              ${payloadJson}
            )
            ON CONFLICT(plan_id)
            DO UPDATE SET
              thread_id = excluded.thread_id,
              run_id = excluded.run_id,
              node_id = excluded.node_id,
              kind = excluded.kind,
              status = excluded.status,
              payload_json = excluded.payload_json
          `;
          break;
        }
        case "turn-item.updated": {
          const payloadJson = yield* encodeTurnItemPayload(event.payload);
          const updatedAt = DateTime.formatIso(event.payload.updatedAt);
          yield* sql`
            INSERT INTO orchestration_v2_projection_turn_items (
              turn_item_id,
              thread_id,
              run_id,
              node_id,
              provider_thread_id,
              provider_turn_id,
              parent_item_id,
              ordinal,
              type,
              status,
              updated_at,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.payload.threadId},
              ${event.payload.runId},
              ${event.payload.nodeId},
              ${event.payload.providerThreadId},
              ${event.payload.providerTurnId},
              ${event.payload.parentItemId},
              ${event.payload.ordinal},
              ${event.payload.type},
              ${event.payload.status},
              ${updatedAt},
              ${payloadJson}
            )
            ON CONFLICT(turn_item_id)
            DO UPDATE SET
              thread_id = excluded.thread_id,
              run_id = excluded.run_id,
              node_id = excluded.node_id,
              provider_thread_id = excluded.provider_thread_id,
              provider_turn_id = excluded.provider_turn_id,
              parent_item_id = excluded.parent_item_id,
              ordinal = excluded.ordinal,
              type = excluded.type,
              status = excluded.status,
              updated_at = excluded.updated_at,
              payload_json = excluded.payload_json
          `;
          const item = event.payload;
          const observation = item.attemptFailureSource && nativeAttemptObservation(item, DateTime.formatIso(event.occurredAt));
          if (item.runId !== null && observation) {
            yield* sql`
              INSERT INTO orchestration_v2_native_attempt_receipts
                (thread_id, run_id, item_id, ordinal, source, action, tool, observed_at, exit_code)
              VALUES (${item.threadId}, ${item.runId}, ${item.id}, ${item.ordinal}, ${observation.source},
                ${observation.action}, ${observation.tool ?? null}, ${observation.observedAt},
                ${observation.exitCode ?? null})
              ON CONFLICT(thread_id, run_id, item_id) DO NOTHING
            `;
          }
          break;
        }
        case "checkpoint-scope.created": {
          const payloadJson = yield* encodeCheckpointScopePayload(event.payload);
          const payload = parseEncodedPayload(payloadJson);
          yield* sql`
            INSERT INTO orchestration_v2_projection_checkpoint_scopes (
              scope_id,
              thread_id,
              run_id,
              node_id,
              parent_scope_id,
              provider_thread_id,
              kind,
              ordinal_within_parent,
              advances_app_run_count,
              created_at,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.payload.threadId},
              ${event.payload.runId},
              ${event.payload.nodeId},
              ${event.payload.parentScopeId},
              ${event.payload.providerThreadId},
              ${event.payload.kind},
              ${event.payload.ordinalWithinParent},
              ${booleanInt(event.payload.advancesAppRunCount)},
              ${stringField(payload, "createdAt")},
              ${payloadJson}
            )
            ON CONFLICT(scope_id)
            DO UPDATE SET
              thread_id = excluded.thread_id,
              run_id = excluded.run_id,
              node_id = excluded.node_id,
              parent_scope_id = excluded.parent_scope_id,
              provider_thread_id = excluded.provider_thread_id,
              kind = excluded.kind,
              ordinal_within_parent = excluded.ordinal_within_parent,
              advances_app_run_count = excluded.advances_app_run_count,
              created_at = excluded.created_at,
              payload_json = excluded.payload_json
          `;
          break;
        }
        case "checkpoint.captured": {
          const payloadJson = yield* encodeCheckpointPayload(event.payload);
          const payload = parseEncodedPayload(payloadJson);
          yield* sql`
            INSERT INTO orchestration_v2_projection_checkpoints (
              checkpoint_id,
              thread_id,
              scope_id,
              run_id,
              node_id,
              parent_checkpoint_id,
              ordinal_within_scope,
              app_run_ordinal,
              status,
              captured_at,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.payload.threadId},
              ${event.payload.scopeId},
              ${event.payload.runId},
              ${event.payload.nodeId},
              ${event.payload.parentCheckpointId},
              ${event.payload.ordinalWithinScope},
              ${event.payload.appRunOrdinal},
              ${event.payload.status},
              ${stringField(payload, "capturedAt")},
              ${payloadJson}
            )
            ON CONFLICT(checkpoint_id)
            DO UPDATE SET
              thread_id = excluded.thread_id,
              scope_id = excluded.scope_id,
              run_id = excluded.run_id,
              node_id = excluded.node_id,
              parent_checkpoint_id = excluded.parent_checkpoint_id,
              ordinal_within_scope = excluded.ordinal_within_scope,
              app_run_ordinal = excluded.app_run_ordinal,
              status = excluded.status,
              captured_at = excluded.captured_at,
              payload_json = excluded.payload_json
          `;
          break;
        }
        case "checkpoint.rollback-requested":
          break;
        case "context-handoff.updated": {
          const payloadJson = yield* encodeContextHandoffPayload(event.payload);
          const payload = parseEncodedPayload(payloadJson);
          yield* sql`
            INSERT INTO orchestration_v2_projection_context_handoffs (
              context_handoff_id,
              thread_id,
              target_run_id,
              to_provider_thread_id,
              strategy,
              status,
              updated_at,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.payload.threadId},
              ${event.payload.targetRunId},
              ${event.payload.toProviderThreadId},
              ${event.payload.strategy},
              ${event.payload.status},
              ${stringField(payload, "updatedAt")},
              ${payloadJson}
            )
            ON CONFLICT(context_handoff_id)
            DO UPDATE SET
              thread_id = excluded.thread_id,
              target_run_id = excluded.target_run_id,
              to_provider_thread_id = excluded.to_provider_thread_id,
              strategy = excluded.strategy,
              status = excluded.status,
              updated_at = excluded.updated_at,
              payload_json = excluded.payload_json
          `;
          break;
        }
        case "context-transfer.created":
        case "context-transfer.updated": {
          const payloadJson = yield* encodeContextTransferPayload(event.payload);
          const payload = parseEncodedPayload(payloadJson);
          yield* sql`
            INSERT INTO orchestration_v2_projection_context_transfers (
              context_transfer_id,
              source_thread_id,
              target_thread_id,
              target_run_id,
              type,
              status,
              source_provider,
              target_provider,
              source_provider_instance_id,
              target_provider_instance_id,
              updated_at,
              payload_json
            )
            VALUES (
              ${event.payload.id},
              ${event.payload.sourceThreadId},
              ${event.payload.targetThreadId},
              ${event.payload.targetRunId},
              ${event.payload.type},
              ${event.payload.status},
              ${event.payload.sourceProviderInstanceId},
              ${event.payload.targetProviderInstanceId},
              ${event.payload.sourceProviderInstanceId},
              ${event.payload.targetProviderInstanceId},
              ${stringField(payload, "updatedAt")},
              ${payloadJson}
            )
            ON CONFLICT(context_transfer_id)
            DO UPDATE SET
              source_thread_id = excluded.source_thread_id,
              target_thread_id = excluded.target_thread_id,
              target_run_id = excluded.target_run_id,
              type = excluded.type,
              status = excluded.status,
              source_provider = excluded.source_provider,
              target_provider = excluded.target_provider,
              source_provider_instance_id = excluded.source_provider_instance_id,
              target_provider_instance_id = excluded.target_provider_instance_id,
              updated_at = excluded.updated_at,
              payload_json = excluded.payload_json
          `;
          break;
        }
      }

      if (
        event.type !== "thread.created" &&
        event.type !== "thread.archived" &&
        event.type !== "thread.unarchived" &&
        event.type !== "thread.deleted" &&
        event.type !== "thread.settled" &&
        event.type !== "thread.unsettled" &&
        event.type !== "thread.snoozed" &&
        event.type !== "thread.unsnoozed" &&
        event.type !== "thread.auto-settle-set" &&
        event.type !== "thread.pinned" &&
        event.type !== "thread.unpinned" &&
        event.type !== "thread.pin-reordered" &&
        event.type !== "thread.visited" &&
        event.type !== "thread.marked-unread" &&
        event.type !== "thread.metadata-updated" &&
        event.type !== "thread.runtime-mode-updated" &&
        event.type !== "thread.interaction-mode-updated" &&
        event.type !== "thread.model-selection-updated" &&
        event.type !== "thread.provider-switched"
      ) {
        const updatedAt = yield* encodeThreadUpdatedAt(event.occurredAt);
        yield* sql`
          UPDATE orchestration_v2_projection_threads
          SET
            updated_at = ${updatedAt},
            payload_json = json_set(payload_json, '$.updatedAt', ${updatedAt})
          WHERE thread_id = ${event.threadId}
        `;
      }
      noteProjectConversationEvent(event);
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProjectionStoreApplyEventError({
            eventType: event.type,
            cause,
          }),
      ),
    );

  /**
   * Adapted from T3 Code (MIT): the runs whose records a command dispatch reads. Uses existing
   * indexed lookups so long threads stay bounded whether or not they were recently compacted.
   */
  const runIdsSinceLastCompaction = (
    threadId: ThreadId,
    keep: NonNullable<ProjectionRecordFilter["sinceLastCompaction"]>,
  ) =>
    Effect.gen(function* () {
      const recent = yield* sql<{ readonly run_id: RunId }>`
        SELECT run_id
        FROM orchestration_v2_projection_runs
          INDEXED BY orchestration_v2_projection_runs_recovery_idx
        WHERE thread_id = ${threadId}
          AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
        UNION
        SELECT run_id FROM (
          SELECT run_id
          FROM orchestration_v2_projection_runs
            INDEXED BY orchestration_v2_projection_runs_thread_ordinal_idx
          WHERE thread_id = ${threadId}
          ORDER BY ordinal DESC
          LIMIT 2
        )
        UNION
        SELECT run_id FROM (
          SELECT run_id
          FROM orchestration_v2_projection_runs
          WHERE thread_id = ${threadId}
            AND status <> 'queued'
            AND NOT (status = 'cancelled' AND json_extract(payload_json, '$.startedAt') IS NULL)
          ORDER BY completed_at IS NULL DESC, completed_at DESC, ordinal DESC, run_id DESC
          LIMIT 1
        )
        UNION
        SELECT run_id FROM (
          SELECT run_id
          FROM orchestration_v2_projection_runs
            INDEXED BY orchestration_v2_projection_runs_thread_status_ordinal_idx
          WHERE thread_id = ${threadId} AND status = 'completed'
          ORDER BY ordinal DESC
          LIMIT 1
        )
        UNION
        SELECT run_id FROM (
          SELECT run_id
          FROM orchestration_v2_projection_runs
            INDEXED BY orchestration_v2_projection_runs_thread_ordinal_idx
          WHERE thread_id = ${threadId} AND status IN ('completed', 'failed', 'interrupted')
          ORDER BY ordinal DESC
          LIMIT 1
        )
        UNION
        SELECT message.run_id
        FROM orchestration_v2_projection_messages AS message
        WHERE message.message_id = ${keep.keepMessageId ?? null}
          AND message.thread_id = ${threadId} AND message.run_id IS NOT NULL
      `;
      return recent.length === 0 && keep.keepRunIds.length === 0
        ? null
        : encodeIdList([...new Set([...recent.map((row) => row.run_id), ...keep.keepRunIds])]);
    });

  // Adapted from T3 Code (MIT), aee6cf558d. Find the requested rows before
  // sorting so a lookup for a particular run doesn't walk the thread's timeline.
  const projectionRunScope = (
    collection: "messages" | "turn_items",
    threadId: ThreadId,
    runIds: ReadonlyArray<RunId | null> | undefined,
  ) => {
    if (runIds === undefined) return sql`thread_id = ${threadId}`;
    const ids = runIds.filter((id): id is RunId => id !== null);
    const includeRunless = runIds.includes(null);
    if (ids.length === 0 && !includeRunless) return sql`0`;
    // Detached replies are read newest-first with a limit. Preserve the
    // chronological index scan so that it can stop once the limit is met.
    if (collection === "messages" && ids.length === 0)
      return sql`thread_id = ${threadId} AND run_id IS NULL`;

    const table = sql.literal(`orchestration_v2_projection_${collection}`);
    const index = sql.literal(
      collection === "turn_items"
        ? "orchestration_v2_projection_turn_items_thread_run_idx"
        : "orchestration_v2_projection_messages_run_idx",
    );
    const byRun = sql`SELECT rowid FROM ${table} INDEXED BY ${index}
      WHERE thread_id = ${threadId} AND run_id IN (SELECT value FROM json_each(${encodeIdList(ids)}))`;
    const runless = sql`SELECT rowid FROM ${table} WHERE thread_id = ${threadId} AND run_id IS NULL`;
    return sql`rowid IN (${
      ids.length === 0 ? runless : includeRunless ? sql`${byRun} UNION ALL ${runless}` : byRun
    })`;
  };

  const readCanonicalProjection = (
    threadId: ThreadId,
    window?: {
      readonly rowLimit: number;
      readonly userTurnLimit?: number | undefined;
      readonly anchorItemId?: TurnItemId | undefined;
      readonly requiredRunId?: RunId | undefined;
      readonly suppressLocal?: boolean | undefined;
    },
    fields?: ReadonlyArray<ProjectionRecordField>,
    filter?: ProjectionRecordFilter,
  ) =>
    Effect.gen(function* () {
      const threadRows = yield* sql<PayloadRow>`
        SELECT payload_json
        FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId}
        LIMIT 1
      `;
      const threadRow = threadRows[0];
      if (!threadRow) {
        return yield* new ProjectionStoreThreadNotFoundError({ threadId });
      }
      const recentRunIds =
        window === undefined && filter?.sinceLastCompaction !== undefined
          ? yield* runIdsSinceLastCompaction(threadId, filter.sinceLastCompaction)
          : null;
      const inRecentRuns = (column: string) =>
        recentRunIds === null
          ? sql``
          : sql`AND ${sql.literal(column)} IN (SELECT value FROM json_each(${recentRunIds}))`;
      // Without the hint SQLite reads every row of the thread to find the recent runs' rows.
      const recentRunIndex = (index: string) =>
        recentRunIds === null
          ? sql``
          : sql`INDEXED BY ${sql.literal(`orchestration_v2_projection_${index}`)}`;
      const turnItemRunIds =
        filter?.turnItemRunId === undefined
          ? filter?.turnItemRunIds
          : filter.turnItemRunIds === undefined || filter.turnItemRunIds.includes(filter.turnItemRunId)
            ? [filter.turnItemRunId]
            : [];

      const narrowCommandTurnItems =
        window === undefined &&
        recentRunIds !== null &&
        turnItemRunIds === undefined &&
        filter?.turnItemStatuses === undefined &&
        filter?.turnItemTypes !== undefined &&
        filter.turnItemTypes.length === 2 &&
        filter.turnItemTypes.includes("user_message") &&
        filter.turnItemTypes.includes("error");

      const controlTurnItemTypes = new Set<OrchestrationV2TurnItem["type"]>([
        "user_input_request",
        "approval_request",
        "secret_request",
        "run_interrupt_request",
        "error",
        "subagent",
      ]);
      const onlyControlTurnItemTypes =
        filter?.turnItemTypes !== undefined &&
        filter.turnItemTypes.length > 0 &&
        filter.turnItemTypes.every((type) => controlTurnItemTypes.has(type));

      const boundedTurnItemRows =
        (fields !== undefined && !fields.includes("turnItems")) ||
        (window === undefined && filter?.turnItemTypes?.length === 0)
          ? []
          : narrowCommandTurnItems
            ? yield* sql<PayloadRow>`
              SELECT payload_json FROM (
                SELECT payload_json, ordinal, turn_item_id
                FROM orchestration_v2_projection_turn_items
                  INDEXED BY orchestration_v2_projection_turn_items_failed_error_idx
                WHERE thread_id = ${threadId} AND type = 'error' AND status = 'failed'
                UNION ALL
                SELECT payload_json, ordinal, turn_item_id
                FROM orchestration_v2_projection_turn_items
                  INDEXED BY orchestration_v2_projection_turn_items_thread_run_idx
                WHERE thread_id = ${threadId} AND type = 'user_message'
                  AND run_id IN (SELECT value FROM json_each(${recentRunIds}))
              )
              ORDER BY ordinal ASC, turn_item_id ASC
            `
          : window === undefined
            ? yield* sql<PayloadRow>`
              SELECT payload_json
              FROM orchestration_v2_projection_turn_items
              WHERE ${projectionRunScope("turn_items", threadId, turnItemRunIds)}
                ${
                  onlyControlTurnItemTypes
                    ? sql`AND type IN ('user_input_request', 'approval_request', 'secret_request', 'run_interrupt_request', 'error', 'subagent')`
                    : sql``
                }
                ${filter?.turnItemTypes === undefined ? sql`` : sql`AND type IN (SELECT value FROM json_each(${encodeIdList(filter.turnItemTypes)}))`}
                ${filter?.turnItemStatuses === undefined ? sql`` : sql`AND status IN (SELECT value FROM json_each(${encodeIdList(filter.turnItemStatuses)}))`}
              ORDER BY ordinal ASC, turn_item_id ASC
            `
            : yield* sql<PayloadRow>`
              WITH eligible AS NOT MATERIALIZED (
                SELECT item.rowid AS item_rowid, item.payload_json, item.ordinal, item.turn_item_id,
                  item.run_id, item.node_id, item.type
                FROM orchestration_v2_projection_turn_items AS item
                LEFT JOIN orchestration_v2_projection_runs AS run
                  ON run.run_id = item.run_id
                WHERE item.thread_id = ${threadId}
                  AND item.ordinal <= COALESCE(
                    (
                      SELECT ordinal
                      FROM orchestration_v2_projection_turn_items
                      WHERE thread_id = ${threadId}
                        AND turn_item_id = ${window.anchorItemId ?? null}
                      LIMIT 1
                    ),
                    9223372036854775807
                  )
                  AND (
                    ${window.requiredRunId ?? null} IS NOT NULL
                    OR (
                      (run.status IS NULL OR run.status <> 'rolled_back')
                      AND NOT (
                        item.type = 'user_message'
                        AND json_extract(item.payload_json, '$.inputIntent') = 'queued_turn'
                        AND run.status IS 'cancelled'
                      )
                    )
                  )
                  AND (
                    ${window.requiredRunId ?? null} IS NULL
                    OR (
                      item.run_id IS NULL
                      AND EXISTS (
                        SELECT 1
                        FROM orchestration_v2_projection_threads AS source_thread
                        WHERE source_thread.thread_id = item.thread_id
                          AND json_extract(source_thread.payload_json, '$.historyOrigin') = 'v1_import'
                      )
                    )
                    OR run.ordinal <= (
                      SELECT required_run.ordinal
                      FROM orchestration_v2_projection_runs AS required_run
                      WHERE required_run.thread_id = item.thread_id
                        AND required_run.run_id = ${window.requiredRunId ?? null}
                      LIMIT 1
                    )
                  )
                  AND NOT (
                    item.type = 'run_interrupt_result'
                    AND EXISTS (
                      SELECT 1
                      FROM orchestration_v2_projection_run_attempts AS attempt
                      WHERE attempt.run_id = item.run_id
                        AND attempt.root_node_id = item.node_id
                        AND attempt.status = 'superseded'
                    )
                    AND NOT EXISTS (
                      SELECT 1
                      FROM orchestration_v2_projection_turn_items AS request
                      WHERE request.thread_id = item.thread_id
                        AND request.run_id = item.run_id
                        AND request.type = 'run_interrupt_request'
                    )
                  )
              ), run_starts AS (
                -- A wake (PR watch, task completion) starts its run with a
                -- notification instead of a user message. Read the first
                -- input of each run, newest run first, and add the
                -- notifications to the user-message turn starts. A run
                -- without an eligible first input (queued, rolled back) is
                -- skipped, so it cannot hide older turns. CROSS JOIN keeps
                -- the runs as the outer loop, and each probe reads only the
                -- first rows of a run.
                SELECT start.ordinal, start.type
                FROM orchestration_v2_projection_runs AS recent_run
                CROSS JOIN eligible AS start ON start.item_rowid = (
                  SELECT first_input.rowid
                  FROM orchestration_v2_projection_turn_items AS first_input
                  WHERE first_input.run_id = recent_run.run_id
                    AND first_input.type IN ('user_message', 'notification')
                  ORDER BY first_input.ordinal
                  LIMIT 1
                )
                WHERE recent_run.thread_id = ${threadId}
                  AND recent_run.ordinal <= COALESCE(
                    (
                      SELECT anchor_run.ordinal
                      FROM orchestration_v2_projection_turn_items AS anchor_item
                      JOIN orchestration_v2_projection_runs AS anchor_run
                        ON anchor_run.run_id = anchor_item.run_id
                      WHERE anchor_item.thread_id = ${threadId}
                        AND anchor_item.turn_item_id = ${window.anchorItemId ?? null}
                      LIMIT 1
                    ),
                    9223372036854775807
                  )
                  AND ${window.userTurnLimit ?? null} IS NOT NULL
                ORDER BY recent_run.ordinal DESC
                LIMIT ${THREAD_HISTORY_MAX_RAW_TURNS + 2}
              ), turn_anchors AS (
                SELECT ordinal, payload_json
                FROM (
                  SELECT ordinal, payload_json
                  FROM eligible
                  WHERE type = 'user_message'
                    AND json_extract(payload_json, '$.inputIntent') IN ('turn_start', 'queued_turn')
                    AND ${window.userTurnLimit ?? null} IS NOT NULL
                  ORDER BY ordinal DESC
                  LIMIT ${THREAD_HISTORY_MAX_RAW_TURNS + 2}
                )
                UNION ALL
                SELECT ordinal, NULL FROM run_starts WHERE type = 'notification'
                ORDER BY ordinal DESC
                LIMIT ${THREAD_HISTORY_MAX_RAW_TURNS + 2}
              ), user_anchors AS (
                SELECT ordinal
                FROM turn_anchors
                WHERE json_extract(payload_json, '$.createdBy') = 'user'
                ORDER BY ordinal DESC
                LIMIT ${(window.userTurnLimit ?? 0) + 2}
              ), boundary AS (
                SELECT CASE
                  WHEN COUNT(*) >= ${(window.userTurnLimit ?? 0) + 2} THEN MIN(ordinal)
                  WHEN (SELECT COUNT(*) FROM turn_anchors) >= ${THREAD_HISTORY_MAX_RAW_TURNS + 2}
                    THEN (SELECT MIN(ordinal) FROM turn_anchors)
                  ELSE 0
                END AS ordinal
                FROM user_anchors
              ), latest_user_turn AS (
                -- Mirrors selectOlderTimelinePage: whole turns while the
                -- newest user turn fits the turn row budget, otherwise the
                -- window pages from inside that turn with the row limit.
                SELECT COUNT(*) AS row_count
                FROM (
                  SELECT 1
                  FROM eligible
                  WHERE ordinal >= (SELECT MAX(ordinal) FROM user_anchors)
                  LIMIT ${THREAD_HISTORY_PAGE_POLICY.maxTurnItems + 1}
                )
              ), selected AS (
                -- Choose and sort rows by ID, then fetch payloads in that
                -- order. A turn window can hold megabytes of tool output, and
                -- carrying it through the union and sort cost about a second.
                SELECT item_rowid, ordinal, turn_item_id, run_id, type
                FROM eligible
                WHERE ordinal >= (SELECT ordinal FROM boundary)
                ORDER BY ordinal DESC, turn_item_id DESC
                LIMIT CASE
                  WHEN ${window.rowLimit} = 0 THEN 0
                  WHEN (SELECT row_count FROM latest_user_turn)
                    BETWEEN 1 AND ${THREAD_HISTORY_PAGE_POLICY.maxTurnItems}
                    THEN ${THREAD_HISTORY_TURN_SNAPSHOT_ROW_LIMIT}
                  ELSE ${window.rowLimit}
                END
              ), retained AS MATERIALIZED (
                SELECT item_rowid, ordinal, turn_item_id FROM selected
                UNION
                SELECT request.rowid AS item_rowid, request.ordinal, request.turn_item_id
                FROM orchestration_v2_projection_turn_items AS request
                WHERE request.run_id IN (
                    SELECT run_id FROM selected
                    WHERE type = 'run_interrupt_result' AND run_id IS NOT NULL
                  )
                  AND request.type = 'run_interrupt_request'
                UNION
                SELECT req_item.rowid AS item_rowid, req_item.ordinal, req_item.turn_item_id
                FROM orchestration_v2_projection_runtime_requests AS pending_req
                CROSS JOIN orchestration_v2_projection_turn_items AS req_item
                  ON req_item.node_id = pending_req.node_id
                WHERE pending_req.thread_id = ${threadId}
                  AND pending_req.status = 'pending'
                  AND req_item.thread_id = ${threadId}
                  AND req_item.type IN ('approval_request', 'user_input_request')
                  AND json_extract(req_item.payload_json, '$.requestId') = pending_req.runtime_request_id
                  AND ${window.rowLimit} > 0
                  AND ${window.anchorItemId ?? null} IS NULL
                  AND ${window.requiredRunId ?? null} IS NULL
                UNION
                SELECT latest.item_rowid, latest.ordinal, latest.turn_item_id
                FROM (
                  SELECT rowid AS item_rowid, ordinal, turn_item_id
                  FROM orchestration_v2_projection_turn_items
                  WHERE thread_id = ${threadId}
                    AND ${window.anchorItemId ?? null} IS NULL
                    AND ${window.requiredRunId ?? null} IS NULL
                  ORDER BY ordinal DESC, turn_item_id DESC
                  LIMIT 1
                ) AS latest
                ORDER BY ordinal ASC, turn_item_id ASC
              )
              -- CROSS JOIN keeps the sorted IDs as the outer loop, so SQLite
              -- skips sorting again once the payloads are attached. Carry the
              -- rowid through selection to avoid a second string-key index lookup.
              SELECT item.payload_json
              FROM retained
              CROSS JOIN orchestration_v2_projection_turn_items AS item
                ON item.rowid = retained.item_rowid
              ORDER BY retained.ordinal ASC, retained.turn_item_id ASC
            `;
      // Reuse the decoded items for cohort IDs and the resulting projection.
      // Parsing these rows separately duplicates every retained tool output.
      const turnItems = yield* decodeRows(decodeTurnItemPayload, threadId)(boundedTurnItemRows);
      const cohortJson = (field: string) => {
        const ids = new Set<string>();
        for (const payload of turnItems) {
          const value = nullableStringField(payload, field);
          if (value !== null) ids.add(value);
        }
        return JSON.stringify([...ids]);
      };
      const cohortRunIds = cohortJson("runId");
      const cohortNodeIds =
        window === undefined ||
        (fields !== undefined &&
          fields.every(
            (field) => field === "runs" || field === "attempts" || field === "turnItems",
          ))
          ? cohortJson("nodeId")
          : encodeIdList(
              (yield* sql<{ readonly node_id: string }>`
          WITH RECURSIVE retained(node_id) AS (
            SELECT value FROM json_each(${cohortJson("nodeId")})
            UNION
            SELECT node_id FROM orchestration_v2_projection_nodes
            WHERE thread_id = ${threadId} AND status IN ('pending','starting','running','waiting')
            UNION
            SELECT root_node_id FROM orchestration_v2_projection_run_attempts
            WHERE thread_id = ${threadId} AND (
              status IN ('pending','starting','running','waiting')
              OR run_id IN (SELECT value FROM json_each(${cohortRunIds}))
              OR run_id = ${window.requiredRunId ?? null})
            UNION
            SELECT json_extract(payload_json, '$.rootNodeId') FROM orchestration_v2_projection_runs
            WHERE thread_id = ${threadId} AND (
              status IN ('queued','preparing','starting','running','waiting')
              OR run_id IN (SELECT value FROM json_each(${cohortRunIds}))
              OR run_id = ${window.requiredRunId ?? null})
            UNION
            SELECT node_id FROM orchestration_v2_projection_runtime_requests
            WHERE thread_id = ${threadId} AND status IN ('pending','waiting')
            UNION
            SELECT parent_node_id FROM orchestration_v2_projection_subagents
            WHERE thread_id = ${threadId} AND status IN ('pending','starting','running','waiting')
            UNION
            SELECT node_id FROM orchestration_v2_projection_provider_turns
            WHERE thread_id = ${threadId} AND status IN ('starting','running','waiting')
            UNION
            SELECT parent.parent_node_id FROM orchestration_v2_projection_nodes AS parent
            INNER JOIN retained ON parent.node_id = retained.node_id
            WHERE parent.thread_id = ${threadId} AND parent.parent_node_id IS NOT NULL
          )
          -- Sort IDs before fetching bodies, so large payloads never enter
          -- SQLite's temporary sort. The node read restores this order by key.
          SELECT retained.node_id
          FROM retained
          LEFT JOIN orchestration_v2_projection_nodes AS node
            ON node.node_id = retained.node_id AND node.thread_id = ${threadId}
          WHERE retained.node_id IS NOT NULL
          ORDER BY COALESCE(node.started_at, ''), retained.node_id ASC
        `).map((row) => row.node_id),
            );
      const cohortProviderThreadIds = cohortJson("providerThreadId");
      const cohortProviderTurnIds = cohortJson("providerTurnId");
      const cohortMessageIds = cohortJson("messageId");
      const cohortPlanIds = cohortJson("planId");
      const cohortCheckpointIds = cohortJson("checkpointId");
      const cohortHandoffIds = cohortJson("contextHandoffId");

      const [
        thread,
        runRows,
        attemptRows,
        nodeRows,
        subagentRows,
        providerSessionRows,
        providerThreadRows,
        providerTurnRows,
        runtimeRequestRows,
        messageRows,
        planRows,
        checkpointScopeRows,
        checkpointRows,
        contextHandoffRows,
        contextTransferRows,
      ] = yield* Effect.all([
        decodeThreadPayload(threadRow.payload_json),
        fields !== undefined && !fields.includes("runs")
          ? Effect.succeed([])
          : window === undefined
            ? filter?.recentRunLimit !== undefined && filter?.runStatuses === undefined
              ? sql<PayloadRow>`
          SELECT payload_json
          FROM orchestration_v2_projection_runs
          WHERE thread_id = ${threadId}
            AND run_id IN (
              SELECT run_id
              FROM orchestration_v2_projection_runs
                INDEXED BY orchestration_v2_projection_runs_recovery_idx
              WHERE thread_id = ${threadId}
                AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
              UNION
              SELECT run_id FROM (
                SELECT run_id
                FROM orchestration_v2_projection_runs
                  INDEXED BY orchestration_v2_projection_runs_thread_ordinal_idx
                WHERE thread_id = ${threadId}
                ORDER BY ordinal DESC
                LIMIT ${Math.max(1, filter.recentRunLimit)}
              )
              ${
                filter.runIds?.length
                  ? sql`UNION SELECT value FROM json_each(${encodeIdList(filter.runIds)})`
                  : sql``
              }
            )
          ORDER BY ordinal ASC
        `
              : sql<PayloadRow>`
          SELECT payload_json
          FROM orchestration_v2_projection_runs
          WHERE thread_id = ${threadId}
            ${
              filter?.runIds !== undefined
                ? sql`AND run_id IN (SELECT value FROM json_each(${encodeIdList(filter.runIds)}))`
                : filter?.runStatuses === undefined && recentRunIds !== null
                  ? sql`AND run_id IN (SELECT value FROM json_each(${recentRunIds}))`
                  : sql``
            }
            ${filter?.deliveryRunsOnly ? sql`
              AND (json_type(payload_json, '$.delegatedCompletion.delivery') = 'object'
                OR json_extract(payload_json, '$.userMessageId') IN (
                  SELECT json_extract(owner.payload_json, '$.delegatedCompletion.delivery.messageId')
                  FROM orchestration_v2_projection_runs AS owner
                  WHERE owner.thread_id = ${threadId}
                    AND json_type(owner.payload_json, '$.delegatedCompletion.delivery') = 'object'
                ))
            ` : sql``}
            ${filter?.runStatuses === undefined
              ? sql`ORDER BY ordinal ASC`
              : sql`AND status IN (SELECT value FROM json_each(${encodeIdList(filter.runStatuses)})) ORDER BY +ordinal ASC`}
        `
            : sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_runs
          WHERE thread_id = ${threadId}
            AND (status IN ('queued','preparing','starting','running','waiting')
              OR run_id IN (SELECT value FROM json_each(${cohortRunIds}))
              OR run_id = ${window.requiredRunId ?? null})
          ORDER BY ordinal ASC
        `,
        fields !== undefined && !fields.includes("attempts")
          ? Effect.succeed([])
          : window === undefined
            ? sql<PayloadRow>`
          SELECT payload_json
          FROM orchestration_v2_projection_run_attempts
          WHERE thread_id = ${threadId}
            ${inRecentRuns("run_id")}
          ORDER BY run_id ASC, attempt_ordinal ASC
        `
            : sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_run_attempts
          WHERE thread_id = ${threadId}
            AND (status IN ('pending','starting','running','waiting')
              OR run_id IN (SELECT value FROM json_each(${cohortRunIds})))
          ORDER BY run_id ASC, attempt_ordinal ASC
        `,
        fields !== undefined && !fields.includes("nodes")
          ? Effect.succeed([])
          : window === undefined
            ? sql<PayloadRow>`
          SELECT payload_json
          FROM orchestration_v2_projection_nodes AS node ${recentRunIndex("nodes_thread_run_idx")}
          WHERE node.thread_id = ${threadId}
            ${inRecentRuns("node.run_id")}
            ${
              filter?.omitSettledLeafNodes === true
                ? sql`AND NOT (
                    node.kind IN ('tool_call', 'assistant_message', 'reasoning')
                    AND node.status IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
                    AND node.run_id IS NOT NULL
                    AND NOT EXISTS (
                      SELECT 1 FROM orchestration_v2_projection_runs AS run
                      WHERE run.run_id = node.run_id
                        AND run.status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
                    )
                  )`
                : sql``
            }
          ORDER BY COALESCE(node.started_at, ''), node.node_id ASC
            `
            : sql<PayloadRow & { readonly position: number }>`
          -- Keep retained IDs outermost so SQLite looks up each node by its
          -- primary key instead of scanning every historical node in the thread.
          SELECT node.payload_json, retained.key AS position
          FROM json_each(${cohortNodeIds}) AS retained
          CROSS JOIN orchestration_v2_projection_nodes AS node
            ON node.node_id = retained.value
          WHERE node.thread_id = ${threadId}
        `.pipe(
                Effect.map((rows) =>
                  rows.toSorted((left, right) => left.position - right.position),
                ),
              ),
        fields !== undefined && !fields.includes("subagents")
          ? Effect.succeed([])
          : filter?.subagentIds !== undefined && window === undefined
            ? sql<PayloadRow>`
          SELECT task.payload_json
          FROM json_each(${encodeIdList([...new Set(filter.subagentIds)])}) AS requested
          CROSS JOIN orchestration_v2_projection_subagents AS task
            ON task.subagent_id = requested.value
          WHERE task.thread_id = ${threadId}
          ORDER BY COALESCE(task.started_at, ''), task.subagent_id ASC
        `
          : window === undefined
            ? sql<PayloadRow>`
          SELECT payload_json
          FROM orchestration_v2_projection_subagents AS task
          WHERE task.thread_id = ${threadId}
            ${filter?.resultChildId === undefined ? sql`` : sql`AND task.child_thread_id = ${filter.resultChildId}`}
            ${
              filter?.omitSettledSubagents === true
                ? sql`AND NOT (
                    task.status IN ('completed', 'failed', 'cancelled', 'interrupted')
                    AND COALESCE(json_extract(task.payload_json, '$.completionDelivery.state'), '') IN ('acknowledged', 'delivered', 'disposed')
                    AND NOT EXISTS (
                      SELECT 1 FROM orchestration_v2_projection_runs AS run
                      WHERE run.run_id = task.run_id
                        AND run.status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
                    )
                  )`
                : sql``
            }
          ORDER BY COALESCE(task.started_at, ''), task.subagent_id ASC
        `
            : sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_subagents
          WHERE thread_id = ${threadId}
            ${filter?.subagentIds === undefined ? sql`` : sql`AND subagent_id IN (SELECT value FROM json_each(${encodeIdList(filter.subagentIds)}))`}
            AND (status IN ('pending','starting','running','waiting')
              OR run_id IN (SELECT value FROM json_each(${cohortRunIds}))
              OR parent_node_id IN (SELECT value FROM json_each(${cohortNodeIds})))
          ORDER BY COALESCE(started_at, ''), subagent_id ASC
        `,
        fields !== undefined && !fields.includes("providerSessions")
          ? Effect.succeed([])
          : window === undefined
            ? sql<PayloadRow>`
          SELECT sessions.payload_json
          FROM orchestration_v2_projection_provider_sessions AS sessions
          INNER JOIN orchestration_v2_projection_provider_session_bindings AS bindings
            ON bindings.provider_session_id = sessions.provider_session_id
          WHERE bindings.thread_id = ${threadId}
          ORDER BY sessions.updated_at ASC, sessions.provider_session_id ASC
        `
            : sql<PayloadRow>`
          SELECT DISTINCT sessions.payload_json
          FROM orchestration_v2_projection_provider_sessions AS sessions
          INNER JOIN orchestration_v2_projection_provider_session_bindings AS bindings
            ON bindings.provider_session_id = sessions.provider_session_id
          LEFT JOIN orchestration_v2_projection_provider_threads AS threads
            ON threads.provider_session_id = sessions.provider_session_id
          WHERE bindings.thread_id = ${threadId}
            AND (sessions.status IN ('starting','running','waiting')
              OR threads.provider_thread_id IN (SELECT value FROM json_each(${cohortProviderThreadIds})))
          ORDER BY sessions.updated_at ASC, sessions.provider_session_id ASC
        `,
        fields !== undefined && !fields.includes("providerThreads")
          ? Effect.succeed([])
          : window === undefined
            ? sql<PayloadRow>`
          SELECT payload_json
          FROM orchestration_v2_projection_provider_threads
          WHERE ${
            filter?.omitSettledSubagentRecords === true
              ? sql`rowid IN (
            SELECT rowid FROM orchestration_v2_projection_provider_threads
            WHERE thread_id = ${threadId}
            UNION
            SELECT rowid FROM orchestration_v2_projection_provider_threads
              INDEXED BY orchestration_v2_projection_provider_threads_owner_idx
            WHERE owner_node_id IN (
              SELECT owner.node_id
              FROM orchestration_v2_projection_provider_threads AS owned
                INDEXED BY orchestration_v2_projection_provider_threads_owner_idx
              CROSS JOIN orchestration_v2_projection_nodes AS owner
                ON owner.node_id = owned.owner_node_id
              WHERE owned.owner_node_id IS NOT NULL AND owner.thread_id = ${threadId}
            )
            UNION
            SELECT rowid FROM orchestration_v2_projection_provider_threads
            WHERE provider_thread_id IN (
              SELECT task.provider_thread_id
              FROM orchestration_v2_projection_subagents AS task
              WHERE task.thread_id = ${threadId}
                AND task.provider_thread_id IS NOT NULL
                AND NOT (
                  task.status IN ('completed', 'failed', 'cancelled', 'interrupted')
                  AND COALESCE(json_extract(task.payload_json, '$.completionDelivery.state'), '') IN ('acknowledged', 'delivered', 'disposed')
                  AND NOT EXISTS (
                    SELECT 1 FROM orchestration_v2_projection_runs AS run
                    WHERE run.run_id = task.run_id
                      AND run.status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
                  )
                )
            )
            UNION
            SELECT rowid FROM orchestration_v2_projection_provider_threads AS shared
              INDEXED BY orchestration_v2_projection_provider_threads_session_idx
            WHERE provider_session_id IN (
                SELECT provider_session_id
                FROM orchestration_v2_projection_provider_session_bindings
                WHERE thread_id = ${threadId}
              )
              AND EXISTS (
                SELECT 1 FROM orchestration_v2_projection_subagents AS owner
                WHERE owner.provider_thread_id = shared.provider_thread_id
                  AND owner.thread_id = ${threadId}
              )
          )`
              : sql`(thread_id = ${threadId}
             OR owner_node_id IN (
               SELECT owner.node_id
               FROM orchestration_v2_projection_provider_threads AS owned
                 INDEXED BY orchestration_v2_projection_provider_threads_owner_idx
               CROSS JOIN orchestration_v2_projection_nodes AS owner
                 ON owner.node_id = owned.owner_node_id
               WHERE owned.owner_node_id IS NOT NULL AND owner.thread_id = ${threadId}
             )
             OR provider_thread_id IN (
               SELECT provider_thread_id
               FROM orchestration_v2_projection_subagents
               WHERE thread_id = ${threadId}
                 AND provider_thread_id IS NOT NULL
             ))`
          }
          ORDER BY COALESCE(first_run_ordinal, 0), provider_thread_id ASC
        `
            : sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_provider_threads
          WHERE (thread_id = ${threadId} AND (status = 'active' OR (${process.env.TOT_CHAT_GATEWAY_URL !== undefined ? 1 : 0} AND status = 'not_loaded')))
            OR provider_thread_id IN (SELECT value FROM json_each(${cohortProviderThreadIds}))
            OR owner_node_id IN (SELECT value FROM json_each(${cohortNodeIds}))
          ORDER BY COALESCE(first_run_ordinal, 0), provider_thread_id ASC
        `,
        fields !== undefined && !fields.includes("providerTurns")
          ? Effect.succeed([])
          : window === undefined
            ? sql<PayloadRow>`
          SELECT payload_json
          FROM orchestration_v2_projection_provider_turns
          WHERE thread_id = ${threadId}
            ${
              recentRunIds === null
                ? sql``
                : sql`AND run_attempt_id IN (
                    SELECT attempt_id FROM orchestration_v2_projection_run_attempts
                    WHERE thread_id = ${threadId} ${inRecentRuns("run_id")})`
            }
          ORDER BY provider_thread_id ASC, ordinal ASC
        `
            : sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_provider_turns
          WHERE thread_id = ${threadId}
            AND (status IN ('starting','running','waiting')
              OR provider_turn_id IN (SELECT value FROM json_each(${cohortProviderTurnIds}))
              OR node_id IN (SELECT value FROM json_each(${cohortNodeIds})))
          ORDER BY provider_thread_id ASC, ordinal ASC
        `,
        fields !== undefined && !fields.includes("runtimeRequests")
          ? Effect.succeed([])
          : window === undefined
            ? sql<PayloadRow>`
          SELECT payload_json
          FROM orchestration_v2_projection_runtime_requests
          WHERE thread_id = ${threadId}
            ${filter?.runtimeRequestStatuses === undefined ? sql`` : sql`
              AND status IN (SELECT value FROM json_each(${encodeIdList(filter.runtimeRequestStatuses)}))`}
          ORDER BY created_at ASC, runtime_request_id ASC
        `
            : sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_runtime_requests
          WHERE thread_id = ${threadId}
            AND (status IN ('pending','waiting')
              OR node_id IN (SELECT value FROM json_each(${cohortNodeIds}))
              OR provider_turn_id IN (SELECT value FROM json_each(${cohortProviderTurnIds})))
          ORDER BY created_at ASC, runtime_request_id ASC
        `,
        fields !== undefined && !fields.includes("messages")
          ? Effect.succeed([])
          : window === undefined
            ? sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_messages
                ${filter?.messageRunIds === undefined ? recentRunIndex("messages_run_idx") : sql``}
              WHERE ${projectionRunScope("messages", threadId, filter?.messageRunIds)}
                ${inRecentRuns("run_id")}
                ${filter?.messageIds === undefined ? sql`` : sql`AND message_id IN (SELECT value FROM json_each(${encodeIdList(filter.messageIds)}))`}
                ${filter?.messageRoles === undefined ? sql`` : sql`AND role IN (SELECT value FROM json_each(${encodeIdList(filter.messageRoles)}))`}
                ${filter?.delegatedCompletionOnly ? sql`AND json_type(payload_json, '$.delegatedCompletion') = 'object'` : sql``}
                ${filter?.delegatedCompletionParentRunIds === undefined ? sql`` : sql`AND json_extract(payload_json, '$.delegatedCompletion.parentRunId') IN (SELECT value FROM json_each(${encodeIdList(filter.delegatedCompletionParentRunIds)}))`}
              ${filter?.messageLimit === undefined
                ? sql`ORDER BY created_at ASC, message_id ASC`
                : sql`ORDER BY created_at DESC, message_id DESC LIMIT ${Math.max(1, Math.min(513, filter.messageLimit))}`}
            `
            : sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_messages AS message
              WHERE message.thread_id = ${threadId}
                AND (
                  message.message_id IN (
                    SELECT value FROM json_each(${cohortMessageIds})
                  )
                  OR message.run_id IN (
                    SELECT run_id FROM orchestration_v2_projection_runs
                    WHERE thread_id = ${threadId}
                      AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                  )
                )
              ORDER BY created_at ASC, message_id ASC
            `,
        fields !== undefined && !fields.includes("plans")
          ? Effect.succeed([])
          : window === undefined
            ? sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_plans
              WHERE thread_id = ${threadId} ORDER BY plan_id ASC
            `
            : sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_plans AS plan
              WHERE plan.thread_id = ${threadId}
                AND (
                  plan.status = 'active'
                  OR plan.plan_id IN (
                    SELECT value FROM json_each(${cohortPlanIds})
                  )
                )
              ORDER BY plan_id ASC
            `,
        fields !== undefined && !fields.includes("checkpointScopes")
          ? Effect.succeed([])
          : window === undefined
            ? sql<PayloadRow>`
          SELECT payload_json
          FROM orchestration_v2_projection_checkpoint_scopes
          WHERE thread_id = ${threadId}
          ORDER BY ordinal_within_parent ASC, scope_id ASC
        `
            : sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes
          WHERE thread_id = ${threadId}
            AND (run_id IN (SELECT value FROM json_each(${cohortRunIds}))
              OR node_id IN (SELECT value FROM json_each(${cohortNodeIds})))
          ORDER BY ordinal_within_parent ASC, scope_id ASC
        `,
        fields !== undefined && !fields.includes("checkpoints")
          ? Effect.succeed([])
          : window === undefined
            ? sql<PayloadRow>`
          SELECT payload_json
          FROM orchestration_v2_projection_checkpoints
          WHERE thread_id = ${threadId}
          ORDER BY scope_id ASC, ordinal_within_scope ASC
        `
            : sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_checkpoints
          WHERE thread_id = ${threadId}
            AND (status IN ('pending','capturing')
              OR checkpoint_id IN (SELECT value FROM json_each(${cohortCheckpointIds}))
              OR run_id IN (SELECT value FROM json_each(${cohortRunIds}))
              OR node_id IN (SELECT value FROM json_each(${cohortNodeIds})))
          ORDER BY scope_id ASC, ordinal_within_scope ASC
        `,
        fields !== undefined && !fields.includes("contextHandoffs")
          ? Effect.succeed([])
          : window === undefined
            ? sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_context_handoffs
              WHERE thread_id = ${threadId} ORDER BY rowid ASC
            `
            : sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_context_handoffs AS handoff
              WHERE handoff.thread_id = ${threadId}
                AND (
                  handoff.status IN ('pending', 'ready')
                  OR handoff.context_handoff_id IN (
                    SELECT value FROM json_each(${cohortHandoffIds})
                  )
                )
              ORDER BY rowid ASC
            `,
        fields !== undefined && !fields.includes("contextTransfers")
          ? Effect.succeed([])
          : window === undefined
            ? sql<PayloadRow>`
          SELECT payload_json
          FROM orchestration_v2_projection_context_transfers
          WHERE (source_thread_id = ${threadId} OR target_thread_id = ${threadId})
          ${filter?.resultChildId === undefined ? sql`` : sql`
            AND type = 'subagent_result' AND target_thread_id = ${threadId}
            AND source_thread_id = ${filter.resultChildId}
          `}
          ${filter?.contextTransferStatuses === undefined ? sql`` : sql`
            AND status IN (SELECT value FROM json_each(${encodeIdList(filter.contextTransferStatuses)}))
          `}
          ${filter?.subagentResultTargetRunIds === undefined ? sql`` : sql`
            AND type = 'subagent_result' AND target_thread_id = ${threadId}
            AND target_run_id IN (SELECT value FROM json_each(${encodeIdList(filter.subagentResultTargetRunIds)}))
          `}
          ORDER BY rowid ASC
        `
            : sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_context_transfers
          WHERE (source_thread_id = ${threadId} OR target_thread_id = ${threadId})
            AND (status IN ('pending','running','waiting')
              OR target_run_id IN (SELECT value FROM json_each(${cohortRunIds}))
              OR json_extract(payload_json, '$.contextHandoffId') IN
                (SELECT value FROM json_each(${cohortHandoffIds})))
          ORDER BY rowid ASC
        `,
      ], { concurrency: "unbounded" });

      const [
        runs,
        attempts,
        nodes,
        subagents,
        providerSessions,
        providerThreads,
        providerTurns,
        runtimeRequests,
        messages,
        plans,
        checkpointScopes,
        checkpoints,
        contextHandoffs,
        contextTransfers,
      ] = yield* Effect.all([
        decodeRows(decodeRunPayload, threadId)(runRows),
        decodeRows(decodeRunAttemptPayload, threadId)(attemptRows),
        decodeRows(decodeNodePayload, threadId)(nodeRows),
        decodeRows(decodeSubagentPayload, threadId)(subagentRows),
        decodeRows(decodeProviderSessionPayload, threadId)(providerSessionRows),
        decodeRows(decodeProviderThreadPayload, threadId)(providerThreadRows),
        decodeRows(decodeProviderTurnPayload, threadId)(providerTurnRows),
        decodeRows(decodeRuntimeRequestPayload, threadId)(runtimeRequestRows),
        decodeRows(decodeMessagePayload, threadId)(messageRows),
        decodeRows(decodePlanPayload, threadId)(planRows),
        decodeRows(decodeCheckpointScopePayload, threadId)(checkpointScopeRows),
        decodeRows(decodeCheckpointPayload, threadId)(checkpointRows),
        decodeRows(decodeContextHandoffPayload, threadId)(contextHandoffRows),
        decodeRows(decodeContextTransferPayload, threadId)(contextTransferRows),
      ]);
      const messageOrdinals = new Map<string, number>();
      if (fields !== undefined && fields.includes("messages") && messages.length > 1) {
        const loadedMessageIds =
          filter?.messageRunIds === undefined && filter?.messageIds === undefined
            ? undefined
            : encodeIdList(messages.map((message) => message.id));
        // Keep the expression and partial-index predicate in sync with migration 64.
        const rows = yield* sql<{ message_id: string; ordinal: number }>`
          SELECT json_extract(payload_json, '$.messageId') AS message_id, MIN(ordinal) AS ordinal
          FROM orchestration_v2_projection_turn_items
            ${loadedMessageIds === undefined ? recentRunIndex("turn_items_thread_run_idx") : sql``}
          WHERE thread_id = ${threadId} AND type IN ('user_message', 'assistant_message')
            AND json_valid(payload_json)
            ${inRecentRuns("run_id")}
            ${loadedMessageIds === undefined ? sql`` : sql`AND json_extract(payload_json, '$.messageId') IN (SELECT value FROM json_each(${loadedMessageIds}))`}
          GROUP BY json_extract(payload_json, '$.messageId')
        `;
        for (const row of rows) messageOrdinals.set(row.message_id, row.ordinal);
      }
      const orderedMessages = sortMessagesByTurnItemOrder(messages, turnItems, messageOrdinals);
      const projection = {
        thread,
        runs,
        attempts,
        nodes,
        subagents,
        providerSessions,
        providerThreads,
        providerTurns,
        runtimeRequests,
        messages: orderedMessages,
        plans,
        turnItems,
        checkpointScopes,
        checkpoints,
        contextHandoffs,
        contextTransfers,
        visibleTurnItems: [],
        updatedAt: thread.updatedAt,
      } satisfies OrchestrationV2ThreadProjection;
      return projection;
    }).pipe(
      Effect.mapError((cause) =>
        isProjectionStoreThreadNotFoundError(cause)
          ? cause
          : new ProjectionStoreReadError({
              threadId,
              cause,
            }),
      ),
    );

  const readProjection = (
    threadId: ThreadId,
    seenThreadIds: ReadonlySet<ThreadId>,
    window?: {
      readonly rowLimit: number;
      readonly userTurnLimit?: number | undefined;
      readonly anchorItemId?: TurnItemId | undefined;
      readonly requiredRunId?: RunId | undefined;
      readonly suppressLocal?: boolean | undefined;
      readonly historyAnchor?:
        | { readonly threadId: ThreadId; readonly itemId: TurnItemId }
        | undefined;
    },
  ): Effect.Effect<OrchestrationV2ThreadProjection, ProjectionStoreV2Error> =>
    Effect.gen(function* () {
      const localWindow =
        window?.suppressLocal === true ||
        (window?.historyAnchor !== undefined && window.historyAnchor.threadId !== threadId)
          ? { ...window, rowLimit: 0, anchorItemId: undefined }
          : window;
      const projection = yield* readCanonicalProjection(
        threadId,
        localWindow,
        window !== undefined && seenThreadIds.size > 0
          ? ["runs", "attempts", "turnItems"]
          : undefined,
      );
      const forkedFrom = projection.thread.forkedFrom;
      if (forkedFrom?.type !== "run" || seenThreadIds.has(forkedFrom.threadId)) {
        return withLocalVisibleTurnItems(projection);
      }

      // A row-limited segment without turn anchors must finish paging locally
      // before inherited user turns can influence the page boundary.
      if (
        window?.userTurnLimit !== undefined &&
        localWindow !== undefined &&
        localWindow.rowLimit > 0 &&
        projection.turnItems.length >= localWindow.rowLimit &&
        !projection.turnItems.some(isThreadHistoryUserTurn)
      ) {
        return withLocalVisibleTurnItems(projection);
      }

      const sourceWindow =
        window === undefined
          ? undefined
          : yield* Effect.gen(function* () {
              const historyAnchor = window.historyAnchor;
              const anchorBelongsToSource = historyAnchor?.threadId === forkedFrom.threadId;
              const rows = yield* sql<{ readonly turn_item_id: string }>`
                WITH fork_run AS (
                  SELECT ordinal
                  FROM orchestration_v2_projection_runs
                  WHERE thread_id = ${forkedFrom.threadId}
                    AND run_id = ${forkedFrom.runId}
                  LIMIT 1
                ), fork_boundary AS (
                  SELECT (
                    SELECT item.ordinal
                    FROM orchestration_v2_projection_turn_items AS item
                    WHERE item.run_id = run.run_id
                    ORDER BY item.ordinal DESC
                    LIMIT 1
                  ) AS ordinal
                  FROM orchestration_v2_projection_runs AS run
                  WHERE run.thread_id = ${forkedFrom.threadId}
                    AND run.ordinal <= (SELECT ordinal FROM fork_run)
                    AND EXISTS (
                      SELECT 1
                      FROM orchestration_v2_projection_turn_items AS item
                      WHERE item.run_id = run.run_id
                      LIMIT 1
                    )
                  ORDER BY run.ordinal DESC
                  LIMIT 1
                ), effective_boundary AS (
                  SELECT COALESCE(
                    (SELECT ordinal FROM fork_boundary),
                    (
                      SELECT ordinal
                      FROM orchestration_v2_projection_turn_items
                      WHERE thread_id = ${forkedFrom.threadId}
                        AND run_id IS NULL
                        AND json_extract(payload_json, '$.historyOrigin') = 'v1_import'
                      ORDER BY ordinal DESC, turn_item_id DESC
                      LIMIT 1
                    ),
                    -1
                  ) AS ordinal
                )
                SELECT turn_item_id
                FROM orchestration_v2_projection_turn_items
                WHERE thread_id = ${forkedFrom.threadId}
                  AND ordinal <= COALESCE(
                    (SELECT ordinal FROM effective_boundary),
                    -1
                  )
                  AND (
                    ${anchorBelongsToSource ? 1 : 0} = 0
                    OR ordinal <= COALESCE(
                      (SELECT ordinal FROM orchestration_v2_projection_turn_items
                       WHERE thread_id = ${forkedFrom.threadId}
                         AND turn_item_id = ${historyAnchor?.itemId ?? null}
                       LIMIT 1),
                      (SELECT ordinal FROM effective_boundary),
                      -1
                    )
                  )
                ORDER BY ordinal DESC, turn_item_id DESC
                LIMIT 1
              `;
              const anchor = rows[0]?.turn_item_id;
              const anchorIsInDescendant =
                historyAnchor !== undefined &&
                historyAnchor.threadId !== threadId &&
                historyAnchor.threadId !== forkedFrom.threadId;
              return {
                rowLimit: window.rowLimit,
                userTurnLimit: window.userTurnLimit,
                requiredRunId: forkedFrom.runId,
                suppressLocal: anchor === undefined || anchorIsInDescendant,
                ...(anchor === undefined || anchorIsInDescendant
                  ? {}
                  : { anchorItemId: TurnItemId.make(anchor) }),
                ...(historyAnchor === undefined || historyAnchor.threadId === threadId
                  ? {}
                  : { historyAnchor }),
              };
            });

      const sourceProjection = yield* readProjection(
        forkedFrom.threadId,
        new Set([...seenThreadIds, threadId]),
        sourceWindow,
      );
      return {
        ...projection,
        visibleTurnItems: buildVisibleTurnItems({
          projection,
          sourceProjection,
        }),
      };
    }).pipe(
      Effect.mapError((cause) =>
        isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
          ? cause
          : new ProjectionStoreReadError({ threadId, cause }),
      ),
    );

  const getLimitRecoveryCandidates = Effect.fn("ProjectionStore.getLimitRecoveryCandidates")(
    function* (options: Parameters<ProjectionStoreV2Shape["getLimitRecoveryCandidates"]>[0]) {
      const rows = yield* sql<{
        readonly payload_json: string;
        readonly run_id: string;
        readonly completed_at: string | null;
        readonly failure_payload_json: string;
        readonly last_error: string | null;
      }>`
        SELECT t.payload_json, r.run_id, r.completed_at,
          item.payload_json AS failure_payload_json,
          (
            SELECT json_extract(session.payload_json, '$.lastError')
            -- Keep bindings outermost: one provider instance can hold every session.
            FROM orchestration_v2_projection_provider_session_bindings binding
            CROSS JOIN orchestration_v2_projection_provider_sessions session
              ON session.provider_session_id = binding.provider_session_id
            WHERE binding.thread_id = t.thread_id
              AND session.provider_instance_id = t.provider_instance_id
            ORDER BY session.updated_at DESC, session.provider_session_id DESC
            LIMIT 1
          ) AS last_error
        FROM orchestration_v2_projection_threads t
        INNER JOIN orchestration_v2_projection_runs r ON r.run_id = (
          SELECT latest.run_id FROM orchestration_v2_projection_runs latest
          WHERE latest.thread_id = t.thread_id
            AND latest.status <> 'queued'
            AND NOT (
              latest.status = 'cancelled'
              AND json_extract(latest.payload_json, '$.startedAt') IS NULL
            )
          -- latestExecutedRun: the run that ended last (runRanAfter).
          ORDER BY latest.completed_at IS NULL DESC, latest.completed_at DESC,
            latest.ordinal DESC, latest.run_id DESC
          LIMIT 1
        ) AND r.status = 'failed'
        INNER JOIN orchestration_v2_projection_turn_items item ON item.turn_item_id = (
          SELECT error.turn_item_id FROM orchestration_v2_projection_turn_items error
          WHERE error.thread_id = t.thread_id AND error.run_id = r.run_id
            AND error.type = 'error' AND error.status = 'failed'
            AND error.node_id IS json_extract(r.payload_json, '$.rootNodeId')
          ORDER BY error.updated_at DESC, error.ordinal DESC, error.turn_item_id DESC
          LIMIT 1
        )
        WHERE t.deleted_at IS NULL
          AND json_extract(t.payload_json, '$.archivedAt') IS NULL
          AND json_extract(t.payload_json, '$.settledAt') IS NULL
          AND json_extract(t.payload_json, '$.settledOverride') IS NOT 'settled'
          AND json_extract(item.payload_json, '$.failure.class') = 'usage_limit'
          AND json_extract(item.payload_json, '$.failure.resetAt') IS NOT NULL
          AND julianday(json_extract(item.payload_json, '$.failure.resetAt')) > julianday(COALESCE(r.completed_at, json_extract(t.payload_json, '$.updatedAt')))
          AND (
            (
              json_extract(t.payload_json, '$.limitRecovery.runId') IS r.run_id
              AND json_extract(t.payload_json, '$.limitRecovery.resetAt') IS json_extract(item.payload_json, '$.failure.resetAt')
              AND json_extract(t.payload_json, '$.limitRecovery.autoResume') = 1
              AND julianday(json_extract(item.payload_json, '$.failure.resetAt')) <= julianday(${DateTime.formatIso(options.now)})
              AND (
                json_extract(t.payload_json, '$.snoozedUntil') IS NULL
                OR julianday(json_extract(t.payload_json, '$.snoozedUntil')) <= julianday(${DateTime.formatIso(options.now)})
              )
            )
            OR (
              (
                json_extract(t.payload_json, '$.limitRecovery.runId') IS NOT r.run_id
                OR json_extract(t.payload_json, '$.limitRecovery.resetAt') IS NOT json_extract(item.payload_json, '$.failure.resetAt')
              )
              AND (
                ${booleanInt(options.autoResume)}
                OR (${booleanInt(options.projectWorkers === true)}
                  AND json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent'
                  AND json_extract(t.payload_json, '$.lineage.parentThreadId') GLOB 'tot-project-bot:*')
                OR (${booleanInt(options.snooze)} AND julianday(json_extract(item.payload_json, '$.failure.resetAt')) > julianday(${DateTime.formatIso(options.now)}))
              )
              AND julianday(json_extract(item.payload_json, '$.failure.resetAt')) >=
                julianday(${DateTime.formatIso(options.now)}) - 1
            )
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runtime_requests request
            WHERE request.thread_id = t.thread_id AND request.status = 'pending'
          )
        ORDER BY t.thread_id
      `;
      const candidates: Array<ProjectionLimitRecoveryCandidate> = [];
      for (const row of rows) {
        const thread = yield* decodeThreadPayload(row.payload_json);
        const item = yield* decodeTurnItemPayload(row.failure_payload_json);
        const summary = threadErrorSummary(
          item.type === "error" ? item.failure : null,
          row.last_error,
        );
        if (summary.lastErrorClass !== "usage_limit") continue;
        candidates.push({
          id: thread.id,
          status: "failed",
          lastErrorClass: summary.lastErrorClass,
          usageLimitResetAt: summary.usageLimitResetAt,
          latestRunId: RunId.make(row.run_id),
          latestRunCompletedAt:
            row.completed_at === null ? null : DateTime.makeUnsafe(row.completed_at),
          updatedAt: thread.updatedAt,
          archivedAt: thread.archivedAt,
          settledOverride: thread.settledOverride,
          pendingRuntimeRequest: null,
          limitRecovery: thread.limitRecovery ?? null,
          snoozedUntil: thread.snoozedUntil ?? null,
          lineage: thread.lineage,
        });
      }
      return candidates;
    },
    Effect.mapError((cause) => new ProjectionStoreSetupError({ cause })),
  );

  const getRecoveryThreadIds = Effect.fn("ProjectionStore.getRecoveryThreadIds")(
    function* (kind: ProjectionRecoveryKind) {
      const candidates = (() => {
        switch (kind) {
          case "queued-runs":
            return sql`
              SELECT thread_id FROM orchestration_v2_projection_runs
              WHERE status = 'queued'
                AND NOT EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_runs AS active
                  WHERE active.thread_id = orchestration_v2_projection_runs.thread_id
                    AND active.status IN ('preparing', 'starting', 'running', 'waiting')
                )
            `;
          case "delegated-completions":
            return sql`
              SELECT thread_id FROM orchestration_v2_projection_runs
              WHERE CASE WHEN json_valid(payload_json)
                THEN json_type(payload_json, '$.delegatedCompletion.delivery') = 'object'
                ELSE 0 END
            `;
          case "subagent-results":
            return sql`
              SELECT child.thread_id FROM orchestration_v2_projection_threads AS child
              WHERE CASE WHEN json_valid(child.payload_json) THEN
                json_extract(child.payload_json, '$.lineage.relationshipToParent') = 'subagent'
                AND json_extract(child.payload_json, '$.lineage.parentThreadId') IS NOT NULL
                AND json_extract(child.payload_json, '$.forkedFrom.type') = 'node'
                AND (EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_runs AS requested
                  JOIN orchestration_v2_projection_subagents AS task
                    ON task.subagent_id = json_extract(requested.payload_json, '$.delegatedTaskId')
                  WHERE requested.thread_id = child.thread_id
                    AND requested.status IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
                    AND task.child_thread_id = child.thread_id
                    AND json_extract(task.payload_json, '$.origin') = 'app_owned'
                    AND json_extract(task.payload_json, '$.result') IS NULL
                ) OR (
                  -- The original task still waits for the latest unheld work.
                  (SELECT status FROM orchestration_v2_projection_runs
                   WHERE thread_id = child.thread_id
                     AND NOT (status = 'queued' AND json_extract(payload_json, '$.queueHeld') IS 1)
                   ORDER BY ordinal DESC LIMIT 1
                  ) IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
                  AND NOT EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_context_transfers
                  WHERE source_thread_id = child.thread_id
                    AND target_thread_id = json_extract(child.payload_json, '$.lineage.parentThreadId')
                    AND type = 'subagent_result'
                )))
                ELSE 0 END
            `;
          case "runtime":
            return sql`
              WITH pending_provider_threads AS MATERIALIZED (
                SELECT provider_thread_id, thread_id, owner_node_id
                FROM orchestration_v2_projection_provider_threads
                WHERE status = 'active'
                  OR CASE WHEN json_valid(payload_json)
                    THEN json_array_length(payload_json, '$.pendingBackgroundTasks') > 0
                    ELSE 0 END
              )
              SELECT thread_id FROM orchestration_v2_projection_runs
              WHERE status IN ('preparing', 'starting', 'running', 'waiting')
              UNION
              -- A held queue already went through recovery; rereading it on
              -- every boot costs a projection read per held thread.
              SELECT thread_id FROM orchestration_v2_projection_runs
              WHERE status = 'queued'
                AND CASE WHEN json_valid(payload_json)
                  THEN json_extract(payload_json, '$.queueHeld') IS NOT 1
                  ELSE 1 END
              UNION
              SELECT thread_id FROM orchestration_v2_projection_runtime_requests
              WHERE status = 'pending'
              UNION
              SELECT bindings.thread_id
              FROM orchestration_v2_projection_provider_sessions AS sessions
              CROSS JOIN orchestration_v2_projection_provider_session_bindings AS bindings
                ON bindings.provider_session_id = sessions.provider_session_id
              WHERE sessions.status NOT IN ('stopped', 'error')
              UNION
              -- A detach drops the binding but keeps the session's status.
              SELECT sessions.thread_id
              FROM orchestration_v2_projection_provider_sessions AS sessions
              WHERE sessions.status NOT IN ('stopped', 'error')
                AND sessions.thread_id IS NOT NULL
                AND NOT EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_provider_session_bindings AS bindings
                  WHERE bindings.provider_session_id = sessions.provider_session_id
                )
              UNION
              SELECT thread_id FROM pending_provider_threads
              UNION
              SELECT nodes.thread_id FROM pending_provider_threads
              CROSS JOIN orchestration_v2_projection_nodes AS nodes
                ON nodes.node_id = pending_provider_threads.owner_node_id
              UNION
              SELECT subagents.thread_id FROM pending_provider_threads
              CROSS JOIN orchestration_v2_projection_subagents AS subagents
                ON subagents.provider_thread_id = pending_provider_threads.provider_thread_id
              UNION
              SELECT subagents.child_thread_id FROM orchestration_v2_projection_subagents AS subagents
              WHERE subagents.child_thread_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_nodes AS node
                  WHERE node.thread_id = subagents.child_thread_id
                    AND node.run_id IS NULL
                    AND node.kind = 'root_turn'
                    AND node.status IN ('pending', 'running', 'waiting')
                )
              UNION
              -- No native subagent outlives the provider process that ran it.
              SELECT thread_id FROM orchestration_v2_projection_subagents
              WHERE origin = 'provider_native'
                AND status IN ('pending', 'running', 'waiting')
              UNION
              SELECT item.thread_id FROM orchestration_v2_projection_turn_items AS item
              WHERE NOT EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_runs AS run
                  WHERE run.run_id = item.run_id AND run.status = 'rolled_back'
                )
                AND type IN ('command_execution', 'dynamic_tool', 'subagent')
                AND status IN ('pending', 'running', 'waiting')
              UNION
              SELECT thread_id FROM orchestration_v2_effect_outbox
              WHERE status IN ('pending', 'running')
            `;
        }
      })();
      const rows = yield* sql<{ readonly thread_id: string }>`
        SELECT thread_id FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NULL
          AND thread_id IN (${candidates})
          ${kind === "queued-runs" ? sql`AND archived_at IS NULL` : sql``}
        ORDER BY updated_at ASC, thread_id ASC
      `;
      return rows.map((row) => ThreadId.make(row.thread_id));
    },
    Effect.mapError((cause) => new ProjectionStoreSetupError({ cause })),
  );

  const getUnreadableThreadIds = Effect.fn("ProjectionStore.getUnreadableThreadIds")(
    function* () {
      const actualThreadIds = new Set<ThreadId>();
      const unreadable = new Set<ThreadId>();
      const forkChildren = new Map<ThreadId, Array<ThreadId>>();
      const tables: ReadonlyArray<{
        readonly name: string;
        readonly id: string;
        readonly decode: (payload: string, entityId: string) => Effect.Effect<unknown, unknown>;
      }> = [
        {
          name: "threads",
          id: "thread_id",
          decode: (payload: string, entityId: string) =>
            strictDecodeThreadPayload(payload).pipe(
              Effect.tap((thread) =>
                Effect.sync(() => {
                  if (thread.forkedFrom?.type !== "run") return;
                  const sourceId = thread.forkedFrom.threadId;
                  const children = forkChildren.get(sourceId) ?? [];
                  children.push(ThreadId.make(entityId));
                  forkChildren.set(sourceId, children);
                }),
              ),
            ),
        },
        { name: "runs", id: "run_id", decode: (payload) => strictDecodeRunPayload(payload) },
        {
          name: "run_attempts",
          id: "attempt_id",
          decode: (payload) => strictDecodeRunAttemptPayload(payload),
        },
        { name: "nodes", id: "node_id", decode: (payload) => strictDecodeNodePayload(payload) },
        {
          name: "subagents",
          id: "subagent_id",
          decode: (payload) => strictDecodeSubagentPayload(payload),
        },
        {
          name: "provider_sessions",
          id: "provider_session_id",
          decode: (payload) => strictDecodeProviderSessionPayload(payload),
        },
        {
          name: "provider_threads",
          id: "provider_thread_id",
          decode: (payload) => strictDecodeProviderThreadPayload(payload),
        },
        {
          name: "provider_turns",
          id: "provider_turn_id",
          decode: (payload) => strictDecodeProviderTurnPayload(payload),
        },
        {
          name: "runtime_requests",
          id: "runtime_request_id",
          decode: (payload) => strictDecodeRuntimeRequestPayload(payload),
        },
        {
          name: "messages",
          id: "message_id",
          decode: (payload) => strictDecodeMessagePayload(payload),
        },
        { name: "plans", id: "plan_id", decode: strictDecodePlanPayload },
        {
          name: "turn_items",
          id: "turn_item_id",
          decode: (payload) => strictDecodeTurnItemPayload(payload),
        },
        {
          name: "checkpoint_scopes",
          id: "scope_id",
          decode: (payload) => strictDecodeCheckpointScopePayload(payload),
        },
        {
          name: "checkpoints",
          id: "checkpoint_id",
          decode: (payload) => strictDecodeCheckpointPayload(payload),
        },
        {
          name: "context_handoffs",
          id: "context_handoff_id",
          decode: (payload) => strictDecodeContextHandoffPayload(payload),
        },
        {
          name: "context_transfers",
          id: "context_transfer_id",
          decode: (payload) => strictDecodeContextTransferPayload(payload),
        },
      ];
      const pageSize = 500;
      for (const table of tables) {
        let afterRowId = 0;
        while (true) {
          const rows = yield* sql<{
            readonly row_id: number;
            readonly entity_id: string;
            readonly thread_id: string | null;
            readonly target_thread_id: string | null;
            readonly payload_json: string;
          }>`
            SELECT rowid AS row_id, ${sql(table.id)} AS entity_id,
              ${sql(table.name === "context_transfers" ? "source_thread_id" : "thread_id")} AS thread_id,
              ${table.name === "context_transfers" ? sql`target_thread_id` : sql`NULL`} AS target_thread_id,
              payload_json
            FROM ${sql(`orchestration_v2_projection_${table.name}`)}
            WHERE rowid > ${afterRowId}
            ORDER BY rowid ASC LIMIT ${pageSize}
          `;
          for (const row of rows) {
            if (table.name === "threads") actualThreadIds.add(ThreadId.make(row.entity_id));
            const decoded = yield* Effect.exit(
              Effect.suspend(() => table.decode(row.payload_json, row.entity_id)),
            );
            if (decoded._tag === "Success") continue;
            if (table.name === "provider_sessions") {
              const bindings = yield* sql<{ readonly thread_id: string }>`
                SELECT thread_id FROM orchestration_v2_projection_provider_session_bindings
                WHERE provider_session_id = ${row.entity_id}
              `;
              for (const binding of bindings) unreadable.add(ThreadId.make(binding.thread_id));
            } else {
              if (row.thread_id !== null) unreadable.add(ThreadId.make(row.thread_id));
              if (row.target_thread_id !== null)
                unreadable.add(ThreadId.make(row.target_thread_id));
            }
            if (table.name === "provider_threads") {
              const owners = yield* sql<{ readonly thread_id: string }>`
                SELECT thread_id FROM orchestration_v2_projection_nodes
                WHERE node_id = (
                  SELECT owner_node_id FROM orchestration_v2_projection_provider_threads
                  WHERE provider_thread_id = ${row.entity_id}
                )
                UNION
                SELECT thread_id FROM orchestration_v2_projection_subagents
                WHERE provider_thread_id = ${row.entity_id}
              `;
              for (const owner of owners) unreadable.add(ThreadId.make(owner.thread_id));
            }
          }
          if (rows.length < pageSize) break;
          afterRowId = rows[rows.length - 1]!.row_id;
          yield* Effect.yieldNow;
        }
      }
      const pending = [
        ...unreadable,
        ...[...forkChildren.keys()].filter((sourceId) => !actualThreadIds.has(sourceId)),
      ];
      for (let index = 0; index < pending.length; index += 1) {
        for (const childId of forkChildren.get(pending[index]!) ?? []) {
          if (unreadable.has(childId)) continue;
          unreadable.add(childId);
          pending.push(childId);
        }
      }
      return [...unreadable].filter((threadId) => actualThreadIds.has(threadId)).sort();
    },
    Effect.mapError((cause) => new ProjectionStoreSetupError({ cause })),
  );

  // SQLite trim defaults to ASCII spaces; compact recognition uses JavaScript trim.
  const javascriptTrimWhitespace =
    " \t\n\r\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

  const getTurnStartContext: ProjectionStoreV2Shape["getTurnStartContext"] = (threadId, runId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const thread = yield* getThread(threadId);
          // Turn start needs the recent runs and the few older ones that still matter: ones
          // that did not complete, carry or continue a restart note, or a handoff targets.
          // A long thread's thousands of settled runs stay unread.
          const runs = yield* sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_runs AS run
            WHERE run.thread_id = ${threadId} AND (
              run.ordinal > (
                SELECT max(ordinal) FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}
              ) - ${TURN_START_RECENT_RUNS}
              OR run.status <> 'completed'
              OR run.run_id = ${runId}
              OR json_array_length(run.payload_json, '$.restartCancelledBackgroundWork') > 0
              OR run.run_id IN (
                SELECT json_extract(payload_json, '$.restartContinuationOfRunId')
                FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}
              )
              OR run.run_id IN (
                SELECT json_extract(payload_json, '$.targetRunId')
                FROM orchestration_v2_projection_context_handoffs WHERE thread_id = ${threadId}
              )
            )
            ORDER BY run.ordinal ASC
          `.pipe(Effect.flatMap(decodeRows(decodeRunPayload, threadId)));
          const runIds = encodeIdList(runs.map((source) => source.id));
          const attempts = yield* sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_run_attempts
            WHERE thread_id = ${threadId}
              AND run_id IN (SELECT value FROM json_each(${runIds}))
            ORDER BY run_id ASC, attempt_ordinal ASC
          `.pipe(Effect.flatMap(decodeRows(decodeRunAttemptPayload, threadId)));
          const nodes = yield* sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_nodes
            WHERE thread_id = ${threadId} AND node_id IN (SELECT json_extract(payload_json, '$.rootNodeId') FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId} AND run_id = ${runId}) ORDER BY node_id ASC
          `.pipe(Effect.flatMap(decodeRows(decodeNodePayload, threadId)));
          const subagents = yield* sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_subagents
            WHERE thread_id = ${threadId} AND status NOT IN ('interrupted','failed','cancelled') ORDER BY subagent_id ASC
          `.pipe(Effect.flatMap(decodeRows(decodeSubagentPayload, threadId)));
          const providerThreads = yield* sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_provider_threads
            WHERE thread_id = ${threadId} ORDER BY COALESCE(first_run_ordinal, 0), provider_thread_id ASC
          `.pipe(Effect.flatMap(decodeRows(decodeProviderThreadPayload, threadId)));
          // The read runs' provider turns, plus each provider thread's latest turns.
          const providerTurns = yield* sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_provider_turns AS turn
            WHERE turn.thread_id = ${threadId} AND (
              turn.run_attempt_id IS NULL
              OR turn.run_attempt_id IN (
                SELECT attempt_id FROM orchestration_v2_projection_run_attempts
                WHERE thread_id = ${threadId} AND run_id IN (SELECT value FROM json_each(${runIds}))
              )
              OR turn.ordinal > (
                SELECT max(latest.ordinal) FROM orchestration_v2_projection_provider_turns AS latest
                WHERE latest.provider_thread_id = turn.provider_thread_id
              ) - ${TURN_START_RECENT_RUNS}
            )
            ORDER BY turn.provider_thread_id ASC, turn.ordinal ASC
          `.pipe(Effect.flatMap(decodeRows(decodeProviderTurnPayload, threadId)));
          const checkpointScopes = yield* sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes
            WHERE thread_id = ${threadId} AND scope_id IN ${sql.in(nodes.flatMap((node) => (node.checkpointScopeId === null ? [] : [node.checkpointScopeId])))} ORDER BY ordinal_within_parent ASC, scope_id ASC
          `.pipe(Effect.flatMap(decodeRows(decodeCheckpointScopePayload, threadId)));
          // A delivered handoff's history is only read again if this turn delivers it, so leave
          // the bulk of it (most of a long thread's handoff bytes) out of every turn start.
          const slimHandoff = sql`json_extract(payload_json, '$.delivery.status') IN ('injected', 'inline')
            AND json_extract(payload_json, '$.targetRunId') IS NOT ${runId}`;
          const handoffRows = yield* sql<PayloadRow & { readonly slim: number; readonly handoff_id: string }>`
            SELECT context_handoff_id AS handoff_id,
              CASE WHEN ${slimHandoff}
                THEN json_remove(payload_json, '$.history', '$.delivery.omittedItemIds')
                ELSE payload_json END AS payload_json,
              CASE WHEN ${slimHandoff} THEN 1 ELSE 0 END AS slim
            FROM orchestration_v2_projection_context_handoffs
            WHERE thread_id = ${threadId} ORDER BY rowid ASC
          `;
          const contextHandoffs = yield* decodeRows(decodeContextHandoffPayload, threadId)(handoffRows);
          const slimContextHandoffIds = new Set(
            handoffRows.filter((row) => row.slim === 1).map((row) => row.handoff_id),
          );
          const contextTransfers = yield* sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_context_transfers
            WHERE source_thread_id = ${threadId} OR target_thread_id = ${threadId} ORDER BY rowid ASC
          `.pipe(Effect.flatMap(decodeRows(decodeContextTransferPayload, threadId)));
          const turnItems = yield* sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_turn_items
            WHERE thread_id = ${threadId} AND run_id = ${runId} ORDER BY ordinal ASC, turn_item_id ASC
          `.pipe(Effect.flatMap(decodeRows(decodeTurnItemPayload, threadId)));
          const providerSessions = yield* sql<PayloadRow>`
            SELECT sessions.payload_json FROM orchestration_v2_projection_provider_sessions AS sessions
            INNER JOIN orchestration_v2_projection_provider_session_bindings AS bindings
              ON bindings.provider_session_id = sessions.provider_session_id
            WHERE bindings.thread_id = ${threadId}
            ORDER BY sessions.updated_at ASC, sessions.provider_session_id ASC
          `.pipe(Effect.flatMap(decodeRows(decodeProviderSessionPayload, threadId)));
          const run = runs.find((candidate) => candidate.id === runId);
          const messages = run === undefined ? [] : yield* sql<PayloadRow>`
            SELECT message.payload_json FROM json_each(${encodeIdList(turnStartMessageIds(runs, contextHandoffs, run))}) AS input
            CROSS JOIN orchestration_v2_projection_messages AS message
            WHERE message.message_id = input.value AND message.thread_id = ${threadId} AND (
              message.message_id = ${run.userMessageId}
              OR (message.role = 'user' AND lower(trim(json_extract(message.payload_json, '$.text'), ${javascriptTrimWhitespace})) = '/compact')
            ) ORDER BY message.created_at ASC, message.message_id ASC
          `.pipe(Effect.flatMap(decodeRows(decodeMessagePayload, threadId)));
          const hasSelectedConversation = messages.some(isNonCompactionInput);
          const conversation = hasSelectedConversation ? [] : yield* sql<{ present: number }>`
            SELECT EXISTS(
              SELECT 1 FROM orchestration_v2_projection_messages
              WHERE thread_id = ${threadId} AND role = 'user'
                  AND (lower(trim(json_extract(payload_json, '$.text'), ${javascriptTrimWhitespace})) <> '/compact'
                    OR json_array_length(payload_json, '$.attachments') > 0)
            ) AS present
          `;
          return {
            hasConversation: hasSelectedConversation || conversation[0]?.present === 1,
            thread,
            runs,
            attempts,
            nodes,
            subagents,
            providerSessions,
            providerThreads,
            providerTurns,
            messages,
            checkpointScopes,
            contextHandoffs,
            slimContextHandoffIds,
            boundedRunHistory: true,
            contextTransfers,
            turnItems,
          };
        }),
      )
      .pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      );

  const getContextHandoffs: ProjectionStoreV2Shape["getContextHandoffs"] = (threadId, handoffIds) =>
    handoffIds.length === 0
      ? Effect.succeed([])
      : sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_context_handoffs
          WHERE thread_id = ${threadId}
            AND context_handoff_id IN (SELECT value FROM json_each(${encodeIdList(handoffIds)}))
          ORDER BY rowid ASC
        `.pipe(
          Effect.flatMap(decodeRows(decodeContextHandoffPayload, threadId)),
          Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause })),
        );

  const getUnacknowledgedTotOutcomes: ProjectionStoreV2Shape["getUnacknowledgedTotOutcomes"] =
    ({ threadId, providerThreadId, nativeThreadId }, since) =>
      Effect.gen(function* () {
        const rows = yield* sql<PayloadRow>`
          SELECT message.payload_json FROM orchestration_v2_projection_messages message
          WHERE message.thread_id = ${threadId} AND message.run_id IS NULL
            AND message.role = 'assistant' AND message.streaming = 0
            AND message.created_at >= ${DateTime.formatIso(since)}
            AND message.message_id NOT GLOB 'act-as-progress:*'
            ${threadId.startsWith("tot-project-bot:")
              ? sql`AND message.message_id GLOB 'project-assignment-result:*'` : sql``}
            AND json_extract(message.payload_json, '$.creationSource') = 'server'
            AND json_extract(message.payload_json, '$.createdBy') = 'agent'
            AND json_extract(message.payload_json, '$.context.totVoice') IS NOT 1
            AND length(trim(json_extract(message.payload_json, '$.text'))) > 0
            AND NOT EXISTS (SELECT 1 FROM orchestration_v2_tot_outcome_receipts receipt
              WHERE receipt.thread_id = ${threadId} AND receipt.provider_thread_id = ${providerThreadId}
                AND receipt.native_thread_id = ${nativeThreadId} AND receipt.message_id = message.message_id)
          ORDER BY message.created_at DESC, message.message_id DESC LIMIT 24
        `;
        return yield* decodeRows(decodeMessagePayload, threadId)(rows);
      }).pipe(Effect.mapError(controlReadError(threadId)));

  const acknowledgeTotOutcomes: ProjectionStoreV2Shape["acknowledgeTotOutcomes"] =
    ({ threadId, providerThreadId, nativeThreadId }, messageIds) =>
      sql`
        INSERT OR IGNORE INTO orchestration_v2_tot_outcome_receipts
          (thread_id, provider_thread_id, native_thread_id, message_id)
        SELECT ${threadId}, ${providerThreadId}, ${nativeThreadId}, value
        FROM json_each(${JSON.stringify(messageIds)})
      `.pipe(Effect.asVoid, Effect.mapError(controlReadError(threadId)));

  const getTurnStartHistory: ProjectionStoreV2Shape["getTurnStartHistory"] = (threadId, runIds) =>
    Effect.gen(function* () {
      const rows = yield* sql<PayloadRow>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${threadId}
          AND type IN ('user_message','assistant_message','command_execution','error',
            'run_interrupt_result','file_change','proposed_plan')
          AND ${runIds === undefined ? sql`1` : sql`run_id IN ${sql.in(runIds)}`}
        ORDER BY ordinal ASC, turn_item_id ASC
      `;
      return yield* decodeRows(decodeTurnItemPayload, threadId)(rows);
    }).pipe(Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause })));

  const getThreadProjection: ProjectionStoreV2Shape["getThreadProjection"] = (threadId) =>
    readProjection(threadId, new Set());

  const getRuntimeRecoveryProjection: ProjectionStoreV2Shape["getRuntimeRecoveryProjection"] = (
    threadId,
  ) =>
    Effect.gen(function* () {
      const threadRows = yield* sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_threads
          WHERE thread_id = ${threadId}
        `;
      if (threadRows[0] === undefined) {
        return yield* new ProjectionStoreThreadNotFoundError({ threadId });
      }
      const [
        thread,
        runRows,
        attemptRows,
        nodeRows,
        subagentRows,
        providerSessionRows,
        providerThreadRows,
        providerTurnRows,
        runtimeRequestRows,
        messageRows,
        turnItemRows,
      ] = yield* Effect.all([
        decodeThreadPayload(threadRows[0].payload_json),
        sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_runs AS run
            WHERE run.thread_id = ${threadId}
              AND (
                run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                OR run.run_id = (
                  SELECT latest.run_id FROM orchestration_v2_projection_runs AS latest
                  WHERE latest.thread_id = ${threadId}
                  ORDER BY latest.ordinal DESC LIMIT 1
                )
                -- Retain the latest run for each provider thread with lost
                -- background work, including owners used before a handoff.
                OR run.run_id IN (
                  SELECT (
                    SELECT ended.run_id FROM orchestration_v2_projection_runs AS ended
                    WHERE ended.thread_id = ${threadId}
                      AND ended.provider_thread_id = roster.provider_thread_id
                      AND ended.status NOT IN ('queued', 'rolled_back')
                      -- A run that never started (see neverStarted) owns no work.
                      AND NOT (
                        json_type(ended.payload_json, '$.startedAt') = 'null'
                        AND json_type(ended.payload_json, '$.restartContinuationOfRunId') IS NULL
                      )
                    ORDER BY ended.completed_at IS NULL DESC, ended.completed_at DESC,
                      ended.ordinal DESC
                    LIMIT 1
                  )
                  FROM orchestration_v2_projection_provider_threads AS roster
                  WHERE roster.thread_id = ${threadId}
                    AND CASE WHEN json_valid(roster.payload_json)
                      THEN json_array_length(roster.payload_json, '$.pendingBackgroundTasks') > 0
                      ELSE 0 END
                )
                OR run.run_id IN (
                  SELECT item.run_id FROM orchestration_v2_projection_turn_items AS item
                  WHERE item.thread_id = ${threadId}
                    AND item.type IN ('command_execution', 'dynamic_tool', 'subagent')
                    AND item.status IN ('pending', 'running', 'waiting')
                    AND item.run_id IS NOT NULL
                )
              )
            ORDER BY run.ordinal ASC
          `,
        sql<PayloadRow>`
            SELECT attempt.payload_json
            FROM orchestration_v2_projection_run_attempts AS attempt
            WHERE attempt.thread_id = ${threadId}
              AND attempt.run_id IN (
                SELECT run_id FROM orchestration_v2_projection_runs
                WHERE thread_id = ${threadId}
                  AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
              )
            ORDER BY attempt.run_id ASC, attempt.attempt_ordinal ASC
          `,
        sql<PayloadRow>`
            SELECT node.payload_json FROM orchestration_v2_projection_nodes AS node
            WHERE node.thread_id = ${threadId}
              AND node.status IN ('pending', 'starting', 'running', 'waiting')
              AND (
                (node.run_id IS NULL AND node.kind = 'root_turn')
                OR node.run_id IN (
                  SELECT run_id FROM orchestration_v2_projection_runs
                  WHERE thread_id = ${threadId}
                    AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                )
                OR node.node_id IN (
                  SELECT item.node_id FROM orchestration_v2_projection_turn_items AS item
                  WHERE item.thread_id = ${threadId}
                    AND item.type IN ('command_execution', 'dynamic_tool', 'subagent')
                    AND item.status IN ('pending', 'running', 'waiting')
                )
                OR node.node_id IN (
                  SELECT json_extract(item.payload_json, '$.subagentId')
                  FROM orchestration_v2_projection_turn_items AS item
                  WHERE item.thread_id = ${threadId} AND item.type = 'subagent'
                    AND item.status IN ('pending', 'running', 'waiting')
                )
                OR node.node_id IN (
                  SELECT subagent_id FROM orchestration_v2_projection_subagents
                  WHERE thread_id = ${threadId} AND origin = 'provider_native'
                    AND status IN ('pending', 'running', 'waiting')
                )
              )
            ORDER BY COALESCE(node.started_at, ''), node.node_id ASC
          `,
        sql<PayloadRow>`
            SELECT subagent.payload_json FROM orchestration_v2_projection_subagents AS subagent
            WHERE subagent.thread_id = ${threadId}
              AND subagent.status IN ('pending', 'starting', 'running', 'waiting')
              AND (
                subagent.origin = 'provider_native'
                OR subagent.run_id IN (
                  SELECT run_id FROM orchestration_v2_projection_runs
                  WHERE thread_id = ${threadId}
                    AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                )
                OR subagent.subagent_id IN (
                  SELECT json_extract(item.payload_json, '$.subagentId')
                  FROM orchestration_v2_projection_turn_items AS item
                  WHERE item.thread_id = ${threadId} AND item.type = 'subagent'
                    AND item.status IN ('pending', 'running', 'waiting')
                )
              )
            ORDER BY COALESCE(subagent.started_at, ''), subagent.subagent_id ASC
          `,
        sql<PayloadRow>`
            SELECT session.payload_json
            FROM orchestration_v2_projection_provider_sessions AS session
            WHERE (
                session.provider_session_id IN (
                  SELECT binding.provider_session_id
                  FROM orchestration_v2_projection_provider_session_bindings AS binding
                  WHERE binding.thread_id = ${threadId}
                )
                AND (
                  session.status NOT IN ('stopped', 'error')
                  OR session.provider_session_id IN (
                    SELECT provider_thread.provider_session_id
                    FROM orchestration_v2_projection_provider_threads AS provider_thread
                    WHERE provider_thread.provider_thread_id IN (
                      SELECT run.provider_thread_id
                      FROM orchestration_v2_projection_runs AS run
                      WHERE run.thread_id = ${threadId}
                        AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                    )
                  )
                )
              )
              -- This thread detached it, which keeps its status. Its process
              -- did not outlive the server either, so recovery stops it.
              OR (
                session.thread_id = ${threadId}
                AND session.status NOT IN ('stopped', 'error')
                AND NOT EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_provider_session_bindings AS binding
                  WHERE binding.provider_session_id = session.provider_session_id
                )
              )
            ORDER BY session.updated_at ASC, session.provider_session_id ASC
          `,
        sql<PayloadRow>`
            SELECT provider_thread.payload_json
            FROM orchestration_v2_projection_provider_threads AS provider_thread
            WHERE (
                provider_thread.thread_id = ${threadId}
                OR EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_nodes AS owner
                  WHERE owner.node_id = provider_thread.owner_node_id
                    AND owner.thread_id = ${threadId}
                )
                OR EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_subagents AS subagent
                  WHERE subagent.provider_thread_id = provider_thread.provider_thread_id
                    AND subagent.thread_id = ${threadId}
                )
              )
              AND (
                provider_thread.status = 'active'
                OR CASE WHEN json_valid(provider_thread.payload_json)
                  THEN json_array_length(provider_thread.payload_json, '$.pendingBackgroundTasks') > 0
                  ELSE 0 END
                OR provider_thread.provider_thread_id IN (
                  SELECT run.provider_thread_id FROM orchestration_v2_projection_runs AS run
                  WHERE run.thread_id = ${threadId}
                    AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                )
                OR provider_thread.provider_thread_id IN (
                  SELECT item.provider_thread_id
                  FROM orchestration_v2_projection_turn_items AS item
                  WHERE item.thread_id = ${threadId}
                    AND item.status IN ('pending', 'running', 'waiting')
                )
                -- A native subagent's item names its own provider thread; the
                -- run that waits on it (see awaitingProviderThreadId) is woken.
                OR provider_thread.provider_thread_id IN (
                  SELECT run.provider_thread_id
                  FROM orchestration_v2_projection_turn_items AS item
                  JOIN orchestration_v2_projection_runs AS run ON run.run_id = item.run_id
                  WHERE item.thread_id = ${threadId}
                    AND item.status IN ('pending', 'running', 'waiting')
                )
              )
            ORDER BY COALESCE(provider_thread.first_run_ordinal, 0), provider_thread.provider_thread_id ASC
          `,
        sql<PayloadRow>`
            SELECT provider_turn.payload_json
            FROM orchestration_v2_projection_provider_turns AS provider_turn
            WHERE provider_turn.thread_id = ${threadId}
              AND provider_turn.status IN ('pending', 'starting', 'running', 'waiting')
              AND provider_turn.run_attempt_id IN (
                SELECT attempt_id FROM orchestration_v2_projection_run_attempts
                WHERE thread_id = ${threadId}
                  AND run_id IN (
                    SELECT run_id FROM orchestration_v2_projection_runs
                    WHERE thread_id = ${threadId}
                      AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                  )
              )
            ORDER BY provider_turn.provider_thread_id ASC, provider_turn.ordinal ASC
          `,
        sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_runtime_requests
            WHERE thread_id = ${threadId} AND status = 'pending'
            ORDER BY created_at ASC, runtime_request_id ASC
          `,
        sql<PayloadRow>`
            SELECT message.payload_json FROM orchestration_v2_projection_messages AS message
            WHERE message.thread_id = ${threadId} AND message.streaming = 1
              AND message.run_id IN (
                SELECT run_id FROM orchestration_v2_projection_runs
                WHERE thread_id = ${threadId}
                  AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
              )
            ORDER BY message.created_at ASC, message.message_id ASC
          `,
        sql<PayloadRow>`
            SELECT item.payload_json FROM orchestration_v2_projection_turn_items AS item
            WHERE item.thread_id = ${threadId}
              AND item.status IN ('pending', 'running', 'waiting')
              AND (
                item.run_id IN (
                  SELECT run_id FROM orchestration_v2_projection_runs
                  WHERE thread_id = ${threadId}
                    AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                )
                OR item.type IN ('command_execution', 'dynamic_tool', 'subagent')
                OR (
                  item.run_id IS NULL
                  AND item.node_id IN (
                    SELECT node_id FROM orchestration_v2_projection_nodes
                    WHERE thread_id = ${threadId}
                      AND run_id IS NULL
                      AND kind = 'root_turn'
                      AND status IN ('pending', 'running', 'waiting')
                  )
                )
              )
            ORDER BY item.ordinal ASC, item.turn_item_id ASC
          `,
      ]);
      const [
        runs,
        attempts,
        nodes,
        subagents,
        providerSessions,
        providerThreads,
        providerTurns,
        runtimeRequests,
        messages,
        turnItems,
      ] = yield* Effect.all([
        decodeRows(decodeRunPayload, threadId)(runRows),
        decodeRows(decodeRunAttemptPayload, threadId)(attemptRows),
        decodeRows(decodeNodePayload, threadId)(nodeRows),
        decodeRows(decodeSubagentPayload, threadId)(subagentRows),
        decodeRows(decodeProviderSessionPayload, threadId)(providerSessionRows),
        decodeRows(decodeProviderThreadPayload, threadId)(providerThreadRows),
        decodeRows(decodeProviderTurnPayload, threadId)(providerTurnRows),
        decodeRows(decodeRuntimeRequestPayload, threadId)(runtimeRequestRows),
        decodeRows(decodeMessagePayload, threadId)(messageRows),
        decodeRows(decodeTurnItemPayload, threadId)(turnItemRows),
      ]);
      return {
        thread,
        runs,
        attempts,
        nodes,
        subagents,
        providerSessions,
        providerThreads,
        providerTurns,
        runtimeRequests,
        messages,
        turnItems,
      } satisfies ProjectionRuntimeRecoveryState;
    }).pipe(
      Effect.mapError((cause) =>
        isProjectionStoreThreadNotFoundError(cause)
          ? cause
          : new ProjectionStoreReadError({ threadId, cause }),
      ),
    );

  const getThread: ProjectionStoreV2Shape["getThread"] = (threadId) =>
    Effect.gen(function* () {
      const rows = yield* sql<PayloadRow>`
        SELECT payload_json FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId}
      `;
      if (rows[0] === undefined) {
        return yield* new ProjectionStoreThreadNotFoundError({ threadId });
      }
      return yield* decodeThreadPayload(rows[0].payload_json);
    }).pipe(
      Effect.mapError((cause) =>
        isProjectionStoreThreadNotFoundError(cause)
          ? cause
          : new ProjectionStoreReadError({ threadId, cause }),
      ),
    );

  const requireThread = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const rows = yield* sql<{ readonly thread_id: string }>`
      SELECT thread_id FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId} LIMIT 1
    `;
      if (rows.length === 0) return yield* new ProjectionStoreThreadNotFoundError({ threadId });
    });
  const controlReadError = (threadId: ThreadId) => (cause: unknown) =>
    isProjectionStoreThreadNotFoundError(cause)
      ? cause
      : new ProjectionStoreReadError({ threadId, cause });

  const getPendingNativeUserInputs: ProjectionStoreV2Shape["getPendingNativeUserInputs"] = (
    threadId,
    providerTurnId,
  ) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<PayloadRow>`
        SELECT payload_json FROM orchestration_v2_projection_runtime_requests
        WHERE thread_id = ${threadId} AND provider_turn_id = ${providerTurnId}
          AND kind = 'user_input' AND status = 'pending'
      `;
          const runtimeRequests = (yield* decodeRows(
            decodeRuntimeRequestPayload,
            threadId,
          )(rows)).filter((request) => request.responseCapability.type !== "message");
          if (runtimeRequests.length === 0) return { runtimeRequests, nodes: [], turnItems: [] };
          const nodeRows = yield* sql<PayloadRow>`
        SELECT payload_json FROM orchestration_v2_projection_nodes
        WHERE thread_id = ${threadId} AND ${sql.in(
          "node_id",
          runtimeRequests.map((request) => request.nodeId),
        )}
      `;
          const itemRows = yield* sql<PayloadRow>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${threadId} AND provider_turn_id = ${providerTurnId}
          AND type = 'user_input_request'
      `;
          const requestIds = new Set(runtimeRequests.map((request) => request.id));
          return {
            runtimeRequests,
            nodes: yield* decodeRows(decodeNodePayload, threadId)(nodeRows),
            turnItems: (yield* decodeRows(decodeTurnItemPayload, threadId)(itemRows)).filter(
              (item) => item.type === "user_input_request" && requestIds.has(item.requestId),
            ),
          };
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getPlan: ProjectionStoreV2Shape["getPlan"] = (threadId, planId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireThread(threadId);
          const rows =
            yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_plans
        WHERE thread_id = ${threadId} AND plan_id = ${planId}`;
          return rows[0] === undefined
            ? undefined
            : yield* decodePlanPayload(rows[0].payload_json);
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const hasUnpairedRunInterruptRequest: ProjectionStoreV2Shape["hasUnpairedRunInterruptRequest"] =
    (threadId, requestId, resultId) =>
      Effect.gen(function* () {
        const rows = yield* sql<{ pending: number }>`
      SELECT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${threadId} AND turn_item_id = ${requestId}
      ) AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${threadId} AND turn_item_id = ${resultId}
      ) AS pending
    `;
        return rows[0]?.pending === 1;
      }).pipe(Effect.mapError(controlReadError(threadId)));

  const isNodeStored: ProjectionStoreV2Shape["isNodeStored"] = (node) =>
    Effect.gen(function* () {
      const payloadJson = yield* encodeNodePayload(node);
      const rows = yield* sql<PayloadRow>`
        SELECT payload_json FROM orchestration_v2_projection_nodes WHERE node_id = ${node.id}
      `;
      return rows[0]?.payload_json === payloadJson;
    }).pipe(Effect.mapError(controlReadError(node.threadId)));

  const getRuntimeRequest: ProjectionStoreV2Shape["getRuntimeRequest"] = (threadId, requestId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireThread(threadId);
          const rows = yield* sql<PayloadRow>`
        SELECT payload_json FROM orchestration_v2_projection_runtime_requests
        WHERE thread_id = ${threadId} AND runtime_request_id = ${requestId}
      `;
          return rows[0] === undefined
            ? undefined
            : yield* decodeRuntimeRequestPayload(rows[0].payload_json);
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getProviderControlContext: ProjectionStoreV2Shape["getProviderControlContext"] = (
    threadId,
    target,
  ) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireThread(threadId);
          const [threadRows, turnRows, attemptRows, messageRows] = yield* Effect.all([
            sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_provider_threads
          WHERE provider_thread_id = ${target.providerThreadId} AND (
            thread_id = ${threadId}
            OR owner_node_id IN (SELECT node_id FROM orchestration_v2_projection_nodes WHERE thread_id = ${threadId})
            OR provider_thread_id IN (SELECT provider_thread_id FROM orchestration_v2_projection_subagents WHERE thread_id = ${threadId})
          )`,
            sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_provider_turns
          WHERE thread_id = ${threadId} AND provider_turn_id = ${target.providerTurnId}`,
            target.attemptId === undefined
              ? Effect.succeed([] as ReadonlyArray<PayloadRow>)
              : sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_run_attempts
            WHERE thread_id = ${threadId} AND attempt_id = ${target.attemptId}`,
            target.messageId === undefined
              ? Effect.succeed([] as ReadonlyArray<PayloadRow>)
              : sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_messages
            WHERE thread_id = ${threadId} AND message_id = ${target.messageId}`,
          ]);
          const providerThread =
            threadRows[0] === undefined
              ? undefined
              : yield* decodeProviderThreadPayload(threadRows[0].payload_json);
          const providerTurn =
            turnRows[0] === undefined
              ? undefined
              : yield* decodeProviderTurnPayload(turnRows[0].payload_json);
          const attempt =
            attemptRows[0] === undefined
              ? undefined
              : yield* decodeRunAttemptPayload(attemptRows[0].payload_json);
          const message =
            messageRows[0] === undefined
              ? undefined
              : yield* decodeMessagePayload(messageRows[0].payload_json);
          let run: OrchestrationV2Run | undefined;
          if (target.messageId !== undefined && providerTurn !== undefined) {
            const rows =
              yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_runs
          WHERE thread_id = ${threadId} AND json_extract(payload_json, '$.activeAttemptId') IS ${providerTurn.runAttemptId}
          ORDER BY ordinal ASC LIMIT 1`;
            if (rows[0] !== undefined) run = yield* decodeRunPayload(rows[0].payload_json);
          }
          return { providerThread, providerTurn, attempt, message, run };
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getRunningTurnContext: ProjectionStoreV2Shape["getRunningTurnContext"] = (threadId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireThread(threadId);
          const rows =
            yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_runs
        WHERE thread_id = ${threadId} AND status = 'running' ORDER BY ordinal ASC LIMIT 1`;
          const run =
            rows[0] === undefined ? undefined : yield* decodeRunPayload(rows[0].payload_json);
          if (run === undefined)
            return { run, providerThread: undefined, providerTurn: undefined };
          const threadRows =
            yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_provider_threads WHERE provider_thread_id = ${run.providerThreadId}`;
          const turnRows =
            yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_provider_turns
        WHERE provider_thread_id = ${run.providerThreadId}
          AND run_attempt_id = ${run.activeAttemptId}
          AND node_id = ${run.rootNodeId}
          AND status = 'running'`;
          return {
            run,
            providerThread:
              threadRows[0] === undefined
                ? undefined
                : yield* decodeProviderThreadPayload(threadRows[0].payload_json),
            providerTurn:
              turnRows[0] === undefined
                ? undefined
                : yield* decodeProviderTurnPayload(turnRows[0].payload_json),
          };
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getThreadProviderContext: ProjectionStoreV2Shape["getThreadProviderContext"] = (
    threadId,
    targetInstanceId,
  ) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const thread = yield* getThread(threadId);
          const sessionRows = yield* sql<PayloadRow>`
        SELECT session.payload_json FROM orchestration_v2_projection_provider_sessions AS session
        JOIN orchestration_v2_projection_provider_session_bindings AS binding
          ON binding.provider_session_id = session.provider_session_id
        WHERE binding.thread_id = ${threadId}
        ORDER BY session.updated_at ASC, session.provider_session_id ASC
      `;
          const threadRows =
            targetInstanceId === undefined
              ? []
              : yield* sql<PayloadRow>`
        SELECT payload_json FROM orchestration_v2_projection_provider_threads
        WHERE provider_thread_id = ${thread.activeProviderThreadId}
           OR provider_thread_id = (
             SELECT provider_thread_id FROM orchestration_v2_projection_provider_threads
             WHERE thread_id = ${threadId} AND owner_node_id IS NULL
               AND provider_instance_id = ${targetInstanceId}
             ORDER BY updated_at DESC, provider_thread_id ASC LIMIT 1
           )
        ORDER BY updated_at ASC, provider_thread_id ASC
      `;
          return {
            thread,
            providerSessions: yield* decodeRows(
              decodeProviderSessionPayload,
              threadId,
            )(sessionRows),
            providerThreads: yield* decodeRows(decodeProviderThreadPayload, threadId)(threadRows),
          };
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getRuntimeResponseContext: ProjectionStoreV2Shape["getRuntimeResponseContext"] = (
    threadId,
    requestId,
  ) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireThread(threadId);
          const request = yield* getRuntimeRequest(threadId, requestId);
          if (request === undefined)
            return { request, node: undefined, item: undefined, session: undefined };
          const nodeRows =
            yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_nodes
        WHERE thread_id = ${threadId} AND node_id = ${request.nodeId}`;
          const itemRows =
            yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${threadId} AND node_id = ${request.nodeId} AND type IN ('approval_request', 'user_input_request')
          AND json_extract(payload_json, '$.requestId') = ${requestId}
        ORDER BY ordinal ASC LIMIT 1`;
          const sessionRows =
            request.responseCapability.type !== "live"
              ? []
              : yield* sql<PayloadRow>`
        SELECT session.payload_json FROM orchestration_v2_projection_provider_sessions AS session
        JOIN orchestration_v2_projection_provider_session_bindings AS binding
          ON binding.provider_session_id = session.provider_session_id
        WHERE binding.thread_id = ${threadId} AND session.provider_session_id = ${request.responseCapability.providerSessionId}`;
          return {
            request,
            node:
              nodeRows[0] === undefined
                ? undefined
                : yield* decodeNodePayload(nodeRows[0].payload_json),
            item:
              itemRows[0] === undefined
                ? undefined
                : yield* decodeTurnItemPayload(itemRows[0].payload_json),
            session:
              sessionRows[0] === undefined
                ? undefined
                : yield* decodeProviderSessionPayload(sessionRows[0].payload_json),
          };
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getCheckpointContext: ProjectionStoreV2Shape["getCheckpointContext"] = (threadId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const threads = yield* sql<{ readonly thread_id: string }>`
          SELECT thread_id FROM orchestration_v2_projection_threads
          WHERE thread_id = ${threadId} LIMIT 1
        `;
          if (threads.length === 0) {
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          }
          // Checkpoint diffs need no transcript or fork ancestry. Select just the
          // metadata columns so large run/checkpoint JSON payloads stay in SQLite.
          const [runs, checkpointScopes, checkpoints] = yield* Effect.all([
            sql`
            SELECT run_id AS id, ordinal, status
            FROM orchestration_v2_projection_runs
            WHERE thread_id = ${threadId}
            ORDER BY ordinal ASC
          `,
            sql`
            SELECT scope_id AS id, run_id AS "runId", kind,
              json_extract(payload_json, '$.cwd') AS cwd
            FROM orchestration_v2_projection_checkpoint_scopes
            WHERE thread_id = ${threadId}
            ORDER BY ordinal_within_parent ASC, scope_id ASC
          `,
            sql`
            SELECT scope_id AS "scopeId", run_id AS "runId",
              app_run_ordinal AS "appRunOrdinal", status,
              json_extract(payload_json, '$.ref') AS ref
            FROM orchestration_v2_projection_checkpoints
            WHERE thread_id = ${threadId}
            ORDER BY scope_id ASC, ordinal_within_scope ASC
          `,
          ]);
          return yield* decodeCheckpointContext({ runs, checkpointScopes, checkpoints });
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      );

  const getCheckpointCaptureContext: ProjectionStoreV2Shape["getCheckpointCaptureContext"] = (
    threadId,
    target,
  ) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireThread(threadId);
          const runRows = yield* sql<PayloadRow>`
        SELECT payload_json FROM orchestration_v2_projection_runs
        WHERE thread_id = ${threadId} AND run_id = ${target.runId}`;
          const run =
            runRows[0] === undefined
              ? undefined
              : yield* decodeRunPayload(runRows[0].payload_json);
          const [nodeRows, scopeRows, providerRows, readyRows] = yield* Effect.all([
            sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_nodes
          WHERE thread_id = ${threadId} AND node_id = ${run?.rootNodeId ?? null}`,
            sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes
          WHERE thread_id = ${threadId} AND scope_id = ${target.scopeId}`,
            sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_provider_threads
          WHERE provider_thread_id = ${run?.providerThreadId ?? null}
            AND (thread_id = ${threadId}
              OR owner_node_id IN (SELECT node_id FROM orchestration_v2_projection_nodes WHERE thread_id = ${threadId})
              OR provider_thread_id IN (SELECT provider_thread_id FROM orchestration_v2_projection_subagents WHERE thread_id = ${threadId}))`,
            sql<{ readonly ordinal: number }>`SELECT ordinal_within_scope AS ordinal
          FROM orchestration_v2_projection_checkpoints
          WHERE thread_id = ${threadId} AND scope_id = ${target.scopeId} AND status = 'ready'`,
          ]);
          return {
            run,
            rootNode:
              nodeRows[0] === undefined
                ? undefined
                : yield* decodeNodePayload(nodeRows[0].payload_json),
            scope:
              scopeRows[0] === undefined
                ? undefined
                : yield* decodeCheckpointScopePayload(scopeRows[0].payload_json),
            providerThread:
              providerRows[0] === undefined
                ? undefined
                : yield* decodeProviderThreadPayload(providerRows[0].payload_json),
            readyCheckpointOrdinals: readyRows.map(({ ordinal }) => ordinal),
          };
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getRunMessage: ProjectionStoreV2Shape["getRunMessage"] = (threadId, runId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireThread(threadId);
          const rows = yield* sql<PayloadRow>`
        SELECT message.payload_json FROM orchestration_v2_projection_messages AS message
        JOIN orchestration_v2_projection_runs AS run
          ON message.message_id = json_extract(run.payload_json, '$.userMessageId')
        WHERE run.thread_id = ${threadId} AND run.run_id = ${runId}
          AND message.thread_id = ${threadId}`;
          return rows[0] === undefined
            ? undefined
            : yield* decodeMessagePayload(rows[0].payload_json);
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const canStartQueuedRun: ProjectionStoreV2Shape["canStartQueuedRun"] = (threadId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireThread(threadId);
          const rows = yield* sql<{ readonly ready: number }>`
        SELECT 1 AS ready FROM orchestration_v2_projection_threads AS thread
        WHERE thread.thread_id = ${threadId} AND thread.archived_at IS NULL AND thread.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM orchestration_v2_projection_runs
            WHERE thread_id = ${threadId} AND status = 'queued')
          AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs
            WHERE thread_id = ${threadId}
              AND (status IN ('preparing', 'starting', 'running', 'waiting')
                OR (status = 'queued' AND json_extract(payload_json, '$.queueHeld') = 1)))`;
          return rows.length > 0;
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getMessageCount: ProjectionStoreV2Shape["getMessageCount"] = (threadId) =>
    sql<{
      count: number;
    }>`SELECT COUNT(*) AS count FROM orchestration_v2_projection_messages WHERE thread_id = ${threadId}`.pipe(
      Effect.map((rows) => rows[0]?.count ?? 0),
      Effect.mapError(controlReadError(threadId)),
    );
  const getRunCount: ProjectionStoreV2Shape["getRunCount"] = (threadId) =>
    sql<{
      count: number;
    }>`SELECT COUNT(*) AS count FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}`.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => rows[0]?.count ?? 0),
      Effect.mapError(controlReadError(threadId)),
    );
  const getNextTurnItemOrdinal: ProjectionStoreV2Shape["getNextTurnItemOrdinal"] = (threadId) =>
    sql<{ ordinal: number | null }>`SELECT MAX(ordinal) AS ordinal
      FROM orchestration_v2_projection_turn_items WHERE thread_id = ${threadId}`.pipe(
      Effect.map((rows) => (rows[0]?.ordinal ?? 0) + 1),
      Effect.mapError(controlReadError(threadId)),
    );

  const getTurnItem: ProjectionStoreV2Shape["getTurnItem"] = ({ threadId, itemId }) =>
    sql<{ payload_json: string }>`SELECT payload_json
      FROM orchestration_v2_projection_turn_items
      WHERE turn_item_id = ${itemId} AND thread_id = ${threadId}`.pipe(
      Effect.flatMap((rows) =>
        rows[0] === undefined
          ? Effect.succeed(null)
          : decodeTurnItemPayload(rows[0].payload_json),
      ),
      Effect.mapError(controlReadError(threadId)),
    );

  // One row per confirmed native attempt, never overwritten by later item updates.
  const getNativeAttemptObservations: ProjectionStoreV2Shape["getNativeAttemptObservations"] = (threadId, runId) =>
    sql<{
      item_id: string;
      source: NativeAttemptReceipts["items"][number]["source"];
      action: NativeAttemptReceipts["items"][number]["action"];
      tool: typeof nativeFailureToolNames[number] | null;
      observed_at: string;
      exit_code: number | null;
      total: number;
    }>`
      SELECT item_id, source, action, tool, observed_at, exit_code, COUNT(*) OVER () AS total
      FROM orchestration_v2_native_attempt_receipts
      WHERE thread_id = ${threadId} AND run_id = ${runId}
      ORDER BY observed_at DESC, ordinal DESC, item_id DESC LIMIT ${NATIVE_FAILURE_EVIDENCE_LIMIT}
    `.pipe(
      Effect.map((rows) => ({
        total: rows[0]?.total ?? 0,
        items: rows.toReversed().map((row) => ({
          itemId: TurnItemId.make(row.item_id),
          source: row.source,
          outcome: "failed" as const,
          action: row.action,
          ...(row.tool ? { tool: row.tool } : {}),
          observedAt: row.observed_at,
          ...(row.exit_code === null ? {} : { exitCode: row.exit_code }),
        })),
      })),
      Effect.mapError(controlReadError(threadId)),
    );

  const getNativeFailureEvidence: ProjectionStoreV2Shape["getNativeFailureEvidence"] = (threadId, runId) =>
    sql<{
      item_id: string;
      kind: NativeFailureEvidence["items"][number]["kind"];
      exit_code: number | null;
      request_id: string | null;
      status: string;
      tool: typeof nativeFailureToolNames[number] | null;
      total: number;
    }>`
      WITH current_items AS (
        SELECT item.turn_item_id AS item_id, item.ordinal, item.status,
          json_extract(item.payload_json, '$.exitCode') AS exit_code, request.runtime_request_id AS request_id,
          CASE WHEN item.type = 'dynamic_tool'
            AND json_extract(item.payload_json, '$.toolName') IN (SELECT value FROM json_each(${JSON.stringify(nativeFailureToolNames)}))
            THEN json_extract(item.payload_json, '$.toolName') END AS tool,
          CASE
            WHEN item.type = 'command_execution' AND item.status IN ('failed', 'completed')
              AND (item.status = 'failed' OR json_extract(item.payload_json, '$.exitCode') <> 0) THEN 'command'
            WHEN item.type = 'dynamic_tool' AND item.status = 'failed' THEN 'tool'
            WHEN item.type = 'approval_request' AND request.status = 'resolved'
              AND json_extract(request.payload_json, '$.decision') = 'decline' THEN 'approval-declined'
            WHEN item.type = 'error' AND (
              item.status = 'failed' OR (item.status = 'completed' AND json_type(item.payload_json, '$.retry') = 'object')
            ) THEN 'provider'
          END AS kind
        FROM orchestration_v2_projection_turn_items item
        LEFT JOIN orchestration_v2_projection_runtime_requests request
          ON item.type = 'approval_request' AND request.thread_id = item.thread_id
          AND request.runtime_request_id = json_extract(item.payload_json, '$.requestId')
        WHERE item.thread_id = ${threadId} AND item.run_id = ${runId}
          AND item.type IN ('command_execution', 'dynamic_tool', 'approval_request', 'error')
      ), observations AS (
        SELECT item_id, ordinal, status, exit_code, request_id, tool, kind
        FROM current_items WHERE kind IS NOT NULL
        UNION ALL
        SELECT receipt.item_id, receipt.ordinal, 'failed', receipt.exit_code, NULL, receipt.tool, receipt.action
        FROM orchestration_v2_native_attempt_receipts receipt
        WHERE receipt.thread_id = ${threadId} AND receipt.run_id = ${runId}
          AND NOT EXISTS (SELECT 1 FROM current_items item WHERE item.item_id = receipt.item_id AND item.kind IS NOT NULL)
      )
      SELECT item_id, kind, exit_code, request_id, status, tool, COUNT(*) OVER () AS total
      FROM observations
      ORDER BY ordinal DESC, item_id DESC LIMIT ${NATIVE_FAILURE_EVIDENCE_LIMIT}
    `.pipe(
      Effect.map((rows): NativeFailureEvidence | undefined => {
        if (!rows.length) return undefined;
        return {
          runId,
          total: rows[0]!.total,
          items: rows.toReversed().map((row) => {
            const itemId = TurnItemId.make(row.item_id);
            switch (row.kind) {
              case "command": return { itemId, kind: row.kind, exitCode: row.exit_code };
              case "tool": return { itemId, kind: row.kind, ...(row.tool ? { tool: row.tool } : {}) };
              case "approval-declined": return { itemId, kind: row.kind, requestId: RuntimeRequestId.make(row.request_id!) };
              case "provider": return { itemId, kind: row.kind, status: row.status === "completed" ? "retry-recovered" : "failed" };
            }
          }),
        };
      }),
      Effect.mapError(controlReadError(threadId)),
    );

  const getThreadAttachmentIds: ProjectionStoreV2Shape["getThreadAttachmentIds"] = (threadId) =>
    Effect.all([
      sql<{ id: string }>`
    SELECT DISTINCT json_extract(attachment.value, '$.id') AS id
    FROM orchestration_v2_projection_messages AS message,
      json_each(message.payload_json, '$.attachments') AS attachment
    WHERE message.thread_id = ${threadId}
  `,
      sql<{ payload_json: string }>`
    SELECT payload_json
    FROM orchestration_v2_projection_turn_items
    WHERE thread_id = ${threadId}
      AND type = 'dynamic_tool'
      AND (payload_json LIKE '%htmlRender%' OR payload_json LIKE ${`%${MCP_APP_OUTPUT_KEY}%`})
  `,
    ]).pipe(
      Effect.map(([messages, renders]) => [
        ...new Set([
          ...messages.map((row) => row.id),
          ...threadHtmlRenderAttachmentIds(
            threadId,
            renders.map((row) => {
              const item = parseEncodedPayload(row.payload_json);
              return {
                toolName: typeof item.toolName === "string" ? item.toolName : null,
                output: item.output,
              };
            }),
          ),
        ]),
      ]),
      Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause })),
    );

  const getThreadRecords: ProjectionStoreV2Shape["getThreadRecords"] = (
    threadId,
    fields,
    filter,
  ) =>
    sql.withTransaction(readCanonicalProjection(threadId, undefined, fields, filter)).pipe(
      NodeSqliteClient.readOnly,
      Effect.map(
        (projection) =>
          Object.fromEntries([
            ["thread", projection.thread],
            ...fields.map((field) => [field, projection[field]]),
          ]) as ProjectionRecords<(typeof fields)[number]>,
      ),
      Effect.mapError(controlReadError(threadId)),
    );

  const getThreadSnapshot: ProjectionStoreV2Shape["getThreadSnapshot"] = (threadId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const projection = yield* getThreadProjection(threadId);
          const rows = yield* sql<{ readonly snapshot_sequence: number | null }>`
          SELECT MAX(sequence) AS snapshot_sequence
          FROM orchestration_events
          WHERE application_event_version = 2
            AND aggregate_kind = 'thread'
            AND stream_id = ${threadId}
        `;
          return {
            schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
            snapshotSequence: rows[0]?.snapshot_sequence ?? 0,
            projection,
          };
        }),
      )
      .pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      );

  type TimelineIndexItem = Pick<
    OrchestrationV2TurnItem,
    "id" | "threadId" | "runId" | "nodeId" | "type"
  > & {
    readonly inputIntent?: Extract<
      OrchestrationV2TurnItem,
      { type: "user_message" }
    >["inputIntent"];
    readonly createdBy?: "user" | "agent" | "system";
    readonly messageId?: MessageId;
    readonly toolName?: string;
    readonly workerReasoning?: "summary" | "thinking";
    readonly privateNotice?: boolean;
    readonly nativeItemRef?: Pick<NonNullable<OrchestrationV2TurnItem["nativeItemRef"]>, "driver" | "nativeId"> | null | undefined;
  };
  type TimelineIndexRow = {
    readonly sourceThreadId: ThreadId;
    readonly sourceItemId: TurnItemId;
    readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
    readonly item: TimelineIndexItem;
    readonly synthetic?: OrchestrationV2TurnItem;
    readonly localOrder?: number | undefined;
  };
  type PositionedTimelineRow = TimelineIndexRow & {
    readonly position: number;
    readonly workerOrder?: number | undefined;
    readonly preloadedPayloadJson?: string | undefined;
  };
  const workerConversationContext = (options: ProjectionTimelinePageOptions) =>
    options.view === "worker-progress" && options.recent && options.beforePosition === undefined &&
    options.itemId === undefined && (options.afterPosition ?? -1) < 0;
  const readTimelineIndex = (
    threadId: ThreadId,
    seen: ReadonlySet<ThreadId>,
    workerProgress = false,
  ): Effect.Effect<
    {
      readonly records: ProjectionRecords<"runs" | "attempts">;
      readonly local: ReadonlyArray<TimelineIndexRow>;
      readonly visible: ReadonlyArray<TimelineIndexRow>;
    },
    ProjectionStoreV2Error
  > =>
    Effect.gen(function* () {
      const records = yield* getThreadRecords(threadId, ["runs", "attempts"]);
      const rows = yield* sql<{
        turn_item_id: string;
        ordinal: number;
        run_id: string | null;
        node_id: string | null;
        type: OrchestrationV2TurnItem["type"];
        input_intent: NonNullable<TimelineIndexItem["inputIntent"]> | null;
        created_by: "user" | "agent" | "system" | null;
        message_id: string | null;
        tool_name: string | null;
        native_driver: ProviderDriverKind | null;
        native_id: string | null;
        worker_reasoning: "summary" | "thinking" | null;
        private_notice: number | null;
      }>`SELECT turn_item_id, ordinal, run_id, node_id, type,
        CASE WHEN type = 'user_message' THEN json_extract(payload_json, '$.inputIntent') END AS input_intent,
        CASE WHEN type = 'user_message' THEN json_extract(payload_json, '$.createdBy') END AS created_by,
        CASE WHEN type IN ('user_message', 'assistant_message') THEN json_extract(payload_json, '$.messageId') END AS message_id,
        CASE WHEN ${workerProgress ? 1 : 0} = 1 AND type = 'dynamic_tool'
          THEN json_extract(payload_json, '$.toolName') END AS tool_name,
        CASE WHEN ${workerProgress ? 1 : 0} = 1 AND type IN ('assistant_message', 'reasoning')
          THEN json_extract(payload_json, '$.nativeItemRef.driver') END AS native_driver,
        CASE WHEN ${workerProgress ? 1 : 0} = 1 AND type IN ('assistant_message', 'reasoning')
          THEN json_extract(payload_json, '$.nativeItemRef.nativeId') END AS native_id,
        CASE WHEN ${workerProgress ? 1 : 0} = 1 AND type = 'reasoning'
          THEN json_extract(payload_json, '$.workerReasoning') END AS worker_reasoning,
        CASE WHEN ${workerProgress ? 1 : 0} = 1 AND type = 'notification'
          THEN json_extract(payload_json, '$.projectUpdate') IN ('note', 'coordination') END AS private_notice
      FROM orchestration_v2_projection_turn_items WHERE thread_id = ${threadId}
      ORDER BY ordinal ASC, turn_item_id ASC`;
      const items: Array<TimelineIndexItem> = rows.map((row) => ({
        id: TurnItemId.make(row.turn_item_id),
        threadId,
        runId: row.run_id === null ? null : RunId.make(row.run_id),
        nodeId: row.node_id === null ? null : NodeId.make(row.node_id),
        type: row.type,
        ...(row.input_intent === null ? {} : { inputIntent: row.input_intent }),
        ...(row.created_by === null ? {} : { createdBy: row.created_by }),
        ...(row.message_id === null ? {} : { messageId: MessageId.make(row.message_id) }),
        ...(row.tool_name === null ? {} : { toolName: row.tool_name }),
        ...(row.worker_reasoning === null ? {} : { workerReasoning: row.worker_reasoning }),
        ...(row.private_notice ? { privateNotice: true } : {}),
        ...(row.native_driver === null || row.native_id === null ? {} : {
          nativeItemRef: { driver: row.native_driver, nativeId: row.native_id },
        }),
      }));
      const local: Array<TimelineIndexRow> = items.map((item, i) => ({
        localOrder: rows[i]?.ordinal,
        sourceThreadId: threadId,
        sourceItemId: item.id,
        visibility: "local",
        item,
      }));
      const isVisible = createOrchestrationV2TurnItemVisibility({
        runs: records.runs,
        attempts: records.attempts,
        items,
      });
      const visible = local.filter((row) => isVisible(row.item));
      const fork = records.thread.forkedFrom;
      if (fork?.type !== "run" || seen.has(fork.threadId)) return { records, local, visible };
      const source = yield* readTimelineIndex(fork.threadId, new Set([...seen, threadId]), workerProgress);
      const sourceRun = source.records.runs.find((run) => run.id === fork.runId);
      let inherited: Array<TimelineIndexRow> = [];
      if (sourceRun !== undefined) {
        const ordinals = new Map(source.records.runs.map((run) => [run.id, run.ordinal]));
        const sourceItems = source.local.map((row) => row.item);
        inherited = [
          ...source.visible.filter(
            (row) => row.item.threadId !== fork.threadId || row.item.type === "fork",
          ),
          ...source.local.filter(
            (row) =>
              !isOrchestrationV2SupersededInterrupt({
                item: row.item,
                attempts: source.records.attempts,
                items: sourceItems,
              }) &&
              isTurnItemAtOrBeforeRun({
                historyOrigin: source.records.thread.historyOrigin,
                itemRunId: row.item.runId,
                runOrdinalById: ordinals,
                sourceRunOrdinal: sourceRun.ordinal,
              }),
          ),
        ].map((row) => ({ ...row, visibility: "inherited" }));
      }
      const marker = makeForkMarkerTurnItem({
        targetProjection: records,
        sourceThreadId: fork.threadId,
        sourceRunId: fork.runId,
      });
      return {
        records,
        local,
        visible: [
          ...inherited,
          {
            sourceThreadId: fork.threadId,
            sourceItemId: marker.id,
            visibility: "synthetic" as const,
            item: marker,
            synthetic: marker,
          },
          ...visible,
        ],
      };
    }).pipe(
      Effect.mapError((cause) =>
        isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
          ? cause
          : new ProjectionStoreReadError({ threadId, cause }),
      ),
    );

  const { searchThread, searchThreadStream } = yield* makeThreadFind((threadId) =>
    readTimelineIndex(threadId, new Set()).pipe(Effect.map((index) => index.visible)),
  );

  // Keep the chosen IDs outermost, so SQLite seeks each payload by ID.
  const readTimelinePayloads = (sources: string) => sql<{
    thread_id: string;
    turn_item_id: string;
    payload_json: string;
  }>`
    SELECT item.thread_id, item.turn_item_id, item.payload_json
    FROM json_each(${sources}) wanted CROSS JOIN orchestration_v2_projection_turn_items item
    ON item.thread_id = json_extract(wanted.value, '$.threadId')
      AND item.turn_item_id = json_extract(wanted.value, '$.id')`;

  const materializeTimelineRows = Effect.fn("ProjectionStore.materializeTimelineRows")(function* (
    threadId: ThreadId,
    rows: ReadonlyArray<PositionedTimelineRow>,
  ) {
    if (rows.length === 0) return [];
    const missingRows = rows.filter(
      (row) => row.synthetic === undefined && row.preloadedPayloadJson === undefined,
    );
    const byIdentity = new Map<string, string>();
    if (missingRows.length > 0) {
      const sources = yield* encodeTimelineSources(
        missingRows.map((row) => ({ threadId: row.sourceThreadId, id: row.sourceItemId })),
      );
      const payloads = yield* readTimelinePayloads(sources);
      for (const row of payloads) {
        byIdentity.set(`${row.thread_id}\0${row.turn_item_id}`, row.payload_json);
      }
    }
    const syncFast = decodeTurnItemPayload.syncFast;
    const result: Array<OrchestrationV2ProjectedTurnItem> = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      let item = row.synthetic;
      if (item === undefined) {
        const payload =
          row.preloadedPayloadJson ?? byIdentity.get(`${row.sourceThreadId}\0${row.sourceItemId}`);
        if (payload === undefined) {
          return yield* new ProjectionStoreReadError({
            threadId,
            cause: "Timeline item disappeared during snapshot",
          });
        }
        item = syncFast?.(payload) ?? (yield* decodeTurnItemPayload(payload));
      }
      result.push({
        position: row.position,
        sourceThreadId: row.sourceThreadId,
        ...(row.workerOrder === undefined ? {} : { workerOrder: row.workerOrder }),
        sourceItemId: row.sourceItemId,
        visibility: row.visibility,
        item,
      });
    }
    return result;
  });

  const materializeTimelinePage = Effect.fn("ProjectionStore.materializeTimelinePage")(function* (
    threadId: ThreadId,
    page: ReadonlyArray<PositionedTimelineRow>,
    earlier?: PositionedTimelineRow,
  ) {
    const items = yield* materializeTimelineRows(threadId, earlier === undefined ? page : [...page, earlier]);
    const earlierConversation = earlier === undefined ? undefined : items.pop();
    return { items, ...(earlierConversation === undefined ? {} : { earlierConversation }) };
  });

  // Keep these candidates in sync with createOrchestrationV2TurnItemVisibility.
  const hasHiddenLocalTimelineRows = (threadId: ThreadId) =>
    sql<{ hidden: number }>`SELECT (
      EXISTS (
        SELECT 1
        FROM orchestration_v2_projection_runs AS run
        CROSS JOIN orchestration_v2_projection_turn_items AS item
          INDEXED BY orchestration_v2_projection_turn_items_thread_run_idx
          ON item.thread_id = run.thread_id AND item.run_id = run.run_id
        WHERE run.thread_id = ${threadId} AND run.status IN ('rolled_back', 'cancelled')
          AND (run.status = 'rolled_back' OR (item.type = 'user_message'
            AND json_extract(item.payload_json, '$.inputIntent') = 'queued_turn'))
      ) OR EXISTS (
        SELECT 1
        FROM orchestration_v2_projection_run_attempts AS attempt
        CROSS JOIN orchestration_v2_projection_turn_items AS item
          INDEXED BY orchestration_v2_projection_turn_items_thread_run_idx
          ON item.thread_id = attempt.thread_id AND item.run_id = attempt.run_id
        WHERE attempt.thread_id = ${threadId} AND attempt.status = 'superseded'
          AND item.node_id = attempt.root_node_id AND item.type = 'run_interrupt_result'
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_turn_items AS request
            WHERE request.thread_id = item.thread_id AND request.run_id = item.run_id
              AND request.type = 'run_interrupt_request'
          )
      )
    ) AS hidden`.pipe(Effect.map(([row]) => row?.hidden !== 0));

  type IndexedHistoryRow = PositionedTimelineRow & {
    readonly canonicalPosition: number;
    readonly preloadedPayloadJson?: string | undefined;
  };

  // Adapted from T3 Code (MIT), 1d26e2e6fc: seek from the cursor identity
  // and read just the omitted prefix facts that affect turn boundaries.
  const readLocalOlderHistory = Effect.fn("ProjectionStore.readLocalOlderHistory")(function* (
    threadId: ThreadId,
    cursor: ReturnType<typeof decodeThreadHistoryCursor>,
  ) {
    if (cursor.st !== threadId) return null;
    const [anchor] = yield* sql<{ ordinal: number }>`
      SELECT ordinal FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId} AND turn_item_id = ${cursor.si}`;
    if (!anchor) return null;

    const [rankRows, newestFirst] = yield* Effect.all(
      [
        sql<{ count: number }>`
          SELECT COUNT(*) AS count FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId} AND (ordinal, turn_item_id) < (${anchor.ordinal}, ${cursor.si})`,
        sql<{
          turn_item_id: string;
          ordinal: number;
          type: TimelineIndexItem["type"];
          run_id: string | null;
          input_intent: TimelineIndexItem["inputIntent"] | null;
          created_by: TimelineIndexItem["createdBy"] | null;
          payload_json: string;
        }>`
          SELECT turn_item_id, ordinal, type, run_id,
            CASE WHEN type = 'user_message' THEN json_extract(payload_json, '$.inputIntent') END AS input_intent,
            CASE WHEN type = 'user_message' THEN json_extract(payload_json, '$.createdBy') END AS created_by,
            payload_json
          FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId} AND (ordinal, turn_item_id) <= (${anchor.ordinal}, ${cursor.si})
          ORDER BY ordinal DESC, turn_item_id DESC
          LIMIT ${THREAD_HISTORY_PAGE_POLICY.maxTurnItems + 2}`,
      ],
      { concurrency: "unbounded" },
    );
    const rank = rankRows[0];
    // One extra older row keeps hasMoreHistory exact even when the page fills its budget.
    const rows = [...newestFirst].reverse();
    const first = rows[0]!;
    const base = (rank?.count ?? 0) + 1 - rows.length;
    const indexed: IndexedHistoryRow[] = rows.map((row, offset) => {
      const id = TurnItemId.make(row.turn_item_id);
      const position = base + offset;
      return {
        position, canonicalPosition: position, sourceThreadId: threadId, sourceItemId: id,
        visibility: "local",
        preloadedPayloadJson: row.payload_json,
        item: {
          id, threadId, type: row.type, runId: row.run_id === null ? null : RunId.make(row.run_id), nodeId: null,
          ...(row.input_intent == null ? {} : { inputIntent: row.input_intent }),
          ...(row.created_by == null ? {} : { createdBy: row.created_by }),
        },
      };
    });
    const startedRuns = new Set<string>();
    if (base === 0) return { indexed, prefix: { hasUserTurn: false, startedRuns } };
    const wakes = new Set(rows.flatMap((row) =>
      row.type === "notification" && row.run_id !== null ? [row.run_id] : []));
    const [olderUserRows, started] = yield* Effect.all(
      [
        sql`
          SELECT 1 FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId} AND type = 'user_message'
            AND (ordinal, turn_item_id) < (${first.ordinal}, ${first.turn_item_id})
            AND json_extract(payload_json, '$.inputIntent') IN ('turn_start', 'queued_turn')
            AND json_extract(payload_json, '$.createdBy') = 'user'
          LIMIT 1`,
        wakes.size > 0
          ? sql<{ run_id: string }>`
              SELECT wanted.value AS run_id FROM json_each(${encodeIdList([...wakes])}) AS wanted
              WHERE EXISTS (
                SELECT 1 FROM orchestration_v2_projection_turn_items AS item
                WHERE item.thread_id = ${threadId} AND item.run_id = wanted.value
                  AND item.type IN ('user_message', 'notification')
                  AND (item.ordinal, item.turn_item_id) < (${first.ordinal}, ${first.turn_item_id})
              )`
          : Effect.succeed([] as ReadonlyArray<{ run_id: string }>),
      ],
      { concurrency: "unbounded" },
    );
    const olderUser = olderUserRows[0];
    for (const row of started) startedRuns.add(row.run_id);
    return { indexed, prefix: { hasUserTurn: olderUser !== undefined, startedRuns } };
  });

  const getThreadHistoryPage: ProjectionStoreV2Shape["getThreadHistoryPage"] = (
    threadId,
    cursor,
    throughEntryId,
    conversationOnly,
  ) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const decoded = yield* Effect.try({
            try: () => decodeThreadHistoryCursor(cursor),
            catch: (cause) => new ProjectionStoreReadError({ threadId, cause }),
          });
          const [threadRows, hiddenRows, revisions] = yield* Effect.all(
            [
              sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}`,
              throughEntryId === undefined
                ? hasHiddenLocalTimelineRows(threadId)
                : Effect.succeed(true),
              sql<{ sequence: number }>`SELECT COALESCE(MAX(sequence), 0) AS sequence
                FROM orchestration_events WHERE application_event_version = 2
                AND aggregate_kind = 'thread' AND stream_id = ${threadId}`,
            ],
            { concurrency: "unbounded" },
          );
          if (threadRows[0] === undefined) {
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          }
          const thread = yield* decodeThreadPayload(threadRows[0].payload_json);
          if (thread.deletedAt !== null)
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          const local =
            throughEntryId === undefined && thread.forkedFrom?.type !== "run" && !hiddenRows
              ? yield* readLocalOlderHistory(threadId, decoded)
              : null;
          const snapshotSequence = revisions[0]?.sequence ?? 0;
          const indexed: ReadonlyArray<IndexedHistoryRow> =
            local?.indexed ??
            (yield* readTimelineIndex(threadId, new Set())).visible.map((row, position) => ({
              ...row,
              position,
              canonicalPosition: position,
            }));
          const selection = yield* Effect.try({
            try: () => {
              const policy = olderHistoryPagePolicy({ items: indexed, cursor, throughEntryId });
              const page = selectHistoryPageFromCursor({
                items: indexed,
                cursor,
                snapshotSequence,
                rowEncodedBytes: () => 0,
                prefix: local?.prefix,
                policy,
              });
              return { policy, page };
            },
            catch: (cause) => new ProjectionStoreReadError({ threadId, cause }),
          });
          const { policy, page } = selection;
          const end = (page.items.at(-1)?.canonicalPosition ?? -1) + 1;
          const hasUserTurns = page.items.length > 0 && (local?.prefix.hasUserTurn ||
            indexed.some((row) => row.canonicalPosition < end && isThreadHistoryUserTurn(row.item)));
          const forWire = (row: OrchestrationV2ProjectedTurnItem) =>
            ({ ...row, item: projectTurnItemForWire(row.item) });
          const selectedRows =
            conversationOnly && hasUserTurns
              ? page.items.filter((row) => isConversationHistoryItem(row.item))
              : page.items;
          let items: Array<OrchestrationV2ProjectedTurnItem>;
          if (
            local !== null &&
            selectedRows.every((row) => row.preloadedPayloadJson !== undefined)
          ) {
            const syncFast = decodeTurnItemPayload.syncFast;
            items = [];
            for (let i = 0; i < selectedRows.length; i++) {
              const row = selectedRows[i]!;
              const payloadJson = row.preloadedPayloadJson!;
              const item = syncFast?.(payloadJson) ?? (yield* decodeTurnItemPayload(payloadJson));
              items.push({
                position: row.canonicalPosition,
                sourceThreadId: row.sourceThreadId,
                sourceItemId: row.sourceItemId,
                visibility: row.visibility,
                item: projectTurnItemForWire(item),
              });
            }
          } else {
            items = (
              yield* materializeTimelineRows(
                threadId,
                selectedRows.map((row) => ({ ...row, position: row.canonicalPosition })),
              )
            ).map(forWire);
          }
          const bounded = selectRecentTimelineWindow({ items, snapshotSequence, policy });
          const missingRuns = missingInterruptRequestRuns(bounded.items);
          const requests = missingRuns.size === 0
            ? []
            : local === null
              ? (yield* materializeTimelineRows(threadId, missingInterruptRequests(indexed, bounded.items))).map(forWire)
              : yield* Effect.forEach(yield* sql<{ turn_item_id: string; payload_json: string }>`
                  SELECT item.turn_item_id, item.payload_json
                  FROM json_each(${encodeIdList([...missingRuns])}) AS wanted
                  CROSS JOIN orchestration_v2_projection_turn_items AS item
                    INDEXED BY orchestration_v2_projection_turn_items_thread_run_idx
                    ON item.thread_id = ${threadId} AND item.run_id = wanted.value
                  WHERE item.type = 'run_interrupt_request'
                  ORDER BY item.ordinal, item.turn_item_id`, (row) =>
                    decodeTurnItemPayload(row.payload_json).pipe(Effect.map((item) => forWire({
                      position: 0, sourceThreadId: threadId, sourceItemId: TurnItemId.make(row.turn_item_id),
                      visibility: "local", item,
                    }))));
          const pageItems = [...requests, ...bounded.items].map((row, position) => ({
            ...row,
            position,
          }));
          return {
            snapshotSequence,
            items: conversationOnly
              ? pageItems.filter((row) => isConversationHistoryItem(row.item))
              : pageItems,
            nextCursor: bounded.hasMoreHistory ? bounded.nextCursor : page.nextCursor,
            hasMoreHistory: bounded.hasMoreHistory || page.hasMoreHistory,
          };
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  // This view follows when messages became visible, not the order of provider runs.
  // A queued input has a durable message but does not get a provider item until it starts.
  // A reply can have the inverse shape until the provider saves its final message.
  const readProjectConversation = (
    threadId: ThreadId,
    options: ProjectionTimelinePageOptions,
  ) =>
    Effect.gen(function* () {
      type ProjectMessageRow = {
        message_id: string;
        run_id: string | null;
        run_ordinal: number | null;
        run_status: OrchestrationV2Run["status"] | null;
        created_at: string;
        insertion: number;
        queued_input: number;
        reply_text: string | null;
        has_attachments: number | null;
        streaming: number | null;
      };
      type ProjectTurnItemRow = {
        message_id: string;
        turn_item_id: string;
        input_intent: string | null;
        type: string;
        ordinal: number;
        assistant_started_at: string | null;
      };
      const startGlobalApplyCounter = globalProjectConversationApplyCounter;
      const [metaRows, dvRows] = yield* Effect.all([
        sql<{
          msg_count: number;
          msg_max_rowid: number | null;
          item_max_ordinal: number | null;
          run_count: number;
          rolled_back_count: number;
          tc: number;
        }>`
          SELECT
            (SELECT COUNT(*) FROM orchestration_v2_projection_messages WHERE thread_id = ${threadId}) AS msg_count,
            (SELECT MAX(rowid) FROM orchestration_v2_projection_messages WHERE thread_id = ${threadId}) AS msg_max_rowid,
            (SELECT MAX(ordinal) FROM orchestration_v2_projection_turn_items WHERE thread_id = ${threadId}) AS item_max_ordinal,
            (SELECT COUNT(*) FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}) AS run_count,
            (SELECT COUNT(*) FROM orchestration_v2_projection_runs
              INDEXED BY orchestration_v2_projection_runs_thread_status_idx
              WHERE thread_id = ${threadId} AND status = 'rolled_back') AS rolled_back_count,
            (SELECT total_changes()) AS tc`,
        sql<{ data_version: number }>`PRAGMA data_version`,
      ]);
      const meta = metaRows[0]!;
      const dataVersion = dvRows[0]?.data_version ?? 0;
      const cached = projectConversationCache.get(threadId);
      const dbUnchangedOutsideApply =
        cached !== undefined &&
        ((cached.dataVersion === dataVersion && cached.totalChanges === meta.tc) ||
          cached.globalApplyCounter !== startGlobalApplyCounter);
      const countsMatch =
        cached !== undefined &&
        cached.msgCount === meta.msg_count &&
        cached.msgMaxRowid === meta.msg_max_rowid &&
        cached.itemMaxOrdinal === meta.item_max_ordinal &&
        cached.runCount === meta.run_count &&
        cached.rolledBackCount === meta.rolled_back_count;

      let index: ReadonlyArray<ProjectConversationEntry>;
      if (
        cached !== undefined &&
        !cached.dirty &&
        dbUnchangedOutsideApply &&
        countsMatch
      ) {
        projectConversationCache.delete(threadId);
        cached.recentlyUsed = true;
        projectConversationCache.set(threadId, cached);
        index = cached.index;
      } else {
        const useTailPrefix =
          cached !== undefined &&
          cached.prefix !== undefined &&
          cached.tailSafe &&
          dbUnchangedOutsideApply &&
          cached.rolledBackCount === meta.rolled_back_count;
        const prefix = useTailPrefix ? cached.prefix : undefined;
        const [storedMessages, turnItems] = yield* Effect.all([
          sql<ProjectMessageRow>`
            WITH project_messages AS (
              SELECT m.message_id, m.run_id, m.role, m.created_at, m.rowid AS insertion, m.payload_json,
                r.ordinal AS run_ordinal, r.status AS run_status,
                CASE WHEN m.role = 'assistant'
                  AND json_extract(origin.payload_json, '$.createdBy') = 'agent'
                  AND json_extract(origin.payload_json, '$.creationSource') = 'server'
                  AND json_extract(origin.payload_json, '$.notification.source.kind') = 'delegated_task'
                  AND json_extract(origin.payload_json, '$.notification.outcome') = 'updated'
                  THEN json_extract(origin.payload_json, '$.notification.projectUpdate') END AS project_update
              FROM orchestration_v2_projection_messages m
              LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
              LEFT JOIN orchestration_v2_projection_messages origin ON origin.thread_id = ${threadId}
                AND origin.message_id = json_extract(r.payload_json, '$.userMessageId')
                AND m.role = 'assistant'
              WHERE m.thread_id = ${threadId}
                ${prefix === undefined ? sql`` : sql`AND m.created_at >= ${prefix.cutoffCreatedAt}`}
                AND (r.status IS NULL OR r.status <> 'rolled_back')
                AND NOT (m.role = 'user'
                  AND json_extract(m.payload_json, '$.creationSource') IS 'server'
                  AND json_type(m.payload_json, '$.context.totProjectHandoff') IS 'object')
                AND NOT (m.run_id IS NULL AND m.role = 'user'
                  AND json_extract(m.payload_json, '$.createdBy') IS 'agent'
                  AND json_extract(m.payload_json, '$.creationSource') IS 'server'
                  AND json_extract(m.payload_json, '$.notification.projectUpdate') IS 'note')
            )
            SELECT m.message_id, m.run_id, m.run_ordinal, m.run_status, m.created_at, m.insertion,
              CASE WHEN m.run_status = 'queued' AND m.role = 'user'
                AND json_extract(m.payload_json, '$.createdBy') = 'user' THEN 1 ELSE 0 END AS queued_input,
              CASE WHEN m.project_update IS NOT NULL THEN json_extract(m.payload_json, '$.text') END AS reply_text,
              CASE WHEN m.project_update IS NOT NULL THEN json_array_length(m.payload_json, '$.attachments') END AS has_attachments,
              CASE WHEN m.project_update IS NOT NULL THEN json_extract(m.payload_json, '$.streaming') END AS streaming
            FROM project_messages m
            WHERE m.project_update IS NOT 'coordination'
              OR json_array_length(m.payload_json, '$.attachments') > 0
              OR substr(json_extract(m.payload_json, '$.text'), 1, ${PROJECT_UPDATE_PREFIX.length}) = ${PROJECT_UPDATE_PREFIX}
              OR EXISTS (
                SELECT 1 FROM orchestration_v2_projection_messages steer
                WHERE steer.thread_id = ${threadId} AND steer.run_id = m.run_id AND steer.role = 'user'
                  AND steer.created_at <= m.created_at AND json_extract(steer.payload_json, '$.createdBy') = 'user'
              )
            ORDER BY m.created_at, m.insertion`,
          sql<ProjectTurnItemRow>`
            SELECT json_extract(payload_json, '$.messageId') AS message_id, turn_item_id, type, ordinal,
              CASE WHEN type = 'assistant_message' THEN json_extract(payload_json, '$.startedAt') END AS assistant_started_at,
              CASE WHEN type = 'user_message' THEN json_extract(payload_json, '$.inputIntent') END AS input_intent
            FROM orchestration_v2_projection_turn_items
            WHERE thread_id = ${threadId}
              ${prefix === undefined ? sql`` : sql`AND ordinal >= ${prefix.cutoffItemOrdinal}`}
              AND type IN ('user_message', 'assistant_message', 'notification')
              AND json_valid(payload_json)
              AND (type <> 'notification' OR (
                json_extract(payload_json, '$.outcome') = 'completed'
                AND json_extract(payload_json, '$.source.kind') IN ('delegated_task', 'monitor')
              ))
            ORDER BY ordinal, turn_item_id`,
        ]);

        const storedIds = new Set(storedMessages.map((m) => m.message_id));
        const partialCandidateIds: string[] = [];
        const itemsByMessage = new Map<string, ProjectTurnItemRow>();
        const notificationIds = new Set<string>();
        for (const item of turnItems) {
          if (item.type === "notification") {
            notificationIds.add(item.turn_item_id);
            continue;
          }
          if (!itemsByMessage.has(item.message_id)) itemsByMessage.set(item.message_id, item);
          if (
            item.type === "assistant_message" &&
            item.message_id &&
            !storedIds.has(item.message_id) &&
            !prefix?.seen.has(item.message_id)
          ) {
            partialCandidateIds.push(item.turn_item_id);
          }
        }
        const partialMessages: ReadonlyArray<ProjectMessageRow> =
          partialCandidateIds.length === 0
            ? []
            : yield* sql<ProjectMessageRow>`
              WITH partial_sources AS (
                SELECT json_extract(i.payload_json, '$.messageId') AS message_id, i.run_id, 'assistant' AS role,
                  COALESCE(json_extract(i.payload_json, '$.startedAt'), json_extract(i.payload_json, '$.updatedAt')) AS created_at,
                  i.rowid AS insertion, i.payload_json,
                  r.ordinal AS run_ordinal, r.status AS run_status,
                  CASE WHEN json_extract(origin.payload_json, '$.createdBy') = 'agent'
                    AND json_extract(origin.payload_json, '$.creationSource') = 'server'
                    AND json_extract(origin.payload_json, '$.notification.source.kind') = 'delegated_task'
                    AND json_extract(origin.payload_json, '$.notification.outcome') = 'updated'
                    THEN json_extract(origin.payload_json, '$.notification.projectUpdate') END AS project_update
                FROM orchestration_v2_projection_turn_items i
                LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = i.run_id
                LEFT JOIN orchestration_v2_projection_messages origin ON origin.thread_id = ${threadId}
                  AND origin.message_id = json_extract(r.payload_json, '$.userMessageId')
                WHERE i.turn_item_id IN (SELECT value FROM json_each(${encodeIdList(partialCandidateIds)}))
                  AND i.thread_id = ${threadId}
                  AND (r.status IS NULL OR r.status <> 'rolled_back')
                  AND length(trim(json_extract(i.payload_json, '$.text'))) > 0
                  AND NOT EXISTS (
                    SELECT 1 FROM orchestration_v2_projection_messages stored
                    WHERE stored.thread_id = i.thread_id
                      AND stored.message_id = json_extract(i.payload_json, '$.messageId')
                  )
              )
              SELECT m.message_id, m.run_id, m.run_ordinal, m.run_status, m.created_at, m.insertion,
                0 AS queued_input,
                json_extract(m.payload_json, '$.text') AS reply_text,
                CASE WHEN m.project_update IS NOT NULL THEN json_array_length(m.payload_json, '$.attachments') END AS has_attachments,
                json_extract(m.payload_json, '$.streaming') AS streaming
              FROM partial_sources m
              WHERE m.project_update IS NOT 'coordination'
                OR json_array_length(m.payload_json, '$.attachments') > 0
                OR substr(json_extract(m.payload_json, '$.text'), 1, ${PROJECT_UPDATE_PREFIX.length}) = ${PROJECT_UPDATE_PREFIX}
                OR EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_messages steer
                  WHERE steer.thread_id = ${threadId} AND steer.run_id = m.run_id AND steer.role = 'user'
                    AND steer.created_at <= m.created_at AND json_extract(steer.payload_json, '$.createdBy') = 'user'
                )`;

        const combinedMessages =
          partialMessages.length === 0 ? storedMessages : [...storedMessages, ...partialMessages];
        const ordered = combinedMessages
          .map((message) => {
            const item = itemsByMessage.get(message.message_id);
            // A provider's persisted final message can carry a different timestamp from its first item.
            return { message, item, at: item?.assistant_started_at ?? message.created_at };
          })
          .sort(
            (a, b) =>
              (a.at < b.at ? -1 : a.at > b.at ? 1 : 0) ||
              (a.message.run_ordinal ?? 0) - (b.message.run_ordinal ?? 0) ||
              (a.item?.ordinal ?? 0) - (b.item?.ordinal ?? 0) ||
              a.message.insertion - b.message.insertion,
          );

        const built: ProjectConversationEntry[] = prefix ? [...prefix.index] : [];
        let previous: { runId: string | null; text: string } | undefined = prefix?.previous;
        const seen = new Set<string>(prefix?.seen);

        // On a full build of a long thread, compute an immutable prefix boundary strictly
        // before active runs and a tail guard so live streaming refreshes only scan the tail.
        let nextPrefix: ProjectConversationPrefix | undefined = prefix;
        let splitAfterOrderedIdx = -1;
        let splitCutoffCreatedAt = "";
        let splitCutoffItemOrdinal = Number.POSITIVE_INFINITY;
        let splitCutoffRunOrdinal = Number.POSITIVE_INFINITY;
        if (prefix === undefined && ordered.length > 32) {
          let minActiveRunOrdinal = Number.POSITIVE_INFINITY;
          for (const entry of ordered) {
            if (
              entry.message.run_status !== null &&
              activeRunStatuses.has(entry.message.run_status) &&
              entry.message.run_ordinal !== null &&
              entry.message.run_ordinal < minActiveRunOrdinal
            ) {
              minActiveRunOrdinal = entry.message.run_ordinal;
            }
          }
          const candidateLimit = ordered.length - 16;
          const suffixMinCreatedAt: string[] = [];
          const suffixMinAt: string[] = [];
          const suffixMinItemOrd: number[] = [];
          const suffixMinRunOrd: number[] = [];
          // The reverse pass fills the tail first. Reserve space without sparse indexed growth.
          suffixMinCreatedAt.length = suffixMinAt.length = suffixMinItemOrd.length = suffixMinRunOrd.length = ordered.length;
          for (let i = ordered.length - 1; i >= 0; i--) {
            const e = ordered[i]!;
            const cAt = e.message.created_at;
            const at = e.at;
            const iOrd = e.item?.ordinal ?? Number.POSITIVE_INFINITY;
            const rOrd = e.message.run_ordinal ?? Number.POSITIVE_INFINITY;
            if (i === ordered.length - 1) {
              suffixMinCreatedAt[i] = cAt;
              suffixMinAt[i] = at;
              suffixMinItemOrd[i] = iOrd;
              suffixMinRunOrd[i] = rOrd;
            } else {
              suffixMinCreatedAt[i] =
                cAt < suffixMinCreatedAt[i + 1]! ? cAt : suffixMinCreatedAt[i + 1]!;
              suffixMinAt[i] = at < suffixMinAt[i + 1]! ? at : suffixMinAt[i + 1]!;
              suffixMinItemOrd[i] = Math.min(iOrd, suffixMinItemOrd[i + 1]!);
              suffixMinRunOrd[i] = Math.min(rOrd, suffixMinRunOrd[i + 1]!);
            }
          }
          let prefixMaxCreatedAt = "";
          let prefixMaxItemOrd = -1;
          let prefixMaxRunOrd = -1;
          for (let i = 0; i < candidateLimit; i++) {
            const e = ordered[i]!;
            if (e.message.created_at > prefixMaxCreatedAt) prefixMaxCreatedAt = e.message.created_at;
            if (e.item !== undefined && e.item.ordinal > prefixMaxItemOrd) {
              prefixMaxItemOrd = e.item.ordinal;
            }
            if (e.message.run_ordinal !== null && e.message.run_ordinal > prefixMaxRunOrd) {
              prefixMaxRunOrd = e.message.run_ordinal;
            }
            const nextCreatedAt = suffixMinCreatedAt[i + 1]!;
            const nextAt = suffixMinAt[i + 1]!;
            const nextItemOrd = suffixMinItemOrd[i + 1]!;
            const nextRunOrd = Math.min(suffixMinRunOrd[i + 1]!, minActiveRunOrdinal);
            if (
              prefixMaxCreatedAt < nextCreatedAt &&
              e.at < nextAt &&
              Number.isFinite(nextItemOrd) &&
              prefixMaxItemOrd < nextItemOrd &&
              Number.isFinite(nextRunOrd) &&
              prefixMaxRunOrd < nextRunOrd
            ) {
              splitAfterOrderedIdx = i;
              splitCutoffCreatedAt = nextCreatedAt;
              splitCutoffItemOrdinal = nextItemOrd;
              splitCutoffRunOrdinal = nextRunOrd;
            }
          }
        }

        for (let i = 0; i < ordered.length; i++) {
          const { message, item } = ordered[i]!;
          if (!seen.has(message.message_id)) {
            seen.add(message.message_id);
            if (item && !(message.run_status === "cancelled" && item.input_intent === "queued_turn")) {
              const text = stripProjectUpdatePrefix(message.reply_text ?? "", Boolean(message.streaming)).trim();
              if (
                !(
                  text &&
                  !message.has_attachments &&
                  previous &&
                  previous.runId === message.run_id &&
                  (previous.text === text || (message.streaming && previous.text.startsWith(text)))
                )
              ) {
                previous =
                  text && !message.has_attachments && !message.streaming
                    ? { runId: message.run_id, text }
                    : undefined;
                built.push({ message_id: message.message_id, id: TurnItemId.make(item.turn_item_id) });
              }
            } else if (message.queued_input === 1 || notificationIds.size > 0) {
              const id = deriveId.userTurnItem({ messageId: MessageId.make(message.message_id) });
              if (message.queued_input === 1 || notificationIds.has(id)) {
                previous = undefined;
                built.push({ message_id: message.message_id, id });
              }
            }
          }
          if (i === splitAfterOrderedIdx) {
            nextPrefix = {
              cutoffCreatedAt: splitCutoffCreatedAt,
              cutoffItemOrdinal: splitCutoffItemOrdinal,
              cutoffRunOrdinal: splitCutoffRunOrdinal,
              index: built.slice(),
              previous,
              seen: new Set(seen),
            };
          }
        }

        index = built;
        if (globalProjectConversationApplyCounter === startGlobalApplyCounter) {
          if (projectConversationCache.has(threadId)) projectConversationCache.delete(threadId);
          else if (projectConversationCache.size >= PROJECT_CONVERSATION_CACHE_MAX) {
            const oldest = projectConversationCache.keys().next().value;
            if (oldest !== undefined) projectConversationCache.delete(oldest);
          }
          projectConversationCache.set(threadId, {
            dataVersion,
            totalChanges: meta.tc,
            globalApplyCounter: startGlobalApplyCounter,
            msgCount: meta.msg_count,
            msgMaxRowid: meta.msg_max_rowid,
            itemMaxOrdinal: meta.item_max_ordinal,
            runCount: meta.run_count,
            rolledBackCount: meta.rolled_back_count,
            index,
            recentlyUsed: true,
            prefix: nextPrefix,
            dirty: false,
            tailSafe: nextPrefix !== undefined,
          });
        }
      }

      const anchor = options.beforeItemId === undefined ? undefined :
        index.findIndex((row) => row.id === options.beforeItemId);
      if (anchor === -1) return yield* new ProjectionStoreReadError({ threadId });
      const before = anchor ?? options.beforePosition;
      let page: ReadonlyArray<{ readonly message_id: string; readonly id: TurnItemId; readonly position: number }>;
      let hasMore: boolean;
      if (options.itemId !== undefined) {
        const found: Array<{ readonly message_id: string; readonly id: TurnItemId; readonly position: number }> = [];
        for (let position = 0; position < index.length; position++) {
          const row = index[position]!;
          if (row.id === options.itemId) found.push({ ...row, position });
        }
        page = options.recent ? found.slice(-options.limit) : found.slice(0, options.limit);
        hasMore = found.length > page.length;
      } else {
        const start = Math.max(0, (options.afterPosition ?? -1) + 1);
        const end = Math.min(index.length, before ?? index.length);
        const matchCount = Math.max(0, end - start);
        const sliceStart = options.recent ? Math.max(start, end - options.limit) : start;
        const sliceEnd = options.recent ? end : Math.min(end, start + options.limit);
        const sliced: Array<{ readonly message_id: string; readonly id: TurnItemId; readonly position: number }> = [];
        for (let position = sliceStart; position < sliceEnd; position++) {
          sliced.push({ ...index[position]!, position });
        }
        page = sliced;
        hasMore = matchCount > page.length;
      }
      const sources = yield* encodeTimelineSources(page.map((row) => ({ threadId, id: row.id })));
      const itemPayloads = yield* readTimelinePayloads(sources);
      const byId = new Map(itemPayloads.map((row) => [row.turn_item_id, row.payload_json]));
      const items = yield* Effect.forEach(page, (row) =>
        Effect.gen(function* () {
          const payload = byId.get(row.id);
          const item = payload === undefined
            ? yield* queuedProjectConversationItem(threadId, row)
            : yield* decodeTurnItemPayload(payload);
          return { position: row.position, sourceItemId: row.id, sourceThreadId: threadId,
            visibility: payload === undefined ? "synthetic" as const : "local" as const,
            item: item.type === "assistant_message"
              ? { ...item, text: stripProjectUpdatePrefix(item.text, item.streaming) }
              : item };
        }),
      );
      return { items, totalItems: index.length, hasMore };
    });

  const queuedProjectConversationItem = (
    threadId: ThreadId,
    row: { id: TurnItemId; message_id: string; position: number },
  ) =>
    Effect.gen(function* () {
      const [stored] = yield* sql<PayloadRow>`SELECT payload_json
        FROM orchestration_v2_projection_messages
        WHERE thread_id = ${threadId} AND message_id = ${row.message_id}`;
      if (!stored) return yield* new ProjectionStoreReadError({ threadId });
      const message = yield* decodeMessagePayload(stored.payload_json);
      return {
        id: row.id, threadId, runId: message.runId, nodeId: message.nodeId,
        providerThreadId: null, providerTurnId: null, nativeItemRef: null, parentItemId: null,
        ordinal: row.position + 1, status: "pending", title: null,
        startedAt: message.createdAt, completedAt: null, updatedAt: message.updatedAt,
        type: "user_message", inputIntent: "queued_turn", messageId: message.id,
        text: message.text, attachments: message.attachments, context: message.context,
        createdBy: message.createdBy, creationSource: message.creationSource,
      } satisfies OrchestrationV2TurnItem;
    });

  const readLocalTranscriptPage = Effect.fn("ProjectionStore.readLocalTranscriptPage")(
    function* (threadId: ThreadId, options: ProjectionTimelinePageOptions) {
      // A raw offset is a canonical position only without inherited or hidden rows.
      const workerMessages = options.view === "worker-messages";
      // Use the partial transcript index for sparse worker messages. Positions
      // in this view count message candidates, never intervening activity.
      const messageCandidates = workerMessages ? sql`
        AND type IN ('user_message', 'assistant_message', 'notification') AND json_valid(payload_json)
        AND (type <> 'notification' OR (
          json_extract(payload_json, '$.outcome') = 'completed'
          AND json_extract(payload_json, '$.source.kind') IN ('delegated_task', 'monitor')
        ))
        AND type <> 'notification'
      ` : sql``;
      const source = workerMessages
        ? sql`orchestration_v2_projection_turn_items INDEXED BY orchestration_v2_projection_turn_items_transcript_idx`
        : sql`orchestration_v2_projection_turn_items`;
      const [{ thread }, hasHidden, totalRows] = yield* Effect.all(
        [
          getThreadRecords(threadId, []),
          hasHiddenLocalTimelineRows(threadId),
          sql<{ count: number }>`SELECT COUNT(*) AS count
            FROM ${source} WHERE thread_id = ${threadId} ${messageCandidates}`,
        ],
        { concurrency: "unbounded" },
      );
      if (thread.forkedFrom?.type === "run") return null;
      if (hasHidden) return null;
      const total = totalRows[0];
      const totalItems = total?.count ?? 0;
      const end = Math.min(options.beforePosition ?? totalItems, totalItems);
      const start = (options.afterPosition ?? -1) + 1;
      const descending = options.recent === true;
      const order = descending ? sql`DESC` : sql`ASC`;
      const worker = options.view === "worker-progress";
      const preloadPayloads = options.view === "activity";
      let position = descending ? end : start - 1;
      const found: PositionedTimelineRow[] = [];
      let scannedRows = 0;
      const scanSize =
        workerMessages || preloadPayloads ? options.limit + 1 : Math.max(options.limit * 2, 50);
      type LocalIndexRow = {
        turn_item_id: string;
        ordinal: number;
        type: TimelineIndexItem["type"];
        created_by: TimelineIndexItem["createdBy"] | null;
        tool_name: string | null;
        native_driver: ProviderDriverKind | null;
        native_id: string | null;
        worker_reasoning: "summary" | "thinking" | null;
        private_notice: number | null;
        payload_json: string | null;
      };
      const readIndex = (skip: number, limit: number, cursor?: LocalIndexRow) => sql<LocalIndexRow>`
        SELECT turn_item_id, ordinal, type,
          ${worker || workerMessages ? sql`
          CASE WHEN type = 'user_message' THEN json_extract(payload_json, '$.createdBy') END AS created_by,
          CASE WHEN type = 'dynamic_tool' THEN json_extract(payload_json, '$.toolName') END AS tool_name,
          CASE WHEN type = 'assistant_message' OR (${worker ? 1 : 0} = 1 AND type = 'reasoning')
            THEN json_extract(payload_json, '$.nativeItemRef.driver') END AS native_driver,
          CASE WHEN type = 'assistant_message' OR (${worker ? 1 : 0} = 1 AND type = 'reasoning')
            THEN json_extract(payload_json, '$.nativeItemRef.nativeId') END AS native_id,
          CASE WHEN ${worker ? 1 : 0} = 1 AND type = 'reasoning'
            THEN json_extract(payload_json, '$.workerReasoning') END AS worker_reasoning,
          CASE WHEN ${worker ? 1 : 0} = 1 AND type = 'notification'
            THEN json_extract(payload_json, '$.projectUpdate') IN ('note', 'coordination') END AS private_notice,
          NULL AS payload_json
          ` : preloadPayloads ? sql`NULL AS created_by, NULL AS tool_name, NULL AS native_driver, NULL AS native_id,
            NULL AS worker_reasoning, NULL AS private_notice, payload_json`
          : sql`NULL AS created_by, NULL AS tool_name, NULL AS native_driver, NULL AS native_id,
            NULL AS worker_reasoning, NULL AS private_notice, NULL AS payload_json`}
        FROM ${source} WHERE thread_id = ${threadId} ${messageCandidates}
        ${cursor ? sql`AND (ordinal, turn_item_id) ${descending ? sql`<` : sql`>`} (${cursor.ordinal}, ${cursor.turn_item_id})` : sql``}
        ORDER BY ordinal ${order}, turn_item_id ${order} LIMIT ${limit} OFFSET ${skip}`;
      let earlierConversation: PositionedTimelineRow | undefined;
      let needsContext = workerConversationContext(options);
      let cursor: LocalIndexRow | undefined;
      while (found.length <= options.limit || needsContext) {
        const remaining = descending ? position - start : end - position - 1;
        if (remaining <= 0) break;
        const rows = yield* readIndex(cursor ? 0 : descending ? totalItems - end : start,
          Math.min(remaining, scanSize), cursor);
        scannedRows += rows.length;
        if (rows.length === 0) break;
        for (const raw of rows) {
          cursor = raw;
          position += descending ? -1 : 1;
          if (options.view === "messages" &&
            !["user_message", "assistant_message", "proposed_plan"].includes(raw.type)) continue;
          const id = TurnItemId.make(raw.turn_item_id);
          const row: PositionedTimelineRow = {
            position, sourceThreadId: threadId, sourceItemId: id, visibility: "local" as const,
            ...(worker || workerMessages ? { workerOrder: raw.ordinal } : {}),
            ...(raw.payload_json !== null ? { preloadedPayloadJson: raw.payload_json } : {}),
            item: {
              id, threadId, type: raw.type, runId: null, nodeId: null,
              ...(raw.created_by == null ? {} : { createdBy: raw.created_by }),
              ...(raw.tool_name == null ? {} : { toolName: raw.tool_name }),
              ...(raw.worker_reasoning == null ? {} : { workerReasoning: raw.worker_reasoning }),
              ...(raw.private_notice ? { privateNotice: true } : {}),
              ...(raw.native_driver == null || raw.native_id == null ? {} : {
                nativeItemRef: { driver: raw.native_driver, nativeId: raw.native_id },
              }),
            },
          };
          if ((worker || workerMessages) && !isWorkerProgressItem(row)) continue;
          if (workerMessages && !isWorkerConversation(row)) continue;
          if (needsContext && isWorkerConversation(row)) {
            if (found.length >= options.limit) earlierConversation = row;
            needsContext = false;
          }
          if (found.length <= options.limit) found.push(row);
          if (found.length > options.limit && !needsContext) break;
        }
      }
      const page = found.slice(0, options.limit);
      yield* Effect.annotateCurrentSpan({
        "history.indexRows": scannedRows,
        "history.countedRows": totalItems,
        "history.materializedRows": page.length + Number(earlierConversation !== undefined),
      });
      return {
        page: descending ? page.reverse() : page, totalItems,
        hasMore: found.length > options.limit, earlierConversation,
      };
    });

  const getTimelinePage: ProjectionStoreV2Shape["getTimelinePage"] = (threadId, options) =>
    (options.view === "project-conversation"
      ? sql.withTransaction(readProjectConversation(threadId, options)).pipe(Effect.map((page): ProjectionTimelinePage => page))
      : sql.withTransaction(
        Effect.gen(function* () {
          if (options.itemId === undefined) {
            const local = yield* readLocalTranscriptPage(threadId, options);
            if (local !== null) return {
              totalItems: local.totalItems, hasMore: local.hasMore,
              ...(yield* materializeTimelinePage(threadId, local.page, local.earlierConversation)),
            };
          }
          if (options.workerDetail && options.itemId !== undefined && options.view === "worker-progress") {
            const { thread } = yield* getThreadRecords(threadId, []);
            if (thread.forkedFrom?.type !== "run" && !(yield* hasHiddenLocalTimelineRows(threadId))) {
              const item = yield* getTurnItem({ threadId, itemId: options.itemId });
              const exact = item && {
                sourceThreadId: threadId, sourceItemId: item.id, item, visibility: "local" as const,
              };
              const [counts] = yield* sql<{ total: number; position: number }>`
                SELECT COUNT(*) AS total,
                  COUNT(*) FILTER (WHERE (ordinal, turn_item_id) < (${item?.ordinal ?? 0}, ${options.itemId})) AS position
                FROM orchestration_v2_projection_turn_items WHERE thread_id = ${threadId}`;
              return {
                totalItems: counts?.total ?? 0, hasMore: false,
                items: exact && isWorkerProgressItem(exact)
                  ? [{ ...exact, position: counts?.position ?? 0, workerOrder: exact.item.ordinal }] : [],
              };
            }
          }
          const workerMessages = options.view === "worker-messages";
          const index = yield* readTimelineIndex(threadId, new Set(), options.view === "worker-progress" || workerMessages);
          const workerView = workerMessages || options.view === "worker-progress";
          const forked = index.records.thread.forkedFrom?.type === "run";
          // The message-only cursor counts candidates, not full timeline rows.
          const ordered = workerView ? index.visible.map((row, position) => ({
            ...row, workerOrder: forked ? position : row.localOrder,
          })) : index.visible;
          const candidates = workerMessages ? ordered.filter(isWorkerMessageCandidate) : ordered;
          const matching = candidates
            .map((row, position) => ({ ...row, position }))
            .filter((row) =>
              options.itemId === undefined
                ? row.position > (options.afterPosition ?? -1) &&
                  (options.beforePosition === undefined || row.position < options.beforePosition) &&
                  (workerMessages ? isWorkerConversation(row) && isWorkerProgressItem(row) : options.view === "worker-progress"
                    ? isWorkerProgressItem(row)
                    : options.view === "activity" ||
                      ["user_message", "assistant_message", "proposed_plan"].includes(row.item.type))
                : row.sourceItemId === options.itemId &&
                  (workerMessages ? isWorkerConversation(row) && isWorkerProgressItem(row) :
                    options.view !== "worker-progress" || isWorkerProgressItem(row)),
            );
          const page = options.recent ? matching.slice(-options.limit) : matching.slice(0, options.limit);
          const earlier = workerConversationContext(options) && !page.some(isWorkerConversation)
            ? matching.findLast(isWorkerConversation) : undefined;
          return {
            ...(yield* materializeTimelinePage(threadId, page, earlier)),
            totalItems: candidates.length,
            hasMore: matching.length > page.length,
          };
        }),
      )
    ).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) =>
        isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
          ? cause
          : new ProjectionStoreReadError({ threadId, cause }),
      ),
    );

  const getThreadSnapshotWindow: ProjectionStoreV2Shape["getThreadSnapshotWindow"] = (
    threadId,
    options,
  ) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const historyAnchor =
            options.anchorItemId === undefined
              ? undefined
              : {
                  itemId: options.anchorItemId,
                  threadId:
                    options.anchorThreadId ??
                    (yield* sql<{ readonly thread_id: string }>`
                      SELECT thread_id
                      FROM orchestration_v2_projection_turn_items
                      WHERE turn_item_id = ${options.anchorItemId}
                      LIMIT 1
                    `).map((row) => ThreadId.make(row.thread_id))[0] ??
                    threadId,
                };
          const [projection, rows] = yield* Effect.all(
            [
              readProjection(threadId, new Set(), {
                rowLimit: options.rowLimit,
                userTurnLimit: options.userTurnLimit,
                ...(historyAnchor?.threadId === threadId
                  ? { anchorItemId: historyAnchor.itemId }
                  : {}),
                ...(historyAnchor === undefined ? {} : { historyAnchor }),
              }),
              sql<{ readonly snapshot_sequence: number | null }>`
                SELECT MAX(sequence) AS snapshot_sequence
                FROM orchestration_events
                WHERE application_event_version = 2
                  AND aggregate_kind = 'thread'
                  AND stream_id = ${threadId}
              `,
            ],
            { concurrency: "unbounded" },
          );
          return {
            schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
            snapshotSequence: rows[0]?.snapshot_sequence ?? 0,
            projection,
          };
        }),
      )
      .pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      );

  const selectShellThreadRows = (
    threadId?: ThreadId,
    { location, projectId, unsettledOnly = false }: ShellSnapshotOptions = {},
  ) =>
    sql<ShellThreadRow>`
          SELECT
            t.thread_id,
            t.payload_json,
            CASE
              WHEN json_extract(t.payload_json, '$.forkedFrom.type') = 'run'
                THEN json_extract(t.payload_json, '$.forkedFrom.threadId')
              ELSE NULL
            END AS forked_from_run_source_thread_id,
            presented.run_id AS latest_run_id,
            presented.status AS latest_run_status,
            json_extract(COALESCE(activity.payload_json, presented.payload_json), '$.modelSelection.model') AS displayed_run_model,
            COALESCE(activity.provider_instance_id, presented.provider_instance_id) AS displayed_run_provider_instance_id,
            json_extract(blocked.payload_json, '$.modelSelection.model') AS blocking_run_model,
            blocked.provider_instance_id AS blocking_run_provider_instance_id,
            presented.requested_at AS latest_run_requested_at,
            json_extract(presented.payload_json, '$.startedAt') AS latest_run_started_at,
            presented.completed_at AS latest_run_completed_at,
            (
              SELECT r.run_id
              FROM orchestration_v2_projection_runs r
                INDEXED BY orchestration_v2_projection_runs_thread_status_idx
              WHERE r.thread_id = t.thread_id
                AND r.status IN ('preparing', 'starting', 'running')
              ORDER BY r.ordinal DESC, r.run_id DESC
              LIMIT 1
            ) AS active_run_id,
            (
              SELECT COUNT(*)
              FROM orchestration_v2_projection_runs r
                INDEXED BY orchestration_v2_projection_runs_thread_status_idx
              WHERE r.thread_id = t.thread_id
                AND r.status = 'queued'
                AND json_extract(r.payload_json, '$.queueHeld') = 1
            ) AS held_queue_count,
            activity.status AS activity_run_status,
            COALESCE(
              json_extract(activity.payload_json, '$.workStartedAt'),
              json_extract(activity.payload_json, '$.startedAt'),
              activity.requested_at
            ) AS activity_run_started_at,
            (
              SELECT json_extract(session.payload_json, '$.lastError')
              -- Keep bindings outermost: one provider instance can hold every session.
              FROM orchestration_v2_projection_provider_session_bindings binding
              CROSS JOIN orchestration_v2_projection_provider_sessions session
                ON session.provider_session_id = binding.provider_session_id
              WHERE binding.thread_id = t.thread_id
                AND session.provider_instance_id = t.provider_instance_id
              ORDER BY session.updated_at DESC, session.provider_session_id DESC
              LIMIT 1
            ) AS last_error,
            (
              SELECT item.payload_json
              FROM orchestration_v2_projection_turn_items item
              INNER JOIN orchestration_v2_projection_runs r ON r.run_id = item.run_id
              WHERE r.run_id = presented.run_id
                AND r.status = 'failed'
                AND item.thread_id = t.thread_id
                AND item.type = 'error' AND item.status = 'failed'
                AND item.node_id IS json_extract(r.payload_json, '$.rootNodeId')
              ORDER BY item.updated_at DESC, item.ordinal DESC, item.turn_item_id DESC
              LIMIT 1
            ) AS terminal_failure_payload_json,
            blocked.run_id AS blocking_run_id,
            blocked.requested_at AS blocking_run_requested_at,
            json_extract(blocked.payload_json, '$.startedAt') AS blocking_run_started_at,
            blocked.completed_at AS blocking_run_completed_at,
            (
              SELECT item.payload_json
              FROM orchestration_v2_projection_turn_items item
              WHERE item.thread_id = t.thread_id
                AND item.run_id = blocked.run_id
                AND item.type = 'error' AND item.status = 'failed'
                AND item.node_id IS json_extract(blocked.payload_json, '$.rootNodeId')
              ORDER BY item.updated_at DESC, item.ordinal DESC, item.turn_item_id DESC
              LIMIT 1
            ) AS blocking_failure_payload_json,
            (
              SELECT request.payload_json
              FROM orchestration_v2_projection_runtime_requests request
              WHERE request.thread_id = t.thread_id
                AND request.status = 'pending'
              ORDER BY request.created_at DESC, request.runtime_request_id DESC
              LIMIT 1
            ) AS pending_request_payload_json,
            (
              SELECT secret.payload_json
              -- Keep runs outermost so completed history is never scanned for a pending secret.
              -- Read them by status: otherwise SQLite scans the whole runs table per thread.
              FROM orchestration_v2_projection_runs r
                INDEXED BY orchestration_v2_projection_runs_thread_status_idx
              CROSS JOIN orchestration_v2_projection_turn_items secret
                INDEXED BY orchestration_v2_projection_turn_items_thread_run_idx
              WHERE r.thread_id = t.thread_id
                AND r.status IN ('preparing', 'starting', 'running', 'waiting')
                AND secret.thread_id = t.thread_id AND secret.run_id = r.run_id
                AND secret.type = 'secret_request' AND secret.status = 'waiting'
              ORDER BY secret.updated_at DESC, secret.turn_item_id DESC
              LIMIT 1
            ) AS pending_secret_request_payload_json,
            (
              SELECT message.updated_at
              FROM orchestration_v2_projection_messages message
              WHERE message.thread_id = t.thread_id
                AND message.role = 'user'
              ORDER BY message.updated_at DESC, message.message_id DESC
              LIMIT 1
            ) AS latest_user_message_at,
            (
              SELECT message.updated_at
              FROM orchestration_v2_projection_messages message
              WHERE message.thread_id = t.thread_id
                AND message.role = 'user'
                AND json_extract(message.payload_json, '$.createdBy') = 'user'
              ORDER BY message.updated_at DESC, message.message_id DESC
              LIMIT 1
            ) AS latest_user_authored_message_at,
            EXISTS (
              SELECT 1
              FROM orchestration_v2_projection_plans plan
              WHERE plan.thread_id = t.thread_id
                AND plan.kind = 'proposed_plan'
                AND plan.status = 'active'
            ) AS has_actionable_proposed_plan,
            -- Subtract rolled-back runs via the status index instead of joining every run.
            (
              (
                SELECT COUNT(*)
                FROM orchestration_v2_projection_turn_items i
                WHERE i.thread_id = t.thread_id
              ) - (
                SELECT COUNT(*)
                FROM orchestration_v2_projection_runs r
                  INDEXED BY orchestration_v2_projection_runs_thread_status_idx
                CROSS JOIN orchestration_v2_projection_turn_items i
                  INDEXED BY orchestration_v2_projection_turn_items_thread_run_idx
                  ON i.thread_id = r.thread_id AND i.run_id = r.run_id
                WHERE r.thread_id = t.thread_id
                  AND r.status = 'rolled_back'
              )
            ) AS item_count,
            (
              SELECT COUNT(*)
              FROM orchestration_v2_projection_turn_items i
              WHERE i.thread_id = t.thread_id
                AND i.run_id IS NULL
            ) AS runless_item_count
          FROM orchestration_v2_projection_threads t
          -- The newest run not waiting in a held queue, matching latestUnheldRun.
          LEFT JOIN orchestration_v2_projection_runs presented ON presented.run_id = (
            SELECT candidate.run_id
            FROM orchestration_v2_projection_runs candidate
            WHERE candidate.thread_id = t.thread_id
              AND NOT (
                candidate.status = 'queued'
                AND json_extract(candidate.payload_json, '$.queueHeld') IS 1
              )
            ORDER BY candidate.ordinal DESC, candidate.run_id DESC
            LIMIT 1
          )
          LEFT JOIN orchestration_v2_projection_runs activity ON activity.run_id = (
            SELECT r.run_id
            FROM orchestration_v2_projection_runs r
              INDEXED BY orchestration_v2_projection_runs_thread_status_idx
            WHERE r.thread_id = t.thread_id
              AND r.status IN ('preparing', 'starting', 'running', 'waiting')
            ORDER BY r.ordinal DESC, r.run_id DESC
            LIMIT 1
          )
          LEFT JOIN orchestration_v2_projection_runs blocked ON blocked.run_id = (
            SELECT candidate.run_id
            FROM orchestration_v2_projection_runs candidate
            WHERE candidate.thread_id = t.thread_id
              AND candidate.status <> 'queued'
              AND NOT (
                candidate.status = 'cancelled'
                AND json_extract(candidate.payload_json, '$.startedAt') IS NULL
              )
            -- latestExecutedRun: the run that ended last (runRanAfter).
            ORDER BY candidate.completed_at IS NULL DESC, candidate.completed_at DESC,
              candidate.ordinal DESC, candidate.run_id DESC
            LIMIT 1
          ) AND blocked.status = 'failed'
          WHERE t.deleted_at IS NULL${threadId === undefined ? sql`` : sql` AND t.thread_id = ${threadId}`}${
            projectId === undefined ? sql`` : sql` AND t.project_id = ${projectId}`
          }${
            location === "active"
              ? sql` AND json_extract(t.payload_json, '$.archivedAt') IS NULL`
              : location === "archive"
                ? sql` AND json_extract(t.payload_json, '$.archivedAt') IS NOT NULL`
                : sql``
          }${
            unsettledOnly
              ? sql` AND json_extract(t.payload_json, '$.settledAt') IS NULL AND json_extract(t.payload_json, '$.settledOverride') IS NOT 'settled'`
              : sql``
          }
          ORDER BY t.updated_at ASC, t.thread_id ASC
        `;

  const selectShellRunRows = (threadIds?: ReadonlyArray<ThreadId>) =>
    threadIds === undefined
      ? sql<ShellRunRow>`
          SELECT thread_id, run_id, ordinal
          FROM orchestration_v2_projection_runs
        `
      : sql<ShellRunRow>`
          SELECT thread_id, run_id, ordinal
          FROM orchestration_v2_projection_runs
          WHERE thread_id IN ${sql.in(threadIds)}
        `;

  const selectShellRunItemCounts = (threadIds?: ReadonlyArray<ThreadId>) =>
    threadIds === undefined
      ? sql<ShellRunItemCountRow>`
          SELECT thread_id, run_id, COUNT(*) AS item_count
          FROM orchestration_v2_projection_turn_items
          WHERE run_id IS NOT NULL
          GROUP BY thread_id, run_id
        `
      : sql<ShellRunItemCountRow>`
          SELECT thread_id, run_id, COUNT(*) AS item_count
          FROM orchestration_v2_projection_turn_items
          WHERE run_id IS NOT NULL
            AND thread_id IN ${sql.in(threadIds)}
          GROUP BY thread_id, run_id
        `;

  const selectShellProviderThreadRows = (threadIds?: ReadonlyArray<ThreadId>) =>
    threadIds === undefined
      ? sql<PayloadRow & { readonly thread_id: string }>`
          SELECT thread_id, payload_json
          FROM orchestration_v2_projection_provider_threads
          WHERE thread_id IS NOT NULL
        `
      : sql<PayloadRow & { readonly thread_id: string }>`
          SELECT thread_id, payload_json
          FROM orchestration_v2_projection_provider_threads
          WHERE thread_id IN ${sql.in(threadIds)}
        `;

  const selectShellPendingTurnItemRows = (threadIds?: ReadonlyArray<ThreadId>) =>
    threadIds === undefined
      ? sql<ShellPendingTurnItemRow>`
          SELECT i.thread_id, i.payload_json, p.provider_instance_id AS owning_provider_instance_id
          FROM orchestration_v2_projection_turn_items i
          LEFT JOIN orchestration_v2_projection_provider_threads p
            ON p.provider_thread_id = i.provider_thread_id
          LEFT JOIN orchestration_v2_projection_runs r
            ON r.run_id = i.run_id
          WHERE i.type IN ('command_execution', 'dynamic_tool', 'subagent')
            AND i.status NOT IN ('completed', 'interrupted', 'failed', 'cancelled')
            -- A rolled-back run's items are abandoned, not pending. Without
            -- this the shell reports Waiting for work no one will finish,
            -- matching the item_count query's exclusion above.
            AND (i.run_id IS NULL OR r.status <> 'rolled_back')
        `
      : sql<ShellPendingTurnItemRow>`
          SELECT i.thread_id, i.payload_json, p.provider_instance_id AS owning_provider_instance_id
          FROM orchestration_v2_projection_turn_items i
          LEFT JOIN orchestration_v2_projection_provider_threads p
            ON p.provider_thread_id = i.provider_thread_id
          LEFT JOIN orchestration_v2_projection_runs r
            ON r.run_id = i.run_id
          WHERE i.type IN ('command_execution', 'dynamic_tool', 'subagent')
            AND i.status NOT IN ('completed', 'interrupted', 'failed', 'cancelled')
            AND (i.run_id IS NULL OR r.status <> 'rolled_back')
            AND i.thread_id IN ${sql.in(threadIds)}
        `;

  const runMapsByThreadId = (input: {
    readonly runRows: ReadonlyArray<ShellRunRow>;
    readonly itemCountRows: ReadonlyArray<ShellRunItemCountRow>;
  }) => {
    const runOrdinalsByThreadId = new Map<ThreadId, Map<RunId, number>>();
    for (const row of input.runRows) {
      const threadId = ThreadId.make(row.thread_id);
      const runId = RunId.make(row.run_id);
      const existing = runOrdinalsByThreadId.get(threadId) ?? new Map<RunId, number>();
      existing.set(runId, row.ordinal);
      runOrdinalsByThreadId.set(threadId, existing);
    }
    const itemCountsByThreadId = new Map<ThreadId, Map<RunId, number>>();
    for (const row of input.itemCountRows) {
      const threadId = ThreadId.make(row.thread_id);
      const runId = RunId.make(row.run_id);
      const existing = itemCountsByThreadId.get(threadId) ?? new Map<RunId, number>();
      existing.set(runId, row.item_count);
      itemCountsByThreadId.set(threadId, existing);
    }
    return { runOrdinalsByThreadId, itemCountsByThreadId };
  };

  const EMPTY_RUN_MAP: ReadonlyMap<RunId, number> = new Map();

  const pendingBackgroundDataByThreadId = (input: {
    readonly providerThreadRows: ReadonlyArray<PayloadRow & { readonly thread_id: string }>;
    readonly pendingTurnItemRows: ReadonlyArray<ShellPendingTurnItemRow>;
  }) =>
    Effect.gen(function* () {
      const providerThreadsByThreadId = new Map<
        ThreadId,
        Array<OrchestrationV2ThreadProjection["providerThreads"][number]>
      >();
      const syncProviderThread = decodeProviderThreadPayload.syncFast;
      for (const row of input.providerThreadRows) {
        const providerThread =
          syncProviderThread?.(row.payload_json) ??
          (yield* decodeProviderThreadPayload(row.payload_json));
        const threadId =
          row.thread_id.length > 0 ? ThreadId.make(row.thread_id) : providerThread.appThreadId;
        if (threadId === null) {
          continue;
        }
        let existing = providerThreadsByThreadId.get(threadId);
        if (existing === undefined) {
          existing = [];
          providerThreadsByThreadId.set(threadId, existing);
        }
        existing.push(providerThread);
      }

      const pendingTurnItemsByThreadId = new Map<ThreadId, Array<OrchestrationV2TurnItem>>();
      const syncTurnItem = decodeTurnItemPayload.syncFast;
      for (const row of input.pendingTurnItemRows) {
        const decoded =
          syncTurnItem?.(row.payload_json) ?? (yield* decodeTurnItemPayload(row.payload_json));
        const turnItem =
          row.owning_provider_instance_id === null
            ? decoded
            : {
                ...decoded,
                owningProviderInstanceId: ProviderInstanceId.make(
                  row.owning_provider_instance_id,
                ),
              };
        const threadId = ThreadId.make(row.thread_id);
        let existing = pendingTurnItemsByThreadId.get(threadId);
        if (existing === undefined) {
          existing = [];
          pendingTurnItemsByThreadId.set(threadId, existing);
        }
        existing.push(turnItem);
      }

      return { providerThreadsByThreadId, pendingTurnItemsByThreadId };
    });

  const getSettlementCandidates: ProjectionStoreV2Shape["getSettlementCandidates"] = (threadId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<SettlementThreadRow>`
          SELECT t.thread_id, t.payload_json,
            r.run_id AS latest_run_id,
            r.status AS latest_run_status,
            r.requested_at AS latest_run_requested_at,
            json_extract(r.payload_json, '$.startedAt') AS latest_run_started_at,
            r.completed_at AS latest_run_completed_at,
            (
              SELECT message.updated_at
              FROM orchestration_v2_projection_messages message
              WHERE message.thread_id = t.thread_id AND message.role = 'user'
              ORDER BY message.updated_at DESC, message.message_id DESC
              LIMIT 1
            ) AS latest_user_message_at,
            (
              SELECT message.updated_at
              FROM orchestration_v2_projection_messages message
              WHERE message.thread_id = t.thread_id AND message.role = 'user'
                AND json_extract(message.payload_json, '$.createdBy') = 'user'
              ORDER BY message.updated_at DESC, message.message_id DESC
              LIMIT 1
            ) AS latest_user_authored_message_at
          FROM orchestration_v2_projection_threads t
          LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = (
            SELECT latest.run_id FROM orchestration_v2_projection_runs latest
            WHERE latest.thread_id = t.thread_id
            ORDER BY latest.ordinal DESC, latest.run_id DESC
            LIMIT 1
          )
          WHERE t.deleted_at IS NULL${threadId === undefined ? sql`` : sql` AND t.thread_id = ${threadId}`}
            AND json_extract(t.payload_json, '$.archivedAt') IS NULL
            AND json_extract(t.payload_json, '$.settledOverride') IS NULL
            AND json_extract(t.payload_json, '$.pinnedAt') IS NULL
            AND json_extract(t.payload_json, '$.autoSettleDisabledAt') IS NULL
            AND NOT (
              json_extract(t.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
              AND COALESCE(json_extract(t.payload_json, '$.lineage.parentThreadId'), '') GLOB 'tot-project-bot:*'
              AND r.status IS 'failed'
              AND (
                SELECT json_extract(error.payload_json, '$.failure.class')
                FROM orchestration_v2_projection_turn_items error
                WHERE error.thread_id = t.thread_id AND error.run_id = r.run_id
                  AND error.type = 'error' AND error.status = 'failed'
                  AND error.node_id IS json_extract(r.payload_json, '$.rootNodeId')
                ORDER BY error.updated_at DESC, error.ordinal DESC, error.turn_item_id DESC
                LIMIT 1
              ) IS 'usage_limit'
            )
            AND NOT EXISTS (
              SELECT 1 FROM orchestration_v2_projection_runs active
              WHERE active.thread_id = t.thread_id
                AND active.status IN ('preparing', 'starting', 'running', 'waiting')
            )
            AND NOT EXISTS (
              SELECT 1 FROM orchestration_v2_projection_runtime_requests request
              WHERE request.thread_id = t.thread_id AND request.status = 'pending'
            )
          ORDER BY t.updated_at ASC, t.thread_id ASC
        `;
          if (rows.length === 0) return [];
          const threadIds = rows.map((row) => ThreadId.make(row.thread_id));
          const { providerThreadsByThreadId, pendingTurnItemsByThreadId } =
            yield* pendingBackgroundDataByThreadId({
              providerThreadRows: yield* selectShellProviderThreadRows(threadIds),
              pendingTurnItemRows: yield* selectShellPendingTurnItemRows(threadIds),
            });
          return yield* Effect.forEach(rows, (row) =>
            Effect.gen(function* () {
              const thread = yield* decodeThreadPayload(row.payload_json);
              const status = shellStatusFromStoredRunStatus(row.latest_run_status);
              const latestRunId =
                row.latest_run_id === null ? null : RunId.make(row.latest_run_id);
              return {
                ...thread,
                pinnedAt: thread.pinnedAt ?? null,

                autoSettleDisabledAt: thread.autoSettleDisabledAt ?? null,
                snoozedUntil: thread.snoozedUntil ?? null,
                snoozedAt: thread.snoozedAt ?? null,
                status,
                latestRunId,
                latestRunRequestedAt:
                  row.latest_run_requested_at === null
                    ? null
                    : DateTime.makeUnsafe(row.latest_run_requested_at),
                latestRunStartedAt:
                  row.latest_run_started_at === null
                    ? null
                    : DateTime.makeUnsafe(row.latest_run_started_at),
                latestRunCompletedAt:
                  row.latest_run_completed_at === null
                    ? null
                    : DateTime.makeUnsafe(row.latest_run_completed_at),
                latestUserMessageAt:
                  row.latest_user_message_at === null
                    ? null
                    : DateTime.makeUnsafe(row.latest_user_message_at),
                latestUserAuthoredMessageAt:
                  row.latest_user_authored_message_at === null
                    ? null
                    : DateTime.makeUnsafe(row.latest_user_authored_message_at),
                activityRunStatus: null,
                activityRunStartedAt: null,
                pendingRuntimeRequest: null,
                pendingBackgroundTasks: derivePendingBackgroundWork({
                  latestRun:
                    latestRunId === null || status === "idle"
                      ? null
                      : { id: latestRunId, ordinal: 0, status },
                  providerThreads: providerThreadsByThreadId.get(thread.id) ?? [],
                  turnItems: pendingTurnItemsByThreadId.get(thread.id) ?? [],
                  activeProviderThreadId: thread.activeProviderThreadId,
                  hasActiveRun: false,
                  pullRequests: thread.pullRequests,
                }),
              } satisfies ProjectionSettlementCandidate;
            }),
          );
        }),
      )
      .pipe(Effect.mapError((cause) => new ProjectionStoreSetupError({ cause })));

  const getThreadsWithPullRequests: ProjectionStoreV2Shape["getThreadsWithPullRequests"] = (
    threadId,
  ) =>
    Effect.gen(function* () {
      const rows = yield* sql<PayloadRow>`
        SELECT payload_json
        FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NULL${threadId === undefined ? sql`` : sql` AND thread_id = ${threadId}`}
          AND json_extract(payload_json, '$.archivedAt') IS NULL
          AND json_array_length(payload_json, '$.pullRequests') > 0
        ORDER BY updated_at ASC, thread_id ASC
      `;
      return yield* Effect.forEach(rows, (row) =>
        decodeThreadPayload(row.payload_json).pipe(
          Effect.map((thread): ProjectionThreadPullRequests => ({
            id: thread.id,
            projectId: thread.projectId,
            lineage: thread.lineage,
            settledOverride: thread.settledOverride,
            settledAt: thread.settledAt,
            pullRequests: thread.pullRequests ?? [],
          })),
        ),
      );
    }).pipe(Effect.mapError((cause) => new ProjectionStoreSetupError({ cause })));

  const getThreadWorktreePaths: ProjectionStoreV2Shape["getThreadWorktreePaths"] = (includeArchived = false) =>
    sql<{ readonly thread_id: string; readonly worktree_path: string }>`
      SELECT thread_id, json_extract(payload_json, '$.worktreePath') AS worktree_path
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL
        AND (${includeArchived ? 1 : 0} = 1 OR json_extract(payload_json, '$.archivedAt') IS NULL)
        AND json_extract(payload_json, '$.worktreePath') IS NOT NULL
    `.pipe(
      Effect.map((rows) =>
        rows.map((row) => ({
          threadId: ThreadId.make(row.thread_id),
          worktreePath: row.worktree_path,
        })),
      ),
      Effect.mapError((cause) => new ProjectionStoreSetupError({ cause })),
    );

  const shellThreadStateFromRow = (input: {
    readonly row: ShellThreadRow;
    readonly runOrdinalsByThreadId: ReadonlyMap<ThreadId, Map<RunId, number>>;
    readonly itemCountsByThreadId: ReadonlyMap<ThreadId, Map<RunId, number>>;
    readonly providerThreadsByThreadId: ReadonlyMap<
      ThreadId,
      ReadonlyArray<OrchestrationV2ThreadProjection["providerThreads"][number]>
    >;
    readonly pendingTurnItemsByThreadId: ReadonlyMap<
      ThreadId,
      ReadonlyArray<OrchestrationV2TurnItem>
    >;
  }) =>
    Effect.gen(function* () {
      const {
        row,
        runOrdinalsByThreadId,
        itemCountsByThreadId,
        providerThreadsByThreadId,
        pendingTurnItemsByThreadId,
      } = input;
      const thread = yield* decodeThreadPayload(row.payload_json);
      const pendingRuntimeRequest =
        row.pending_request_payload_json !== null
          ? yield* decodeRuntimeRequestPayload(row.pending_request_payload_json)
          : row.pending_secret_request_payload_json !== null
            ? secretRequestAsPendingInput(
                yield* decodeTurnItemPayload(row.pending_secret_request_payload_json),
              )
            : null;
      let terminalFailureItem =
        row.terminal_failure_payload_json === null
          ? null
          : yield* decodeTurnItemPayload(row.terminal_failure_payload_json);
      let latestRunId = row.latest_run_id === null ? null : RunId.make(row.latest_run_id);
      let latestRunStatus = shellStatusFromStoredRunStatus(row.latest_run_status);
      let displayedRunModel = row.displayed_run_model;
      let displayedRunProviderInstanceId = row.displayed_run_provider_instance_id;
      let latestRunRequestedAt =
        row.latest_run_requested_at === null
          ? null
          : DateTime.makeUnsafe(row.latest_run_requested_at);
      let latestRunStartedAt =
        row.latest_run_started_at === null
          ? null
          : DateTime.makeUnsafe(row.latest_run_started_at);
      let latestRunCompletedAt =
        row.latest_run_completed_at === null
          ? null
          : DateTime.makeUnsafe(row.latest_run_completed_at);
      if (row.blocking_run_id !== null && row.blocking_failure_payload_json !== null) {
        const blockingFailure = yield* decodeTurnItemPayload(
          row.blocking_failure_payload_json,
        ).pipe(Effect.orElseSucceed(() => null));
        const blocksQueue =
          threadErrorSummary(
            blockingFailure?.type === "error" ? blockingFailure.failure : null,
            row.last_error,
          ).lastErrorClass === "usage_limit";
        if (blocksQueue && blockingFailure !== null) {
          if (row.activity_run_status === null) {
            displayedRunModel = row.blocking_run_model;
            displayedRunProviderInstanceId = row.blocking_run_provider_instance_id;
          }
          terminalFailureItem = blockingFailure;
          latestRunId = RunId.make(row.blocking_run_id);
          latestRunStatus = "failed";
          latestRunRequestedAt =
            row.blocking_run_requested_at === null
              ? null
              : DateTime.makeUnsafe(row.blocking_run_requested_at);
          latestRunStartedAt =
            row.blocking_run_started_at === null
              ? null
              : DateTime.makeUnsafe(row.blocking_run_started_at);
          latestRunCompletedAt =
            row.blocking_run_completed_at === null
              ? null
              : DateTime.makeUnsafe(row.blocking_run_completed_at);
        }
      }
      const pendingBackgroundTasks = [
        ...derivePendingBackgroundWork({
          latestRun:
            latestRunId === null || latestRunStatus === "idle"
              ? null
              : {
                  id: latestRunId,
                  ordinal: 0,
                  status: latestRunStatus,
                },
          providerThreads: providerThreadsByThreadId.get(thread.id) ?? [],
          turnItems: pendingTurnItemsByThreadId.get(thread.id) ?? [],
          activeProviderThreadId: thread.activeProviderThreadId,
          hasActiveRun: row.active_run_id !== null,
          pullRequests: thread.pullRequests,
        }),
      ];
      return {
        thread,
        latestRunId,
        latestRunStatus,
        displayedRunModel,
        displayedRunProviderInstanceId: displayedRunProviderInstanceId === null
          ? null : ProviderInstanceId.make(displayedRunProviderInstanceId),
        latestRunRequestedAt,
        latestRunStartedAt,
        latestRunCompletedAt,
        activeRunId: row.active_run_id === null ? null : RunId.make(row.active_run_id),
        heldQueueCount: row.held_queue_count,
        activityRunStartedAt:
          row.activity_run_started_at === null
            ? null
            : DateTime.makeUnsafe(row.activity_run_started_at),
        activityRunStatus:
          row.activity_run_status === "preparing" ||
          row.activity_run_status === "starting" ||
          row.activity_run_status === "running" ||
          row.activity_run_status === "waiting"
            ? row.activity_run_status
            : null,
        ...threadErrorSummary(
          terminalFailureItem?.type === "error" ? terminalFailureItem.failure : null,
          row.last_error,
        ),
        pendingRuntimeRequest,
        latestUserMessageAt:
          row.latest_user_message_at === null
            ? null
            : DateTime.makeUnsafe(row.latest_user_message_at),
        latestUserAuthoredMessageAt:
          row.latest_user_authored_message_at === null
            ? null
            : DateTime.makeUnsafe(row.latest_user_authored_message_at),
        hasActionableProposedPlan: row.has_actionable_proposed_plan === 1,
        pendingBackgroundTasks,
        providerInstanceHistory: providerInstanceHistoryForShell({
          threadId: thread.id,
          providerThreads: providerThreadsByThreadId.get(thread.id) ?? [],
        }),
        goal: activeProviderGoalForShell(
          providerThreadsByThreadId.get(thread.id) ?? [],
          thread.activeProviderThreadId,
        ),
        itemCount: row.item_count,
        runlessItemCount: row.runless_item_count,
        updatedAt: thread.updatedAt,
        runOrdinalById: runOrdinalsByThreadId.get(ThreadId.make(row.thread_id)) ?? EMPTY_RUN_MAP,
        itemCountByRunId: itemCountsByThreadId.get(ThreadId.make(row.thread_id)) ?? EMPTY_RUN_MAP,
      } satisfies ShellThreadState;
    });

  const shellThreadStateFromRowSync = (input: {
    readonly row: ShellThreadRow;
    readonly runOrdinalsByThreadId: ReadonlyMap<ThreadId, Map<RunId, number>>;
    readonly itemCountsByThreadId: ReadonlyMap<ThreadId, Map<RunId, number>>;
    readonly providerThreadsByThreadId: ReadonlyMap<
      ThreadId,
      ReadonlyArray<OrchestrationV2ThreadProjection["providerThreads"][number]>
    >;
    readonly pendingTurnItemsByThreadId: ReadonlyMap<
      ThreadId,
      ReadonlyArray<OrchestrationV2TurnItem>
    >;
  }): ShellThreadState | undefined => {
    const {
      row,
      runOrdinalsByThreadId,
      itemCountsByThreadId,
      providerThreadsByThreadId,
      pendingTurnItemsByThreadId,
    } = input;
    const thread = decodeThreadPayload.syncFast?.(row.payload_json);
    if (thread === undefined) return undefined;
    let pendingRuntimeRequest: OrchestrationV2ThreadProjection["runtimeRequests"][number] | null =
      null;
    if (row.pending_request_payload_json !== null) {
      const req = decodeRuntimeRequestPayload.syncFast?.(row.pending_request_payload_json);
      if (req === undefined) return undefined;
      pendingRuntimeRequest = req;
    } else if (row.pending_secret_request_payload_json !== null) {
      const item = decodeTurnItemPayload.syncFast?.(row.pending_secret_request_payload_json);
      if (item === undefined) return undefined;
      pendingRuntimeRequest = secretRequestAsPendingInput(item);
    }
    let terminalFailureItem: OrchestrationV2TurnItem | null = null;
    if (row.terminal_failure_payload_json !== null) {
      const item = decodeTurnItemPayload.syncFast?.(row.terminal_failure_payload_json);
      if (item === undefined) return undefined;
      terminalFailureItem = item;
    }
    let latestRunId = row.latest_run_id === null ? null : RunId.make(row.latest_run_id);
    let latestRunStatus = shellStatusFromStoredRunStatus(row.latest_run_status);
    let displayedRunModel = row.displayed_run_model;
    let displayedRunProviderInstanceId = row.displayed_run_provider_instance_id;
    let latestRunRequestedAt =
      row.latest_run_requested_at === null
        ? null
        : DateTime.makeUnsafe(row.latest_run_requested_at);
    let latestRunStartedAt =
      row.latest_run_started_at === null ? null : DateTime.makeUnsafe(row.latest_run_started_at);
    let latestRunCompletedAt =
      row.latest_run_completed_at === null
        ? null
        : DateTime.makeUnsafe(row.latest_run_completed_at);
    if (row.blocking_run_id !== null && row.blocking_failure_payload_json !== null) {
      const blockingFailure =
        decodeTurnItemPayload.syncFast?.(row.blocking_failure_payload_json) ?? null;
      if (blockingFailure === null) return undefined;
      const blocksQueue =
        threadErrorSummary(
          blockingFailure.type === "error" ? blockingFailure.failure : null,
          row.last_error,
        ).lastErrorClass === "usage_limit";
      if (blocksQueue) {
        if (row.activity_run_status === null) {
          displayedRunModel = row.blocking_run_model;
          displayedRunProviderInstanceId = row.blocking_run_provider_instance_id;
        }
        terminalFailureItem = blockingFailure;
        latestRunId = RunId.make(row.blocking_run_id);
        latestRunStatus = "failed";
        latestRunRequestedAt =
          row.blocking_run_requested_at === null
            ? null
            : DateTime.makeUnsafe(row.blocking_run_requested_at);
        latestRunStartedAt =
          row.blocking_run_started_at === null
            ? null
            : DateTime.makeUnsafe(row.blocking_run_started_at);
        latestRunCompletedAt =
          row.blocking_run_completed_at === null
            ? null
            : DateTime.makeUnsafe(row.blocking_run_completed_at);
      }
    }
    const providerThreads = providerThreadsByThreadId.get(thread.id) ?? [];
    const pendingBackgroundTasks = [
      ...derivePendingBackgroundWork({
        latestRun:
          latestRunId === null || latestRunStatus === "idle"
            ? null
            : { id: latestRunId, ordinal: 0, status: latestRunStatus },
        providerThreads,
        turnItems: pendingTurnItemsByThreadId.get(thread.id) ?? [],
        activeProviderThreadId: thread.activeProviderThreadId,
        hasActiveRun: row.active_run_id !== null,
        pullRequests: thread.pullRequests,
      }),
    ];
    return {
      thread,
      latestRunId,
      latestRunStatus,
      displayedRunModel,
      displayedRunProviderInstanceId:
        displayedRunProviderInstanceId === null
          ? null
          : ProviderInstanceId.make(displayedRunProviderInstanceId),
      latestRunRequestedAt,
      latestRunStartedAt,
      latestRunCompletedAt,
      activeRunId: row.active_run_id === null ? null : RunId.make(row.active_run_id),
      heldQueueCount: row.held_queue_count,
      activityRunStartedAt:
        row.activity_run_started_at === null
          ? null
          : DateTime.makeUnsafe(row.activity_run_started_at),
      activityRunStatus:
        row.activity_run_status === "preparing" ||
        row.activity_run_status === "starting" ||
        row.activity_run_status === "running" ||
        row.activity_run_status === "waiting"
          ? row.activity_run_status
          : null,
      ...threadErrorSummary(
        terminalFailureItem?.type === "error" ? terminalFailureItem.failure : null,
        row.last_error,
      ),
      pendingRuntimeRequest,
      latestUserMessageAt:
        row.latest_user_message_at === null
          ? null
          : DateTime.makeUnsafe(row.latest_user_message_at),
      latestUserAuthoredMessageAt:
        row.latest_user_authored_message_at === null
          ? null
          : DateTime.makeUnsafe(row.latest_user_authored_message_at),
      hasActionableProposedPlan: row.has_actionable_proposed_plan === 1,
      pendingBackgroundTasks,
      providerInstanceHistory: providerInstanceHistoryForShell({
        threadId: thread.id,
        providerThreads,
      }),
      goal: activeProviderGoalForShell(providerThreads, thread.activeProviderThreadId),
      itemCount: row.item_count,
      runlessItemCount: row.runless_item_count,
      updatedAt: thread.updatedAt,
      runOrdinalById: runOrdinalsByThreadId.get(ThreadId.make(row.thread_id)) ?? EMPTY_RUN_MAP,
      itemCountByRunId: itemCountsByThreadId.get(ThreadId.make(row.thread_id)) ?? EMPTY_RUN_MAP,
    } satisfies ShellThreadState;
  };

  const shellSnapshotReadError = (cause: unknown) =>
    new ProjectionStoreReadError({ threadId: ThreadId.make("thread:shell"), cause });

  const readShellSnapshotRows = (options: ShellSnapshotOptions | undefined) =>
    Effect.gen(function* () {
      const location = options?.location;
      const projectId = options?.projectId;
      const unsettledOnly = options?.unsettledOnly ?? false;
      const unfiltered =
        options === undefined ||
        (location === undefined && projectId === undefined && !unsettledOnly);

      type BulkThreadBaseRow = {
        readonly thread_id: string;
        readonly payload_json: string;
        readonly provider_instance_id: string;
        readonly forked_from_run_source_thread_id: string | null;
      };
      type BulkRunRow = {
        readonly thread_id: string;
        readonly run_id: string;
        readonly ordinal: number;
        readonly status: string;
        readonly provider_instance_id: string | null;
        readonly requested_at: string | null;
        readonly completed_at: string | null;
        readonly started_at: string | null;
        readonly work_started_at: string | null;
        readonly queue_held: number | null;
        readonly model: string | null;
        readonly root_node_id: string | null;
      };
      type BulkItemCountRow = {
        readonly thread_id: string;
        readonly run_id: string | null;
        readonly item_count: number;
      };
      type BulkUserMessageRow = {
        readonly thread_id: string;
        readonly latest_user_message_at: string | null;
        readonly latest_user_authored_message_at: string | null;
      };
      type BulkPendingRequestRow = {
        readonly thread_id: string;
        readonly payload_json: string;
      };
      type BulkActionablePlanRow = {
        readonly thread_id: string;
      };
      type BulkLastErrorRow = {
        readonly thread_id: string;
        readonly provider_instance_id: string;
        readonly last_error: string | null;
      };

      const [
        baseThreads,
        allRuns,
        allItemCounts,
        userMessageRows,
        pendingRequestRows,
        actionablePlanRows,
        lastErrorRows,
        sequenceRows,
        allProviderThreadRows,
        allPendingTurnItemRows,
      ] = yield* Effect.all(
        [
          sql<BulkThreadBaseRow>`
            SELECT
              t.thread_id,
              t.payload_json,
              t.provider_instance_id,
              CASE
                WHEN json_extract(t.payload_json, '$.forkedFrom.type') = 'run'
                  THEN json_extract(t.payload_json, '$.forkedFrom.threadId')
                ELSE NULL
              END AS forked_from_run_source_thread_id
            FROM orchestration_v2_projection_threads t
            WHERE t.deleted_at IS NULL${
              projectId === undefined ? sql`` : sql` AND t.project_id = ${projectId}`
            }${
              location === "active"
                ? sql` AND json_extract(t.payload_json, '$.archivedAt') IS NULL`
                : location === "archive"
                  ? sql` AND json_extract(t.payload_json, '$.archivedAt') IS NOT NULL`
                  : sql``
            }${
              unsettledOnly
                ? sql` AND json_extract(t.payload_json, '$.settledAt') IS NULL AND json_extract(t.payload_json, '$.settledOverride') IS NOT 'settled'`
                : sql``
            }
            ORDER BY t.updated_at ASC, t.thread_id ASC
          `,
          sql<BulkRunRow>`
            SELECT
              thread_id,
              run_id,
              ordinal,
              status,
              provider_instance_id,
              requested_at,
              completed_at,
              json_extract(payload_json, '$.startedAt') AS started_at,
              json_extract(payload_json, '$.workStartedAt') AS work_started_at,
              json_extract(payload_json, '$.queueHeld') AS queue_held,
              json_extract(payload_json, '$.modelSelection.model') AS model,
              json_extract(payload_json, '$.rootNodeId') AS root_node_id
            FROM orchestration_v2_projection_runs
          `,
          sql<BulkItemCountRow>`
            SELECT thread_id, run_id, COUNT(*) AS item_count
            FROM orchestration_v2_projection_turn_items
            GROUP BY thread_id, run_id
          `,
          sql<BulkUserMessageRow>`
            SELECT
              thread_id,
              MAX(updated_at) AS latest_user_message_at,
              MAX(CASE WHEN json_extract(payload_json, '$.createdBy') = 'user' THEN updated_at END) AS latest_user_authored_message_at
            FROM orchestration_v2_projection_messages
            WHERE role = 'user'
            GROUP BY thread_id
          `,
          sql<BulkPendingRequestRow>`
            SELECT thread_id, payload_json
            FROM orchestration_v2_projection_runtime_requests
            WHERE status = 'pending'
            ORDER BY created_at DESC, runtime_request_id DESC
          `,
          sql<BulkActionablePlanRow>`
            SELECT DISTINCT thread_id
            FROM orchestration_v2_projection_plans
            WHERE kind = 'proposed_plan' AND status = 'active'
          `,
          sql<BulkLastErrorRow>`
            SELECT
              binding.thread_id,
              session.provider_instance_id,
              json_extract(session.payload_json, '$.lastError') AS last_error
            FROM orchestration_v2_projection_threads t
            CROSS JOIN orchestration_v2_projection_provider_session_bindings binding
              INDEXED BY orchestration_v2_projection_provider_session_bindings_thread_idx
              ON binding.thread_id = t.thread_id
            CROSS JOIN orchestration_v2_projection_provider_sessions session
              ON session.provider_session_id = binding.provider_session_id
            WHERE t.deleted_at IS NULL
              AND session.provider_instance_id = t.provider_instance_id
            ORDER BY session.updated_at DESC, session.provider_session_id DESC
          `,
          sql<{ readonly snapshot_sequence: number | null }>`
            SELECT MAX(sequence) AS snapshot_sequence
            FROM orchestration_events
            WHERE application_event_version = 2
              AND aggregate_kind = 'thread'
          `,
          unfiltered ? selectShellProviderThreadRows() : Effect.succeed(null),
          unfiltered ? selectShellPendingTurnItemRows() : Effect.succeed(null),
        ],
        { concurrency: "unbounded" },
      );

      const isNewerOrdinal = (a: BulkRunRow, b: BulkRunRow) =>
        a.ordinal > b.ordinal || (a.ordinal === b.ordinal && a.run_id > b.run_id);
      const isLaterExecuted = (a: BulkRunRow, b: BulkRunRow) => {
        const aNull = a.completed_at === null ? 1 : 0;
        const bNull = b.completed_at === null ? 1 : 0;
        if (aNull !== bNull) return aNull > bNull;
        if (a.completed_at !== b.completed_at) {
          return (a.completed_at ?? "") > (b.completed_at ?? "");
        }
        return isNewerOrdinal(a, b);
      };

      const presentedByThread = new Map<string, BulkRunRow>();
      const activityByThread = new Map<string, BulkRunRow>();
      const activeRunByThread = new Map<string, BulkRunRow>();
      const executedByThread = new Map<string, BulkRunRow>();
      const heldQueueByThread = new Map<string, number>();
      const rolledBackRuns = new Set<string>();
      const activeOrWaitingRunsByThread = new Map<string, Set<string>>();

      for (let i = 0; i < allRuns.length; i++) {
        const r = allRuns[i]!;
        const tid = r.thread_id;
        if (r.status === "rolled_back") rolledBackRuns.add(r.run_id);
        const isHeldQueue = r.status === "queued" && r.queue_held === 1;
        if (isHeldQueue) {
          heldQueueByThread.set(tid, (heldQueueByThread.get(tid) ?? 0) + 1);
        } else {
          const prev = presentedByThread.get(tid);
          if (prev === undefined || isNewerOrdinal(r, prev)) presentedByThread.set(tid, r);
        }
        if (
          r.status === "preparing" ||
          r.status === "starting" ||
          r.status === "running" ||
          r.status === "waiting"
        ) {
          const prevAct = activityByThread.get(tid);
          if (prevAct === undefined || isNewerOrdinal(r, prevAct)) activityByThread.set(tid, r);
          let set = activeOrWaitingRunsByThread.get(tid);
          if (set === undefined) {
            set = new Set();
            activeOrWaitingRunsByThread.set(tid, set);
          }
          set.add(r.run_id);
          if (r.status !== "waiting") {
            const prevActive = activeRunByThread.get(tid);
            if (prevActive === undefined || isNewerOrdinal(r, prevActive)) {
              activeRunByThread.set(tid, r);
            }
          }
        }
        if (r.status !== "queued" && !(r.status === "cancelled" && r.started_at === null)) {
          const prevExec = executedByThread.get(tid);
          if (prevExec === undefined || isLaterExecuted(r, prevExec)) executedByThread.set(tid, r);
        }
      }

      const itemCountByThread = new Map<string, number>();
      const runlessCountByThread = new Map<string, number>();
      for (let i = 0; i < allItemCounts.length; i++) {
        const row = allItemCounts[i]!;
        if (row.run_id === null) {
          runlessCountByThread.set(
            row.thread_id,
            (runlessCountByThread.get(row.thread_id) ?? 0) + row.item_count,
          );
          itemCountByThread.set(
            row.thread_id,
            (itemCountByThread.get(row.thread_id) ?? 0) + row.item_count,
          );
        } else if (!rolledBackRuns.has(row.run_id)) {
          itemCountByThread.set(
            row.thread_id,
            (itemCountByThread.get(row.thread_id) ?? 0) + row.item_count,
          );
        }
      }

      const userMessagesByThread = new Map<string, BulkUserMessageRow>();
      for (let i = 0; i < userMessageRows.length; i++) {
        const row = userMessageRows[i]!;
        userMessagesByThread.set(row.thread_id, row);
      }
      const pendingRequestByThread = new Map<string, string>();
      for (let i = 0; i < pendingRequestRows.length; i++) {
        const row = pendingRequestRows[i]!;
        if (!pendingRequestByThread.has(row.thread_id)) {
          pendingRequestByThread.set(row.thread_id, row.payload_json);
        }
      }
      const actionablePlanThreads = new Set<string>();
      for (let i = 0; i < actionablePlanRows.length; i++) {
        actionablePlanThreads.add(actionablePlanRows[i]!.thread_id);
      }
      const lastErrorByThreadProvider = new Map<string, string | null>();
      for (let i = 0; i < lastErrorRows.length; i++) {
        const row = lastErrorRows[i]!;
        const key = `${row.thread_id}\0${row.provider_instance_id}`;
        if (!lastErrorByThreadProvider.has(key)) {
          lastErrorByThreadProvider.set(key, row.last_error);
        }
      }

      // Collect only failed presented/blocked runs and active/waiting runs that exist on target threads.
      const failedLookups: Array<{
        readonly threadId: string;
        readonly runId: string;
        readonly nodeId: string | null;
      }> = [];
      const seenFailedLookups = new Set<string>();
      const addFailedLookup = (tid: string, run: BulkRunRow) => {
        const key = `${tid}\0${run.run_id}\0${run.root_node_id ?? "\u0001NULL"}`;
        if (seenFailedLookups.has(key)) return;
        seenFailedLookups.add(key);
        failedLookups.push({ threadId: tid, runId: run.run_id, nodeId: run.root_node_id });
      };
      const activeSecretThreadIds = new Set<string>();
      for (let i = 0; i < baseThreads.length; i++) {
        const tid = baseThreads[i]!.thread_id;
        const pres = presentedByThread.get(tid);
        if (pres !== undefined && pres.status === "failed") addFailedLookup(tid, pres);
        const exec = executedByThread.get(tid);
        if (exec !== undefined && exec.status === "failed") addFailedLookup(tid, exec);
        if (activeOrWaitingRunsByThread.has(tid)) activeSecretThreadIds.add(tid);
      }

      type FailureItemRow = {
        readonly thread_id: string;
        readonly run_id: string;
        readonly node_id: string | null;
        readonly payload_json: string;
      };
      type SecretItemRow = {
        readonly thread_id: string;
        readonly run_id: string;
        readonly payload_json: string;
      };
      const [failureRows, secretRows] = yield* Effect.all(
        [
          failedLookups.length === 0
            ? Effect.succeed([] as ReadonlyArray<FailureItemRow>)
            : sql<FailureItemRow>`
                SELECT item.thread_id, item.run_id, item.node_id, item.payload_json AS shell_failure_payload_json
                FROM json_each(${encodeFailedRunLookups(failedLookups)}) AS wanted
                CROSS JOIN orchestration_v2_projection_turn_items item
                  INDEXED BY orchestration_v2_projection_turn_items_failed_error_idx
                  ON item.thread_id = json_extract(wanted.value, '$.threadId')
                    AND item.run_id = json_extract(wanted.value, '$.runId')
                    AND item.node_id IS json_extract(wanted.value, '$.nodeId')
                WHERE item.type = 'error'
                  AND item.status = 'failed'
                ORDER BY item.updated_at DESC, item.ordinal DESC, item.turn_item_id DESC
              `.pipe(
                Effect.map((rows) =>
                  rows.map(
                    (r: unknown): FailureItemRow => {
                      const row = r as {
                        readonly thread_id: string;
                        readonly run_id: string;
                        readonly node_id: string | null;
                        readonly shell_failure_payload_json: string;
                      };
                      return {
                        thread_id: row.thread_id,
                        run_id: row.run_id,
                        node_id: row.node_id,
                        payload_json: row.shell_failure_payload_json,
                      };
                    },
                  ),
                ),
              ),
          activeSecretThreadIds.size === 0
            ? Effect.succeed([] as ReadonlyArray<SecretItemRow>)
            : sql<SecretItemRow>`
                SELECT item.thread_id, item.run_id, item.payload_json
                FROM orchestration_v2_projection_turn_items item
                WHERE item.type = 'secret_request'
                  AND item.status = 'waiting'
                  AND item.thread_id IN (SELECT value FROM json_each(${encodeIdList([...activeSecretThreadIds])}))
                ORDER BY item.updated_at DESC, item.turn_item_id DESC
              `,
        ],
        { concurrency: "unbounded" },
      );

      const failureByKey = new Map<string, string>();
      for (let i = 0; i < failureRows.length; i++) {
        const row = failureRows[i]!;
        const key = `${row.thread_id}\0${row.run_id}\0${row.node_id ?? "\u0001NULL"}`;
        if (!failureByKey.has(key)) failureByKey.set(key, row.payload_json);
      }
      const secretByThread = new Map<string, string>();
      for (let i = 0; i < secretRows.length; i++) {
        const row = secretRows[i]!;
        if (
          !secretByThread.has(row.thread_id) &&
          activeOrWaitingRunsByThread.get(row.thread_id)?.has(row.run_id)
        ) {
          secretByThread.set(row.thread_id, row.payload_json);
        }
      }

      const targetThreadRows: Array<ShellThreadRow> = [];
      for (let i = 0; i < baseThreads.length; i++) {
        const t = baseThreads[i]!;
        const tid = t.thread_id;
        const pres = presentedByThread.get(tid);
        const act = activityByThread.get(tid);
        const activeRun = activeRunByThread.get(tid);
        const exec = executedByThread.get(tid);
        const blocked = exec !== undefined && exec.status === "failed" ? exec : undefined;
        const userMsgs = userMessagesByThread.get(tid);
        targetThreadRows.push({
          thread_id: tid,
          payload_json: t.payload_json,
          forked_from_run_source_thread_id: t.forked_from_run_source_thread_id,
          latest_run_id: pres?.run_id ?? null,
          latest_run_status: pres?.status ?? null,
          displayed_run_model: (act ?? pres)?.model ?? null,
          displayed_run_provider_instance_id: (act ?? pres)?.provider_instance_id ?? null,
          blocking_run_model: blocked?.model ?? null,
          blocking_run_provider_instance_id: blocked?.provider_instance_id ?? null,
          latest_run_requested_at: pres?.requested_at ?? null,
          latest_run_started_at: pres?.started_at ?? null,
          latest_run_completed_at: pres?.completed_at ?? null,
          active_run_id: activeRun?.run_id ?? null,
          held_queue_count: heldQueueByThread.get(tid) ?? 0,
          activity_run_status: act?.status ?? null,
          activity_run_started_at:
            act === undefined ? null : (act.work_started_at ?? act.started_at ?? act.requested_at),
          last_error: lastErrorByThreadProvider.get(`${tid}\0${t.provider_instance_id}`) ?? null,
          terminal_failure_payload_json:
            pres !== undefined && pres.status === "failed"
              ? (failureByKey.get(`${tid}\0${pres.run_id}\0${pres.root_node_id ?? "\u0001NULL"}`) ??
                null)
              : null,
          blocking_run_id: blocked?.run_id ?? null,
          blocking_run_requested_at: blocked?.requested_at ?? null,
          blocking_run_started_at: blocked?.started_at ?? null,
          blocking_run_completed_at: blocked?.completed_at ?? null,
          blocking_failure_payload_json:
            blocked !== undefined
              ? (failureByKey.get(
                  `${tid}\0${blocked.run_id}\0${blocked.root_node_id ?? "\u0001NULL"}`,
                ) ?? null)
              : null,
          pending_request_payload_json: pendingRequestByThread.get(tid) ?? null,
          pending_secret_request_payload_json: secretByThread.get(tid) ?? null,
          latest_user_message_at: userMsgs?.latest_user_message_at ?? null,
          latest_user_authored_message_at: userMsgs?.latest_user_authored_message_at ?? null,
          has_actionable_proposed_plan: actionablePlanThreads.has(tid) ? 1 : 0,
          item_count: itemCountByThread.get(tid) ?? 0,
          runless_item_count: runlessCountByThread.get(tid) ?? 0,
        });
      }

      const targetThreadIds = new Set(
        targetThreadRows.map((row) => ThreadId.make(row.thread_id)),
      );
      const rowsByThreadId = new Map(
        targetThreadRows.map((row) => [ThreadId.make(row.thread_id), row] as const),
      );
      const pendingSourceIds = targetThreadRows.flatMap((row) =>
        row.forked_from_run_source_thread_id === null
          ? []
          : [ThreadId.make(row.forked_from_run_source_thread_id)],
      );
      while (pendingSourceIds.length > 0) {
        const sourceId = pendingSourceIds.pop();
        if (sourceId === undefined || rowsByThreadId.has(sourceId)) continue;
        const source = (yield* selectShellThreadRows(sourceId))[0];
        if (source === undefined) continue;
        rowsByThreadId.set(sourceId, source);
        if (source.forked_from_run_source_thread_id !== null) {
          pendingSourceIds.push(ThreadId.make(source.forked_from_run_source_thread_id));
        }
      }
      const threadRows = [...rowsByThreadId.values()];
      const threadIds = [...rowsByThreadId.keys()];
      const forkSourceIdSet = new Set<string>(shellForkSourceIds(threadRows));
      const runRows: Array<ShellRunRow> = [];
      const itemCountRows: Array<ShellRunItemCountRow> = [];
      if (forkSourceIdSet.size > 0) {
        for (let i = 0; i < allRuns.length; i++) {
          const r = allRuns[i]!;
          if (forkSourceIdSet.has(r.thread_id)) {
            runRows.push({ thread_id: r.thread_id, run_id: r.run_id, ordinal: r.ordinal });
          }
        }
        for (let i = 0; i < allItemCounts.length; i++) {
          const row = allItemCounts[i]!;
          if (row.run_id !== null && forkSourceIdSet.has(row.thread_id)) {
            itemCountRows.push({
              thread_id: row.thread_id,
              run_id: row.run_id,
              item_count: row.item_count,
            });
          }
        }
      }
      const [providerThreadRows, pendingTurnItemRows] =
        allProviderThreadRows !== null && allPendingTurnItemRows !== null
          ? [allProviderThreadRows, allPendingTurnItemRows]
          : yield* Effect.all(
              [
                threadIds.length === 0
                  ? Effect.succeed([] as ReadonlyArray<PayloadRow & { readonly thread_id: string }>)
                  : selectShellProviderThreadRows(threadIds),
                threadIds.length === 0
                  ? Effect.succeed([] as ReadonlyArray<ShellPendingTurnItemRow>)
                  : selectShellPendingTurnItemRows(threadIds),
              ],
              { concurrency: "unbounded" },
            );
      return {
        targetThreadIds,
        threadRows,
        runRows,
        itemCountRows,
        sequenceRows,
        providerThreadRows,
        pendingTurnItemRows,
      };
    });

  const decodeShellSnapshot = ({
    targetThreadIds,
    threadRows,
    runRows,
    itemCountRows,
    sequenceRows,
    providerThreadRows,
    pendingTurnItemRows,
  }: Effect.Success<ReturnType<typeof readShellSnapshotRows>>) =>
    Effect.gen(function* () {
      const { runOrdinalsByThreadId, itemCountsByThreadId } = runMapsByThreadId({
        runRows,
        itemCountRows,
      });
      const { providerThreadsByThreadId, pendingTurnItemsByThreadId } =
        yield* pendingBackgroundDataByThreadId({ providerThreadRows, pendingTurnItemRows });
      const states: Array<ShellThreadState> = [];
      for (let i = 0; i < threadRows.length; i++) {
        const row = threadRows[i]!;
        const stateInput = {
          row,
          runOrdinalsByThreadId,
          itemCountsByThreadId,
          providerThreadsByThreadId,
          pendingTurnItemsByThreadId,
        };
        states.push(
          shellThreadStateFromRowSync(stateInput) ?? (yield* shellThreadStateFromRow(stateInput)),
        );
      }
      const statesByThreadId = new Map(states.map((state) => [state.thread.id, state]));

      const shells = states
        .filter((state) => targetThreadIds.has(state.thread.id))
        .map((state) =>
          shellFromState({
            state,
            visibleItemCount: visibleItemCountForShell({
              threadId: state.thread.id,
              statesByThreadId,
            }),
          }),
        );

      return {
        schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
        snapshotSequence: sequenceRows[0]?.snapshot_sequence ?? 0,
        threads: shells.filter((thread) => thread.archivedAt === null),
        archivedThreads: shells.filter((thread) => thread.archivedAt !== null),
      };
    }).pipe(Effect.mapError(shellSnapshotReadError));

  const readShellSnapshot: ProjectionStoreV2Shape["readShellSnapshot"] = (options) =>
    readShellSnapshotRows(options).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(shellSnapshotReadError),
      Effect.map(decodeShellSnapshot),
    );

  const getShellSnapshot: ProjectionStoreV2Shape["getShellSnapshot"] = (options) =>
    sql
      .withTransaction(readShellSnapshotRows(options))
      .pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(shellSnapshotReadError),
        Effect.flatMap(decodeShellSnapshot),
      );

  const getThreadShell: ProjectionStoreV2Shape["getThreadShell"] = (threadId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const rowsByThreadId = new Map<ThreadId, ShellThreadRow>();
          const pending: Array<ThreadId> = [threadId];
          while (pending.length > 0) {
            const nextId = pending.pop();
            if (nextId === undefined || rowsByThreadId.has(nextId)) {
              continue;
            }
            const rows = yield* selectShellThreadRows(nextId);
            const row = rows[0];
            if (row === undefined) {
              continue;
            }
            rowsByThreadId.set(nextId, row);
            if (row.forked_from_run_source_thread_id !== null) {
              pending.push(ThreadId.make(row.forked_from_run_source_thread_id));
            }
          }
          if (!rowsByThreadId.has(threadId)) {
            return null;
          }

          const threadIds = [...rowsByThreadId.keys()];
          const forkSourceIds = shellForkSourceIds([...rowsByThreadId.values()]);
          const [runRows, itemCountRows, providerThreadRows, pendingTurnItemRows] =
            yield* Effect.all([
              forkSourceIds.length === 0
                ? Effect.succeed([] as ReadonlyArray<ShellRunRow>)
                : selectShellRunRows(forkSourceIds),
              forkSourceIds.length === 0
                ? Effect.succeed([] as ReadonlyArray<ShellRunItemCountRow>)
                : selectShellRunItemCounts(forkSourceIds),
              selectShellProviderThreadRows(threadIds),
              selectShellPendingTurnItemRows(threadIds),
            ]);
          const { runOrdinalsByThreadId, itemCountsByThreadId } = runMapsByThreadId({
            runRows,
            itemCountRows,
          });
          const { providerThreadsByThreadId, pendingTurnItemsByThreadId } =
            yield* pendingBackgroundDataByThreadId({ providerThreadRows, pendingTurnItemRows });

          const states = yield* Effect.forEach([...rowsByThreadId.values()], (row) =>
            shellThreadStateFromRow({
              row,
              runOrdinalsByThreadId,
              itemCountsByThreadId,
              providerThreadsByThreadId,
              pendingTurnItemsByThreadId,
            }),
          );
          const statesByThreadId = new Map(states.map((state) => [state.thread.id, state]));
          const state = statesByThreadId.get(threadId);
          if (state === undefined) {
            return null;
          }
          return shellFromState({
            state,
            visibleItemCount: visibleItemCountForShell({ threadId, statesByThreadId }),
          });
        }),
      )
      .pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause })),
      );

  return {
    apply,
    getShellSnapshot,
    readShellSnapshot,
    getThreadShell,
    getThread,
    getSettlementCandidates,
    getThreadsWithPullRequests,
    getThreadWorktreePaths,
    getThreadProjection,
    getTurnStartContext,
    getContextHandoffs,
    getTurnStartHistory,
    getUnacknowledgedTotOutcomes,
    acknowledgeTotOutcomes,
    getRuntimeRecoveryProjection,
    getRunningTurnContext,
    getThreadProviderContext,
    getRuntimeResponseContext,
    getCheckpointContext,
    getCheckpointCaptureContext,
    getRunMessage,
    canStartQueuedRun,
    getPendingNativeUserInputs,
    hasUnpairedRunInterruptRequest,
    isNodeStored,
    getMessageCount,
    getRunCount,
    getNextTurnItemOrdinal,
    getTurnItem,
    getNativeFailureEvidence,
    getNativeAttemptObservations,
    getThreadRecords,
    getRuntimeRequest,
    getPlan,
    getProviderControlContext,
    getLimitRecoveryCandidates,
    getRecoveryThreadIds,
    getUnreadableThreadIds,
    getThreadSnapshot,
    getThreadSnapshotWindow,
    getTimelinePage,
    getThreadHistoryPage,
    searchThread,
    searchThreadStream,
    getThreadAttachmentIds,
  } satisfies ProjectionStoreV2Shape;
});
