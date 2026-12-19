import {
  isAsyncUserQuestion,
  isProjectWorkerThread,
  isSupersededWorkerQuestion,
} from "@t3tools/shared/projectWorkerQuestion";
import { workerAssignment } from "../../../../packages/shared/src/totOutcome.ts";
import {
  latestExecutedRun,
  latestRootProviderFailure,
  runRanAfter,
  usageLimitBlockedRun,
} from "@t3tools/shared/orchestrationV2ThreadError";
import {
  type ChatAttachment,
  type ModelSelection,
  OrchestrationV2Command,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2AppThread,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2ContextTransferResolution,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  latestProviderTurnForAttempt,
  ProviderInstanceId,
  type ProviderSessionId,
  RunId,
  TurnItemId,
} from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { isNativeMaintenanceCommand, resolveMessageDispatchIntent } from "./CommandPolicy.ts";
import { notificationTurnItem } from "@t3tools/provider-core/server/notification";
import { cancelledBeforeStart, isRestartContinuationSource } from "./RestartBackgroundNote.ts";
import { isUndeliveredMailboxSteer } from "./NotificationMailbox.ts";
import type { PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import { threadShellFromProjection, type ProjectionRecordFilter } from "./ProjectionStore.ts";
import {
  makeSubagentChildThread,
  subagentThreadTitle,
} from "@t3tools/provider-core/server/subagentProjection";
import type { OrchestratorRunControl } from "./OrchestratorRunControl.ts";
import {
  StartupSteerPending,
  WORKSPACE_PREPARATION_INPUT,
  appendContextHandoffId,
  commandThreadId,
  contextSourcePointForRun,
  delegatedCompletionWakeDetail,
  isBlockingRun,
  isGoalCommand,
  isHandoffSourceRun,
  isPendingUserDecision,
  lastDeliveredRunForProviderThread,
  latestContextTransfer,
  nextRunOrdinal,
  pendingForkTransferForThread,
  pendingMergeBackTransfersForThread,
  pendingThreadTitleGenerationEffect,
  providerThreadForRun,
  providerTurnForRun,
  rootProviderThreadsForProvider,
  shouldPrepareLegacyImportHandoff,
  visibleDeltaRunOrdinals,
  wakeWorkStartedAt,
  withQueueHold,
  type StartupSteer,
} from "./OrchestratorModel.ts";
import {
  OrchestratorCommandRejectedError,
  OrchestratorDispatchError,
  OrchestratorProjectRecoveryDeferredError,
  OrchestratorProjectionError,
  OrchestratorProviderAdapterError,
} from "./OrchestratorErrors.ts";

export function createOrchestratorMessageDispatch(deps: OrchestratorRunControl) {
  const {
    assertProjectContinuation,
    checkpointService,
    commandPolicy,
    contextHandoffService,
    emit,
    enforceCommandPolicy,
    eventSink,
    getProjectionWithPendingEvents,
    idAllocator,
    mapDispatchError,
    nextTurnItemOrdinal,
    projectionStore,
    providerAdapters,
    providerSessionIdFor,
    providerSessions,
    providerSwitchService,
    readHandoffItems,
    runtimePolicy,
    stopReachedRun,
  } = deps;

  const hasPendingSteeringDecision = Effect.fnUntraced(function* (
    command: OrchestrationV2ServerCommand,
    projection: Pick<OrchestrationV2ThreadProjection, "runtimeRequests"> &
      Partial<Pick<OrchestrationV2ThreadProjection, "nodes">>,
    targetRunId: RunId,
  ) {
    for (const request of projection.runtimeRequests.filter(isPendingUserDecision)) {
      const owner =
        projection.nodes?.find((node) => node.id === request.nodeId)?.runId ??
        (yield* projectionStore
          .getRuntimeResponseContext(commandThreadId(command), request.id)
          .pipe(mapDispatchError(command))).node?.runId;
      if (owner == null || owner === targetRunId) return true;
    }
    return false;
  });

  const dispatchSteerIntoRun = (input: {
    readonly command: Extract<
      OrchestrationV2Command,
      { readonly type: "message.dispatch" | "queued-message.promote-to-steer" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      | "runs"
      | "messages"
      | "providerSessions"
      | "providerThreads"
      | "providerTurns"
      | "subagents"
      | "attempts"
      | "nodes"
      | "thread"
      | "turnItems"
    >;
    readonly modelSelection: ModelSelection;
    readonly targetRunId: OrchestrationV2Run["id"];
    readonly messageId: OrchestrationV2ConversationMessage["id"];
    readonly text: string;
    readonly attachments: ReadonlyArray<ChatAttachment>;
    readonly context?: import("@t3tools/contracts").OrchestrationMessageContext | undefined;
    readonly createdBy: OrchestrationV2ConversationMessage["createdBy"];
    readonly creationSource: OrchestrationV2ConversationMessage["creationSource"];
    readonly scheduledTaskId?: OrchestrationV2ConversationMessage["scheduledTaskId"];
    readonly senderThreadId?: OrchestrationV2ConversationMessage["senderThreadId"];
    readonly delegatedCompletion?: OrchestrationV2ConversationMessage["delegatedCompletion"];
    readonly forceRestart: boolean;
  }) =>
    Effect.gen(function* () {
      const targetRun = input.projection.runs.find(
        (candidate) => candidate.id === input.targetRunId,
      );
      if (targetRun === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `Target run ${input.targetRunId} was not found.`,
        });
      }
      if (isNativeMaintenanceCommand(input)) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause:
            input.text.trim().toLowerCase() === "/compact"
              ? "Context compaction must run as a separate turn. Queue it or wait for the active turn to finish."
              : "Signing out must run as a separate turn. Queue it or wait for the active turn to finish.",
        });
      }
      if (isGoalCommand(input)) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause:
            "Goal commands must run as a separate turn. Queue it or wait for the active turn to finish.",
        });
      }
      const targetMessage = input.projection.messages.find(
        (message) => message.id === targetRun.userMessageId,
      );
      if (targetMessage !== undefined && isNativeMaintenanceCommand(targetMessage)) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause:
            targetMessage.text.trim().toLowerCase() === "/compact"
              ? "Wait for context compaction to finish before steering the thread."
              : "Wait for sign-out to finish before steering the thread.",
        });
      }
      const rootNodeId = targetRun.rootNodeId;
      if (rootNodeId === null) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `Target run ${targetRun.id} has no root node.`,
        });
      }
      if (targetRun.status !== "running") {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `Target run ${targetRun.id} is ${targetRun.status} and cannot be steered.`,
        });
      }
      const providerThread = input.projection.providerThreads.find(
        (candidate) => candidate.id === targetRun.providerThreadId,
      );
      if (providerThread === undefined || providerThread.providerSessionId === null) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `Provider thread ${targetRun.providerThreadId} has no active provider session for steering.`,
        });
      }
      const providerSessionId = providerThread.providerSessionId;
      const providerTurn = input.projection.providerTurns.find(
        (candidate) =>
          candidate.runAttemptId === targetRun.activeAttemptId &&
          candidate.nodeId === rootNodeId &&
          candidate.status === "running",
      );
      if (providerTurn === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `No running provider turn found for active run ${targetRun.id}.`,
        });
      }
      const sessionOption = yield* providerSessions.get(providerSessionId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: input.command.commandId,
              commandType: input.command.type,
              cause,
            }),
        ),
      );
      if (Option.isNone(sessionOption)) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `Provider session ${providerThread.providerSessionId} is not active.`,
        });
      }

      const session = sessionOption.value;
      if (!input.forceRestart) {
        const { turns } = session.providerSession.capabilities;
        if (!turns.supportsActiveSteering || turns.activeSteeringInterruptsTools) {
          return yield* new OrchestratorCommandRejectedError({
            commandId: input.command.commandId,
            commandType: input.command.type,
            cause: "This provider cannot steer the active turn without interrupting it.",
          });
        }
        const control = yield* projectionStore
          .getThreadRecords(input.command.threadId, ["runtimeRequests", "turnItems"], {
            runtimeRequestStatuses: ["pending"],
            turnItemRunIds: [targetRun.id],
            turnItemTypes: ["compaction", "run_interrupt_request"],
          })
          .pipe(mapDispatchError(input.command));
        if (
          input.projection.runs.some((run) => run.status === "queued" && run.queueHeld) ||
          (yield* hasPendingSteeringDecision(input.command, control, targetRun.id)) ||
          control.turnItems.some(
            (item) =>
              item.type === "run_interrupt_request" ||
              (item.type === "compaction" && item.status === "running"),
          )
        ) {
          return yield* new OrchestratorCommandRejectedError({
            commandId: input.command.commandId,
            commandType: input.command.type,
            cause: "The active turn is stopping, held, compacting, or waiting for a decision.",
          });
        }
      }
      const now = yield* DateTime.now;
      const emitEvent = emit(input.events, input.command);
      const selectionChanged = !modelSelectionsEqual(
        targetRun.modelSelection,
        input.modelSelection,
      );
      const providerInstanceChanged =
        targetRun.providerInstanceId !== input.modelSelection.instanceId;
      const selectionTransition =
        selectionChanged && !providerInstanceChanged
          ? yield* providerAdapters.get(targetRun.providerInstanceId).pipe(
              Effect.flatMap((adapter) =>
                adapter.planSelectionTransition({
                  current: targetRun.modelSelection,
                  target: input.modelSelection,
                  sessionCapabilities: session.providerSession.capabilities,
                }),
              ),
              Effect.mapError(
                (cause) =>
                  new OrchestratorProviderAdapterError({
                    commandId: input.command.commandId,
                    providerInstanceId: targetRun.providerInstanceId,
                    cause,
                  }),
              ),
            )
          : null;
      if (selectionTransition?.type === "reject") {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: selectionTransition.reason,
        });
      }
      const appendSteeringMessage = (messageInput: {
        readonly runId: OrchestrationV2Run["id"];
        readonly nodeId: OrchestrationV2ExecutionNode["id"];
        readonly providerTurnId: typeof providerTurn.id | null;
        readonly providerThreadId: OrchestrationV2ProviderThread["id"];
        readonly providerInstanceId: ProviderInstanceId;
      }) =>
        Effect.gen(function* () {
          const message: OrchestrationV2ConversationMessage = {
            createdBy: input.createdBy,
            creationSource: input.creationSource,
            ...(input.delegatedCompletion === undefined
              ? {}
              : { delegatedCompletion: input.delegatedCompletion }),
            ...(input.scheduledTaskId === undefined
              ? {}
              : { scheduledTaskId: input.scheduledTaskId }),
            ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
            id: input.messageId,
            threadId: input.command.threadId,
            runId: messageInput.runId,
            nodeId: messageInput.nodeId,
            role: "user",
            text: input.text,
            attachments: input.attachments,
            ...(input.context ? { context: input.context } : {}),
            streaming: false,
            createdAt: now,
            updatedAt: now,
          };
          const turnItem: OrchestrationV2TurnItem = {
            createdBy: input.createdBy,
            creationSource: input.creationSource,
            ...(input.scheduledTaskId === undefined
              ? {}
              : { scheduledTaskId: input.scheduledTaskId }),
            ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
            id: idAllocator.derive.userTurnItem({ messageId: input.messageId }),
            threadId: input.command.threadId,
            runId: messageInput.runId,
            nodeId: messageInput.nodeId,
            providerThreadId: messageInput.providerThreadId,
            providerTurnId: messageInput.providerTurnId,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: yield* nextTurnItemOrdinal(input.projection),
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            messageId: input.messageId,
            inputIntent:
              input.command.type === "queued-message.promote-to-steer"
                ? "promoted_queued_to_steer"
                : "steer",
            text: input.text,
            attachments: input.attachments,
            ...(input.context ? { context: input.context } : {}),
          };
          yield* emitEvent({
            type: "message.updated",
            threadId: input.command.threadId,
            runId: messageInput.runId,
            nodeId: messageInput.nodeId,
            providerInstanceId: messageInput.providerInstanceId,
            occurredAt: now,
            payload: message,
          });
          yield* emitEvent({
            type: "turn-item.updated",
            threadId: input.command.threadId,
            runId: messageInput.runId,
            nodeId: messageInput.nodeId,
            providerInstanceId: messageInput.providerInstanceId,
            occurredAt: now,
            payload: notificationTurnItem(turnItem, message, input.projection.subagents),
          });
        });

      // A selection the provider applies on its next turn joins the running
      // turn as a steer and waits for the next turn. Restarting the turn for it
      // would end the turn's native subagents, which a steer must never do.
      const selectionMustApplyNow =
        selectionChanged &&
        (providerInstanceChanged || selectionTransition?.type !== "apply_on_next_turn");
      const steeringPolicy = yield* enforceCommandPolicy(input.command)(
        commandPolicy.decideSteeringExecution({
          commandId: input.command.commandId,
          threadId: input.command.threadId,
          providerInstanceId: targetRun.providerInstanceId,
          capabilities: session.providerSession.capabilities,
          forceRestart: input.forceRestart || selectionMustApplyNow,
        }),
      );

      if (!input.forceRestart && steeringPolicy !== "active_steering") {
        return yield* new OrchestratorCommandRejectedError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: "This follow-up needs a separate turn. Nothing was sent or restarted.",
        });
      }
      if (steeringPolicy === "active_steering") {
        const instanceChanged =
          input.projection.thread.providerInstanceId !== input.modelSelection.instanceId;
        if (
          input.delegatedCompletion === undefined &&
          input.command.type !== "queued-message.promote-to-steer" &&
          !(input.command.type === "message.dispatch" && input.command.preserveActiveModel) &&
          (instanceChanged ||
            !modelSelectionsEqual(input.projection.thread.modelSelection, input.modelSelection))
        ) {
          yield* emitEvent({
            type: instanceChanged ? "thread.provider-switched" : "thread.model-selection-updated",
            threadId: input.command.threadId,
            providerInstanceId: input.modelSelection.instanceId,
            occurredAt: now,
            payload: {
              ...input.projection.thread,
              providerInstanceId: input.modelSelection.instanceId,
              modelSelection: input.modelSelection,
              updatedAt: now,
            },
          });
        }
        yield* appendSteeringMessage({
          runId: targetRun.id,
          nodeId: rootNodeId,
          providerTurnId: providerTurn.id,
          providerThreadId: providerThread.id,
          providerInstanceId: targetRun.providerInstanceId,
        });
        yield* Ref.update(input.effects, (existing) => [
          ...existing,
          {
            id: `effect:${input.command.commandId}:provider-turn.steer:${providerTurn.id}`,
            commandId: input.command.commandId,
            threadId: input.command.threadId,
            request: {
              type: "provider-turn.steer",
              providerSessionId,
              providerThreadId: providerThread.id,
              providerTurnId: providerTurn.id,
              messageId: input.messageId,
            },
          } satisfies PendingOrchestrationEffectV2,
        ]);
        return;
      }

      const currentAttempt = input.projection.attempts.find(
        (candidate) => candidate.id === targetRun.activeAttemptId,
      );
      const currentRootNode = input.projection.nodes.find(
        (candidate) => candidate.id === rootNodeId,
      );
      const attemptOrdinal =
        Math.max(
          0,
          ...input.projection.attempts
            .filter((candidate) => candidate.runId === targetRun.id)
            .map((candidate) => candidate.attemptOrdinal),
        ) + 1;
      const nextAttemptId = idAllocator.derive.runAttempt({
        runId: targetRun.id,
        attemptOrdinal,
      });
      const nextRootNodeId = idAllocator.derive.rootNodeAttempt({
        runId: targetRun.id,
        attemptOrdinal,
      });
      let restartProviderThread = providerThread;
      let restartSessionTransition:
        | {
            readonly type: "replace";
            readonly replacementProviderSessionId: ProviderSessionId;
          }
        | { readonly type: "detach" }
        | null = null;
      let restartHandoff: OrchestrationV2ContextHandoff | null = null;
      let restartTransfer: OrchestrationV2ContextTransfer | null = null;
      const canResumeAcrossInstances =
        providerInstanceChanged &&
        providerThread.nativeThreadRef !== null &&
        (yield* providerSwitchService
          .plan({
            projection: {
              ...input.projection,
              thread: { ...input.projection.thread, modelSelection: targetRun.modelSelection },
            },
            targetModelSelection: input.modelSelection,
          })
          .pipe(mapDispatchError(input.command))).transition.type === "restart_and_resume";
      const requiresProviderThreadHandoff =
        (providerInstanceChanged && !canResumeAcrossInstances) ||
        selectionTransition?.type === "create_with_handoff";
      const requiresProviderSessionRestart =
        canResumeAcrossInstances || selectionTransition?.type === "restart_session";
      if (requiresProviderThreadHandoff) {
        const targetAdapter = yield* providerAdapters.get(input.modelSelection.instanceId).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProviderAdapterError({
                commandId: input.command.commandId,
                providerInstanceId: input.modelSelection.instanceId,
                cause,
              }),
          ),
        );
        const targetCapabilities = yield* targetAdapter.getCapabilities().pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProviderAdapterError({
                commandId: input.command.commandId,
                providerInstanceId: input.modelSelection.instanceId,
                cause,
              }),
          ),
        );
        yield* enforceCommandPolicy(input.command)(
          commandPolicy.ensureContextHandoff({
            commandId: input.command.commandId,
            threadId: input.command.threadId,
            providerInstanceId: input.modelSelection.instanceId,
            capabilities: targetCapabilities,
            strategy: "full_thread_summary",
          }),
        );
        const existingTargetProviderThread = rootProviderThreadsForProvider(
          input.projection,
          input.modelSelection.instanceId,
        ).find((candidate) => candidate.id !== providerThread.id);
        const targetProviderSessionId =
          existingTargetProviderThread?.providerSessionId ??
          (yield* mapDispatchError(input.command)(
            providerSessionIdFor({
              adapter: targetAdapter,
              providerInstanceId: input.modelSelection.instanceId,
              threadId: input.command.threadId,
            }),
          ));
        const targetProviderThreadBase: OrchestrationV2ProviderThread =
          existingTargetProviderThread === undefined
            ? {
                id: idAllocator.derive.providerThread({
                  driver: targetAdapter.driver,
                  nativeThreadId: `pending:${targetRun.id}:attempt:${attemptOrdinal}`,
                }),
                driver: targetAdapter.driver,
                providerInstanceId: input.modelSelection.instanceId,
                providerSessionId: targetProviderSessionId,
                appThreadId: input.command.threadId,
                ownerNodeId: null,
                nativeThreadRef: null,
                nativeConversationHeadRef: null,
                status: "not_loaded",
                firstRunOrdinal: targetRun.ordinal,
                lastRunOrdinal: targetRun.ordinal,
                handoffIds: [],
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
              }
            : {
                ...existingTargetProviderThread,
                providerSessionId: targetProviderSessionId,
                lastRunOrdinal: targetRun.ordinal,
                updatedAt: now,
              };
        const transferId = yield* mapDispatchError(input.command)(
          idAllocator.allocate.contextTransfer({
            sourceThreadId: input.command.threadId,
            targetThreadId: input.command.threadId,
            type: "provider_handoff",
          }),
        );
        restartHandoff = yield* contextHandoffService
          .prepareProviderHandoff({
            threadId: input.command.threadId,
            targetRunId: targetRun.id,
            transferId,
            fromProviderThreadIds: [providerThread.id],
            toProviderThreadId: targetProviderThreadBase.id,
            fromProviderInstanceId: targetRun.providerInstanceId,
            toProviderInstanceId: input.modelSelection.instanceId,
            coveredRunOrdinals: { from: 1, to: targetRun.ordinal },
            strategy: "full_thread_summary",
            items: yield* readHandoffItems(input.command.threadId),
            runs: input.projection.runs,
            createdAt: now,
          })
          .pipe(mapDispatchError(input.command));
        restartProviderThread = {
          ...targetProviderThreadBase,
          handoffIds: Array.from(
            new Set([...targetProviderThreadBase.handoffIds, restartHandoff.id]),
          ),
        };
        restartTransfer = {
          id: transferId,
          type: "provider_handoff",
          sourceThreadId: input.command.threadId,
          targetThreadId: input.command.threadId,
          sourcePoint: contextSourcePointForRun(input.projection, targetRun),
          basePoint: null,
          sourceProviderInstanceId: targetRun.providerInstanceId,
          targetProviderInstanceId: input.modelSelection.instanceId,
          targetRunId: targetRun.id,
          status: "consumed",
          resolution: {
            strategy: "portable_context",
            contextHandoffId: restartHandoff.id,
          },
          createdBy: input.createdBy,
          error: null,
          createdAt: now,
          updatedAt: now,
          consumedAt: now,
        };
        restartSessionTransition = { type: "detach" };
      } else if (requiresProviderSessionRestart) {
        const nextProviderSessionId = yield* mapDispatchError(input.command)(
          idAllocator.allocate.providerSession({
            providerInstanceId: input.modelSelection.instanceId,
            threadId: input.command.threadId,
          }),
        );
        restartProviderThread = {
          ...providerThread,
          providerInstanceId: input.modelSelection.instanceId,
          providerSessionId: nextProviderSessionId,
          status: "not_loaded",
          updatedAt: now,
        };
        restartSessionTransition = {
          type: "replace",
          replacementProviderSessionId: nextProviderSessionId,
        };
      }
      const resolvedRuntimePolicy = yield* runtimePolicy
        .resolve({ thread: input.projection.thread, modelSelection: input.modelSelection })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: input.command.commandId,
                commandType: input.command.type,
                cause,
              }),
          ),
        );
      const checkpointScope = yield* checkpointService
        .prepareRootRunScope({
          threadId: input.command.threadId,
          runId: targetRun.id,
          rootNodeId: nextRootNodeId,
          providerThreadId: restartProviderThread.id,
          cwd:
            resolvedRuntimePolicy.cwd ??
            input.projection.thread.worktreePath ??
            session.providerSession.cwd,
          createdAt: now,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: input.command.commandId,
                commandType: input.command.type,
                cause,
              }),
          ),
        );
      const ensuredCheckpointScope = yield* checkpointService.ensureScope(checkpointScope).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: input.command.commandId,
              commandType: input.command.type,
              cause,
            }),
        ),
      );
      const restartedRun: OrchestrationV2Run = {
        ...targetRun,
        providerInstanceId: input.modelSelection.instanceId,
        modelSelection: input.modelSelection,
        providerThreadId: restartProviderThread.id,
        rootNodeId: nextRootNodeId,
        activeAttemptId: nextAttemptId,
        userMessageId: input.messageId,
        status: "starting",
        contextHandoffId: restartHandoff?.id ?? targetRun.contextHandoffId,
      };
      const nextAttempt: OrchestrationV2RunAttempt = {
        id: nextAttemptId,
        runId: targetRun.id,
        attemptOrdinal,
        rootNodeId: nextRootNodeId,
        providerInstanceId: input.modelSelection.instanceId,
        providerThreadId: restartProviderThread.id,
        providerTurnId: null,
        reason: "steering_restart",
        status: "pending",
        startedAt: null,
        completedAt: null,
      };
      const nextRootNode: OrchestrationV2ExecutionNode = {
        id: nextRootNodeId,
        threadId: input.command.threadId,
        runId: targetRun.id,
        parentNodeId: null,
        rootNodeId: nextRootNodeId,
        kind: "root_turn",
        status: "pending",
        countsForRun: true,
        providerThreadId: restartProviderThread.id,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: ensuredCheckpointScope.id,
        startedAt: null,
        completedAt: null,
      };
      if (currentAttempt !== undefined) {
        yield* emitEvent({
          type: "run-attempt.updated",
          threadId: input.command.threadId,
          runId: targetRun.id,
          nodeId: rootNodeId,
          providerInstanceId: targetRun.providerInstanceId,
          occurredAt: now,
          payload: { ...currentAttempt, status: "superseded", completedAt: now },
        });
      }
      if (currentRootNode !== undefined) {
        yield* emitEvent({
          type: "node.updated",
          threadId: input.command.threadId,
          runId: targetRun.id,
          nodeId: rootNodeId,
          providerInstanceId: targetRun.providerInstanceId,
          occurredAt: now,
          payload: { ...currentRootNode, status: "interrupted", completedAt: now },
        });
      }
      if (selectionChanged) {
        yield* emitEvent({
          type: providerInstanceChanged
            ? "thread.provider-switched"
            : "thread.model-selection-updated",
          threadId: input.command.threadId,
          providerInstanceId: input.modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...input.projection.thread,
            providerInstanceId: input.modelSelection.instanceId,
            modelSelection: input.modelSelection,
            updatedAt: now,
          },
        });
      }
      if (requiresProviderThreadHandoff || requiresProviderSessionRestart) {
        yield* emitEvent({
          type: "provider-thread.updated",
          threadId: input.command.threadId,
          driver: restartProviderThread.driver,
          providerInstanceId: input.modelSelection.instanceId,
          occurredAt: now,
          payload: restartProviderThread,
        });
      }
      if (restartHandoff !== null) {
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: input.command.threadId,
          runId: targetRun.id,
          providerInstanceId: input.modelSelection.instanceId,
          occurredAt: now,
          payload: restartHandoff,
        });
      }
      if (restartTransfer !== null) {
        yield* emitEvent({
          type: "context-transfer.created",
          threadId: input.command.threadId,
          runId: targetRun.id,
          providerInstanceId: input.modelSelection.instanceId,
          occurredAt: now,
          payload: restartTransfer,
        });
      }
      yield* emitEvent({
        type: "run.updated",
        threadId: input.command.threadId,
        runId: targetRun.id,
        nodeId: nextRootNodeId,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: restartedRun,
      });
      yield* emitEvent({
        type: "run-attempt.created",
        threadId: input.command.threadId,
        runId: targetRun.id,
        nodeId: nextRootNodeId,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: nextAttempt,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: input.command.threadId,
        runId: targetRun.id,
        nodeId: nextRootNodeId,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: nextRootNode,
      });
      yield* emitEvent({
        type: "checkpoint-scope.created",
        threadId: input.command.threadId,
        runId: targetRun.id,
        nodeId: nextRootNodeId,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: ensuredCheckpointScope,
      });
      yield* appendSteeringMessage({
        runId: targetRun.id,
        nodeId: nextRootNodeId,
        providerTurnId: null,
        providerThreadId: restartProviderThread.id,
        providerInstanceId: input.modelSelection.instanceId,
      });
      const interruptedAttemptId = targetRun.activeAttemptId;
      if (interruptedAttemptId === null) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `Active run ${targetRun.id} has no attempt to interrupt.`,
        });
      }
      yield* Ref.update(input.effects, (existing) => [
        ...existing,
        {
          id: `effect:${input.command.commandId}:provider-turn.restart:${providerTurn.id}`,
          commandId: input.command.commandId,
          threadId: input.command.threadId,
          request: {
            type: "provider-turn.restart",
            providerSessionId,
            providerThreadId: providerThread.id,
            providerTurnId: providerTurn.id,
            interruptedAttemptId,
            runId: targetRun.id,
            ...(restartSessionTransition === null
              ? {}
              : { sessionTransition: restartSessionTransition }),
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    });

  const dispatchMessage = (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    startupSteer?: StartupSteer,
  ) =>
    Effect.gen(function* () {
      // Command dispatch reads only active, latest, handoff-anchor, and explicitly named runs plus
      // their records inside the write transaction, keeping send latency O(1) as history grows.
      let recent: ProjectionRecordFilter["sinceLastCompaction"] = {
        keepRunIds: [
          command.manualContinuationOfRunId,
          command.restartContinuationOfRunId,
          command.usageLimitContinuationOfRunId,
          command.delegatedCompletion?.parentRunId,
          ...(command.dispatchMode.type === "steer_active" ||
          command.dispatchMode.type === "restart_active"
            ? [command.dispatchMode.targetRunId]
            : []),
        ].flatMap((runId) => (runId === undefined ? [] : [runId])),
        keepMessageId: command.messageId,
      };
      const startupCursor =
        startupSteer === "observe"
          ? yield* eventSink
              .latestSequence({ threadId: command.threadId })
              .pipe(mapDispatchError(command))
          : undefined;
      let projection = yield* getProjectionWithPendingEvents(command.threadId, events, recent);
      // A late tool call, automatic resume or direct chat send must not resurrect a settled worker.
      if (projection.thread.settledAt != null || projection.thread.settledOverride === "settled") {
        if (
          command.restartContinuationOfRunId !== undefined ||
          command.usageLimitContinuationOfRunId !== undefined
        ) {
          // Acknowledge obsolete recovery work so its durable effect can retire.
          yield* emit(
            events,
            command,
          )({
            type: "thread.metadata-updated",
            threadId: command.threadId,
            occurredAt: yield* DateTime.now,
            payload: projection.thread,
          });
          return;
        }
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "This thread is settled. Start a fresh thread for new work.",
        });
      }
      const projectWorkerFollowup =
        command.createdBy === "agent" &&
        command.senderThreadId?.startsWith("tot-project-bot:") &&
        command.senderThreadId === projection.thread.lineage.parentThreadId &&
        projection.thread.lineage.relationshipToParent === "subagent";
      if (projectWorkerFollowup) {
        const latest = latestExecutedRun(projection.runs);
        const hasPendingDecision = Effect.gen(function* () {
          for (const request of projection.runtimeRequests.filter(isPendingUserDecision)) {
            const owner = projection.nodes.find((node) => node.id === request.nodeId)?.runId;
            if (owner != null && owner !== latest?.id) continue;
            if (owner == null && isAsyncUserQuestion(request)) {
              // The command projection can omit historical nodes and question items.
              const { node, item } = yield* projectionStore
                .getRuntimeResponseContext(command.threadId, request.id)
                .pipe(mapDispatchError(command));
              const ownerRunId = node?.runId ?? item?.runId;
              const questionRuns =
                ownerRunId != null && !projection.runs.some((run) => run.id === ownerRunId)
                  ? (yield* projectionStore
                      .getThreadRecords(command.threadId, ["runs"], { runIds: [ownerRunId] })
                      .pipe(mapDispatchError(command))).runs
                  : projection.runs;
              if (isSupersededWorkerQuestion(request, questionRuns, latest, ownerRunId)) continue;
            }
            return true;
          }
          return false;
        });
        const blocked =
          latest !== null && (yield* stopReachedRun(command, command.threadId, latest.id))
            ? "The worker was stopped."
            : projection.runs.some((run) => run.status === "queued" && run.queueHeld)
              ? "The worker has held work."
              : (yield* hasPendingDecision)
                ? "The worker has a pending decision."
                : null;
        if (blocked)
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `${blocked} Nothing was sent.`,
          });
      }
      const activeProviderInstanceId = projection.providerThreads.find(
        (candidate) => candidate.id === projection.thread.activeProviderThreadId,
      )?.providerInstanceId;
      const latestHandoffInstanceId =
        projection.runs.findLast(isHandoffSourceRun)?.providerInstanceId;
      const requestedInstanceId = (command.modelSelection ?? projection.thread.modelSelection)
        .instanceId;
      // Another provider is handed what ran since it last saw the thread, which can be older than
      // the compaction, so a provider switch reads the whole history.
      if (
        (activeProviderInstanceId !== undefined &&
          activeProviderInstanceId !== requestedInstanceId) ||
        (latestHandoffInstanceId !== undefined && latestHandoffInstanceId !== requestedInstanceId)
      ) {
        recent = undefined;
        projection = yield* getProjectionWithPendingEvents(command.threadId, events);
      }
      if (command.expectedIdleRun !== undefined) {
        const source = latestExecutedRun(projection.runs);
        const now = yield* DateTime.now;
        if (
          !isProjectWorkerThread(projection.thread) ||
          command.createdBy !== "agent" ||
          command.creationSource !== "server" ||
          command.senderThreadId !== projection.thread.lineage.parentThreadId
        )
          return yield* new OrchestratorCommandRejectedError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "An idle continuation needs its original project worker.",
          });
        if (
          source?.id !== command.expectedIdleRun.runId ||
          source.status !== "completed" ||
          projection.thread.branch !== command.expectedIdleRun.branch ||
          projection.thread.worktreePath !== command.expectedIdleRun.worktreePath ||
          command.dispatchMode.type !== "start_immediately" ||
          projection.thread.archivedAt !== null ||
          projection.thread.deletedAt !== null ||
          projection.thread.settledAt !== null ||
          projection.thread.settledOverride === "settled" ||
          projection.thread.interactionMode === "plan" ||
          !modelSelectionsEqual(projection.thread.modelSelection, source.modelSelection) ||
          projection.runs.some((run) => run.status === "queued" || isBlockingRun(run)) ||
          projection.runtimeRequests.some((request) => request.status === "pending") ||
          projection.providerThreads.some(
            (thread) =>
              thread.id === projection.thread.activeProviderThreadId &&
              (thread.pendingBackgroundTasks?.length ?? 0) > 0,
          ) ||
          (projection.thread.snoozedUntil != null &&
            DateTime.toEpochMillis(projection.thread.snoozedUntil) > DateTime.toEpochMillis(now)) ||
          (yield* stopReachedRun(command, command.threadId, source.id))
        ) {
          return yield* new OrchestratorProjectRecoveryDeferredError({
            reason: "The expected idle worker changed, is stopped or is on hold.",
          });
        }
        yield* assertProjectContinuation(command, projection.thread, source, projection.runs);
      }
      if (command.manualContinuationOfRunId !== undefined) {
        const source = projection.runs.find((run) => run.id === command.manualContinuationOfRunId);
        const limited = latestRootProviderFailure(source ?? null, projection.turnItems);
        if (
          command.dispatchMode.type !== "start_immediately" ||
          source === undefined ||
          (source.status !== "interrupted" &&
            source.status !== "cancelled" &&
            !(source.status === "failed" && limited?.class === "usage_limit")) ||
          latestExecutedRun(projection.runs)?.id !== source.id ||
          projection.thread.archivedAt !== null ||
          projection.thread.deletedAt !== null ||
          projection.runtimeRequests.some((request) => request.status === "pending")
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "This thread can no longer be resumed from that run.",
          });
        }
        const resumeQueue = new Set(command.resumeQueuedRunIds);
        for (const queued of projection.runs) {
          if (
            queued.status !== "queued" ||
            queued.queueHeld !== true ||
            !resumeQueue.has(queued.id)
          )
            continue;
          yield* emit(
            events,
            command,
          )({
            type: "run.updated",
            threadId: command.threadId,
            runId: queued.id,
            providerInstanceId: queued.providerInstanceId,
            occurredAt: yield* DateTime.now,
            payload: withQueueHold(queued, false),
          });
        }
        if (resumeQueue.size > 0)
          projection = yield* getProjectionWithPendingEvents(command.threadId, events, recent);
      }
      if (command.usageLimitContinuationOfRunId !== undefined) {
        const run = usageLimitBlockedRun(projection.runs, projection.turnItems, null);
        const failure = latestRootProviderFailure(run, projection.turnItems);
        const recovery = projection.thread.limitRecovery;
        const now = yield* DateTime.now;
        if (
          run?.id !== command.usageLimitContinuationOfRunId ||
          failure?.class !== "usage_limit" ||
          threadShellFromProjection(projection).lastErrorClass !== "usage_limit" ||
          !recovery?.autoResume ||
          recovery.requestId !== command.usageLimitRecoveryRequestId ||
          recovery.runId !== run.id ||
          recovery.resetAt !== failure.resetAt ||
          Date.parse(recovery.resetAt) > DateTime.toEpochMillis(now) ||
          projection.thread.archivedAt !== null ||
          projection.thread.deletedAt !== null ||
          projection.thread.settledOverride === "settled" ||
          projection.thread.providerInstanceId !== run.providerInstanceId ||
          !modelSelectionsEqual(projection.thread.modelSelection, run.modelSelection) ||
          (yield* stopReachedRun(command, command.threadId, run.id)) ||
          projection.runtimeRequests.some((request) => request.status === "pending") ||
          (projection.thread.snoozedUntil != null &&
            DateTime.toEpochMillis(projection.thread.snoozedUntil) > DateTime.toEpochMillis(now))
        ) {
          yield* emit(
            events,
            command,
          )({
            type: "thread.metadata-updated",
            threadId: command.threadId,
            occurredAt: now,
            payload: {
              ...projection.thread,
              ...(recovery?.autoResume &&
              recovery.requestId === command.usageLimitRecoveryRequestId &&
              recovery.runId === command.usageLimitContinuationOfRunId &&
              projection.thread.snoozedUntil != null &&
              DateTime.toEpochMillis(projection.thread.snoozedUntil) > DateTime.toEpochMillis(now)
                ? { limitRecovery: { ...recovery, requestId: command.commandId } }
                : {}),
            },
          });
          return;
        }
        yield* assertProjectContinuation(command, projection.thread, run, projection.runs);
      }

      if (command.restartContinuationOfRunId !== undefined) {
        const source = projection.runs.find((run) => run.id === command.restartContinuationOfRunId);
        if (
          !source ||
          !isRestartContinuationSource(source, projection.providerTurns) ||
          projection.thread.archivedAt !== null ||
          projection.thread.deletedAt !== null ||
          projection.thread.providerInstanceId !== source.providerInstanceId ||
          projection.runs.some(
            (run) =>
              run.id !== source.id &&
              run.status !== "queued" &&
              !cancelledBeforeStart(run) &&
              runRanAfter(run, source),
          ) ||
          (yield* stopReachedRun(command, command.threadId, source.id))
        ) {
          // Preserve the current row so stale automatic deliveries receive an
          // accepted receipt without changing work or repeatedly retrying.
          yield* emit(
            events,
            command,
          )({
            type: "thread.metadata-updated",
            threadId: command.threadId,
            occurredAt: yield* DateTime.now,
            payload: projection.thread,
          });
          return;
        }
        const { branch, worktreePath } = projection.thread;
        const resumableQueue =
          command.createdBy === "agent" &&
          command.creationSource === "server" &&
          command.dispatchMode.type === "start_immediately"
            ? projection.runs.filter(
                (run) =>
                  run.status === "queued" &&
                  run.queueHeld === true &&
                  run.restartQueueHold?.sourceRunId === source.id &&
                  run.restartQueueHold.branch === branch &&
                  run.restartQueueHold.worktreePath === worktreePath,
              )
            : [];
        if (resumableQueue.length > 0) {
          const now = yield* DateTime.now;
          for (const run of resumableQueue) {
            yield* emit(
              events,
              command,
            )({
              type: "run.updated",
              threadId: command.threadId,
              runId: run.id,
              providerInstanceId: run.providerInstanceId,
              occurredAt: now,
              payload: withQueueHold(run, false),
            });
          }
        }
      }

      const continuedTaskId = projection.runs.find(
        (run) => run.id === command.restartContinuationOfRunId,
      )?.delegatedTaskId;

      if (projection.thread.settledOverride !== null) {
        const now = yield* DateTime.now;
        const thread: OrchestrationV2AppThread = {
          ...projection.thread,
          settledOverride: null,
          settledAt: null,
          unsettledAt:
            projection.thread.settledOverride === "active"
              ? (projection.thread.unsettledAt ?? null)
              : now,
          updatedAt: now,
        };
        yield* emit(
          events,
          command,
        )({
          type: "thread.unsettled",
          threadId: command.threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: thread,
        });
        projection = yield* getProjectionWithPendingEvents(command.threadId, events, recent);
      }
      if (projection.thread.snoozedUntil != null) {
        const now = yield* DateTime.now;
        const thread: OrchestrationV2AppThread = {
          ...projection.thread,
          snoozedUntil: null,
          snoozedAt: null,
          updatedAt: now,
        };
        yield* emit(
          events,
          command,
        )({
          type: "thread.unsnoozed",
          threadId: command.threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: thread,
        });
        projection = yield* getProjectionWithPendingEvents(command.threadId, events, recent);
      }
      const userMessages = projection.messages.filter((message) => message.role === "user");
      // The recent runs of a compacted thread can hold only a `/compact` while an older prompt
      // exists. Every prompt's turn item is loaded; without one, every user message is checked.
      const onlyMaintenanceHistory =
        recent === undefined
          ? Effect.succeed(
              userMessages.length > 0 && userMessages.every(isNativeMaintenanceCommand),
            )
          : userMessages.every(isNativeMaintenanceCommand) &&
              projection.turnItems.every(
                (item) => item.type !== "user_message" || isNativeMaintenanceCommand(item),
              )
            ? projectionStore
                .getThreadRecords(command.threadId, ["messages"], { messageRoles: ["user"] })
                .pipe(
                  Effect.map(({ messages }) => [...messages, ...userMessages]),
                  Effect.map((all) => all.length > 0 && all.every(isNativeMaintenanceCommand)),
                  mapDispatchError(command),
                )
            : Effect.succeed(false);
      if (
        !isNativeMaintenanceCommand(command) &&
        ((command.titleSeed !== undefined &&
          (yield* projectionStore
            .getMessageCount(command.threadId)
            .pipe(mapDispatchError(command))) === 0) ||
          (command.createdBy === "user" && (yield* onlyMaintenanceHistory)))
      ) {
        const now = yield* DateTime.now;
        const thread: OrchestrationV2AppThread = {
          ...projection.thread,
          title: command.titleSeed ?? projection.thread.title,
          titleRegeneration: { requestId: command.commandId, startedAt: now },
          updatedAt: now,
        };
        yield* emit(
          events,
          command,
        )({
          type: "thread.metadata-updated",
          threadId: command.threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: thread,
        });
        yield* Ref.update(effects, (existing) => [
          ...existing,
          pendingThreadTitleGenerationEffect(command.commandId, command.threadId, {
            type: "initial",
            messageId: command.messageId,
          }),
        ]);
        projection = yield* getProjectionWithPendingEvents(command.threadId, events, recent);
      }
      const modelSelection = command.modelSelection ?? projection.thread.modelSelection;
      let dispatchMode = resolveMessageDispatchIntent(
        projection,
        command.dispatchMode,
        command.deliveryIntent,
        command.createdBy,
      );
      const followsQueueOrder =
        command.deliveryIntent === "auto" ||
        (command.dispatchMode.type === "queue_after_active" &&
          command.notification === undefined &&
          command.delegatedCompletion === undefined &&
          command.manualContinuationOfRunId === undefined);
      const queuedUserInput = followsQueueOrder
        ? projection.runs.find(
            (run) =>
              run.status === "queued" &&
              (run.queueHeld === true ||
                projection.messages.some(
                  (message) =>
                    message.id === run.userMessageId &&
                    message.notification === undefined &&
                    message.delegatedCompletion === undefined,
                )),
          )
        : undefined;
      const activeTarget = projection.runs.findLast(isBlockingRun);
      const stoppedTarget =
        activeTarget !== undefined &&
        (command.deliveryIntent === "auto" || command.deliveryIntent === "steer_or_start") &&
        (yield* stopReachedRun(command, command.threadId, activeTarget.id))
          ? activeTarget
          : undefined;
      if (
        startupCursor !== undefined &&
        queuedUserInput === undefined &&
        !isNativeMaintenanceCommand(command) &&
        !isGoalCommand(command)
      ) {
        const target = projection.runs.findLast(isBlockingRun);
        if (
          target?.activeAttemptId != null &&
          target.rootNodeId !== null &&
          (target.status === "starting" || target.status === "running") &&
          !projection.providerTurns.some(
            (turn) =>
              turn.runAttemptId === target.activeAttemptId &&
              turn.nodeId === target.rootNodeId &&
              turn.status !== "pending",
          ) &&
          !(yield* stopReachedRun(command, command.threadId, target.id))
        ) {
          const origin = projection.messages.find((message) => message.id === target.userMessageId);
          if (origin === undefined || !isNativeMaintenanceCommand(origin)) {
            const supportsSteering = yield* providerAdapters.get(target.providerInstanceId).pipe(
              Effect.flatMap((adapter) => adapter.getCapabilities()),
              Effect.map(
                ({ turns }) => turns.supportsActiveSteering && !turns.activeSteeringInterruptsTools,
              ),
              Effect.orElseSucceed(() => false),
            );
            if (supportsSteering)
              return yield* new StartupSteerPending({
                runId: target.id,
                attemptId: target.activeAttemptId,
                rootNodeId: target.rootNodeId,
                afterSequence: startupCursor,
              });
          }
        }
      }
      const startupTarget =
        startupSteer === undefined || startupSteer === "observe"
          ? undefined
          : projection.runs.find((run) => run.id === startupSteer.runId);
      const stoppedStartupTarget =
        startupTarget !== undefined &&
        (yield* stopReachedRun(command, command.threadId, startupTarget.id))
          ? startupTarget
          : undefined;
      if (
        stoppedStartupTarget !== undefined ||
        stoppedTarget !== undefined ||
        (startupSteer !== undefined &&
          startupSteer !== "observe" &&
          dispatchMode.type === "steer_active" &&
          (dispatchMode.targetRunId !== startupSteer.runId ||
            startupTarget?.activeAttemptId !== startupSteer.attemptId))
      ) {
        dispatchMode = { type: "queue_after_active" };
      }
      let steerAfterCompaction: TurnItemId | undefined;
      if (dispatchMode.type === "steer_active") {
        const targetRunId = dispatchMode.targetRunId;
        const target = projection.runs.find((run) => run.id === targetRunId);
        const turn = latestProviderTurnForAttempt(
          projection.providerTurns.filter((candidate) => candidate.nodeId === target?.rootNodeId),
          target?.activeAttemptId,
        );
        const compacting = projection.turnItems.find(
          (item) =>
            item.runId === targetRunId && item.type === "compaction" && item.status === "running",
        );
        // The client may still show a running turn while its completion is being
        // projected. Preserve the submission as a new turn when steering is too late.
        if (
          target !== undefined &&
          (target.status === "completed" ||
            ((target.status === "running" || target.status === "waiting") &&
              turn !== undefined &&
              turn.status === "completed"))
        ) {
          dispatchMode = { type: "start_immediately" };
        } else if (
          (command.deliveryIntent === "auto" || command.deliveryIntent === "steer_or_start") &&
          (isNativeMaintenanceCommand(command) ||
            isGoalCommand(command) ||
            turn?.status !== "running" ||
            (queuedUserInput !== undefined && command.deliveryIntent === "auto") ||
            (yield* hasPendingSteeringDecision(command, projection, targetRunId)) ||
            compacting !== undefined)
        ) {
          // Only automatic follow-ups may rejoin this turn. Explicit queue entries
          // and held work retain their normal next-turn semantics.
          if (
            command.deliveryIntent === "auto" &&
            !command.notification &&
            !command.delegatedCompletion &&
            !isNativeMaintenanceCommand(command) &&
            !isGoalCommand(command)
          ) {
            steerAfterCompaction = compacting?.id;
          }
          // Keep accepted work alive during provider transitions. The incoming message
          // runs at the next boundary when the current provider turn cannot take it.
          dispatchMode = { type: "queue_after_active" };
        }
      }
      if (
        command.notification !== undefined &&
        (command.createdBy !== "agent" ||
          (command.creationSource !== "server" && command.creationSource !== "provider") ||
          (dispatchMode.type !== "queue_after_active" &&
            !(
              command.restartContinuationOfRunId !== undefined &&
              dispatchMode.type === "start_immediately"
            )))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Notifications must be server- or provider-created queued messages.",
        });
      }
      let delegatedCompletion:
        | OrchestrationV2ConversationMessage["delegatedCompletion"]
        | undefined;
      if (command.delegatedCompletion !== undefined) {
        const requestedCompletion = command.delegatedCompletion;
        if (
          command.createdBy !== "agent" ||
          command.creationSource !== "server" ||
          dispatchMode.type !== "queue_after_active"
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Delegated completion delivery must be a server-created queued message.",
          });
        }
        const parentRun = projection.runs.find(
          (candidate) => candidate.id === requestedCompletion.parentRunId,
        );
        const delivery = parentRun?.delegatedCompletion?.delivery;
        if (
          parentRun?.delegatedCompletion?.disposition !== "open" ||
          delivery === null ||
          delivery === undefined ||
          delivery.generation !== requestedCompletion.generation ||
          delivery.messageId !== command.messageId ||
          (projection.messages.some((candidate) => candidate.id === command.messageId) &&
            !isUndeliveredMailboxSteer(projection, command.messageId))
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Delegated completion delivery is no longer dispatchable.",
          });
        }
        delegatedCompletion = {
          parentRunId: requestedCompletion.parentRunId,
          generation: delivery.generation,
          taskIds: delivery.taskIds,
        };
      }
      // Route durable mailbox deliveries under the thread lock, using the live
      // session's capabilities. Project bots finish their current reply before
      // receiving a worker result, including when the provider supports steering.
      if (
        delegatedCompletion !== undefined &&
        !command.threadId.startsWith("tot-project-bot:") &&
        delegatedCompletion.taskIds.every(
          (id) => projection.subagents.find((task) => task.id === id)?.completionWake === "always",
        )
      ) {
        const active = projection.runs.find((run) => run.status === "running");
        const providerThread = projection.providerThreads.find(
          (row) => row.id === active?.providerThreadId,
        );
        const activeTurn = projection.providerTurns.find(
          (turn) => turn.runAttemptId === active?.activeAttemptId && turn.status === "running",
        );
        const activeMessage = projection.messages.find(
          (message) => message.id === active?.userMessageId,
        );
        if (
          active !== undefined &&
          activeTurn !== undefined &&
          !projection.turnItems.some(
            (item) =>
              item.runId === active.id && item.type === "compaction" && item.status === "running",
          ) &&
          providerThread?.providerSessionId != null &&
          (activeMessage === undefined || !isNativeMaintenanceCommand(activeMessage))
        ) {
          const session = yield* providerSessions
            .get(providerThread.providerSessionId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (
            Option.isSome(session) &&
            session.value.providerSession.capabilities.turns.supportsActiveSteering &&
            session.value.providerSession.capabilities.turns.activeSteeringInterruptsTools !== true
          ) {
            dispatchMode = { type: "steer_active", targetRunId: active.id };
          }
        }
      }
      const dispatchText =
        delegatedCompletion !== undefined
          ? delegatedCompletionWakeDetail(
              delegatedCompletion.taskIds,
              delegatedCompletion.parentRunId,
              projection,
            )
          : command.createdBy === "agent" &&
              isProjectWorkerThread(projection.thread) &&
              command.senderThreadId === projection.thread.lineage.parentThreadId
            ? workerAssignment(command.text)
            : command.text;
      const sourcePlanProjection =
        command.sourcePlanRef === undefined
          ? null
          : yield* getProjectionWithPendingEvents(command.sourcePlanRef.threadId, events);
      const sourcePlanArtifact =
        command.sourcePlanRef === undefined
          ? undefined
          : yield* projectionStore
              .getPlan(command.sourcePlanRef.threadId, command.sourcePlanRef.planId)
              .pipe(mapDispatchError(command));
      const sourcePlan = sourcePlanArtifact?.kind === "proposed_plan" ? sourcePlanArtifact : null;
      if (command.sourcePlanRef !== undefined && sourcePlan === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Proposed plan ${command.sourcePlanRef.planId} does not exist on thread ${command.sourcePlanRef.threadId}.`,
        });
      }
      if (
        sourcePlanProjection !== null &&
        sourcePlanProjection.thread.projectId !== projection.thread.projectId
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Proposed plan ${command.sourcePlanRef?.planId} belongs to a different project.`,
        });
      }
      if (sourcePlan !== null && sourcePlan.status !== "active") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Proposed plan ${sourcePlan.id} is not active.`,
        });
      }
      const completeSourcePlan = (occurredAt: DateTime.Utc) =>
        sourcePlan === null
          ? Effect.void
          : emit(
              events,
              command,
            )({
              type: "plan.updated",
              threadId: sourcePlan.threadId,
              ...(sourcePlan.runId === null ? {} : { runId: sourcePlan.runId }),
              nodeId: sourcePlan.nodeId,
              occurredAt,
              payload: { ...sourcePlan, status: "completed" },
            });

      if (dispatchMode.type === "steer_active" || dispatchMode.type === "restart_active") {
        yield* dispatchSteerIntoRun({
          command,
          events,
          effects,
          projection,
          modelSelection:
            command.preserveActiveModel || delegatedCompletion !== undefined
              ? (projection.runs.find((run) => run.id === dispatchMode.targetRunId)
                  ?.modelSelection ?? modelSelection)
              : modelSelection,
          delegatedCompletion,
          targetRunId: dispatchMode.targetRunId,
          messageId: command.messageId,
          text: dispatchText,
          ...(command.context ? { context: command.context } : {}),
          attachments: command.attachments,
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          ...(command.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: command.scheduledTaskId }),
          ...(command.senderThreadId === undefined
            ? {}
            : { senderThreadId: command.senderThreadId }),
          forceRestart: dispatchMode.type === "restart_active",
        });
        return;
      }

      const activeProviderThread = projection.providerThreads.find(
        (candidate) => candidate.id === projection.thread.activeProviderThreadId,
      );
      const activeRun = projection.runs.find(isBlockingRun);
      // A message queued during worktree setup can arrive after that setup failed
      // without a worktree. It waits, held, like the messages queued before the
      // failure, instead of starting in the project checkout.
      const latestRun = latestExecutedRun(projection.runs);
      const worktreeMissingRun =
        activeRun === undefined &&
        dispatchMode.type === "queue_after_active" &&
        (latestRun?.status === "failed" || latestRun?.status === "interrupted") &&
        latestRun.workspacePreparation?.type === "worktree" &&
        projection.thread.worktreePath === null
          ? latestRun
          : undefined;
      const queueBehindRun =
        activeRun ?? worktreeMissingRun ?? queuedUserInput ?? stoppedStartupTarget ?? stoppedTarget;
      const pendingMergeBackTransfers = pendingMergeBackTransfersForThread(projection);
      const shouldQueue =
        queueBehindRun !== undefined &&
        (dispatchMode.type === "defer_start" ||
          dispatchMode.type === "start_immediately" ||
          dispatchMode.type === "queue_after_active");
      if (shouldQueue) {
        if (command.deliveryIntent === "steer_or_start") {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "This worker cannot take steering in its current state. Nothing was queued.",
          });
        }
        if (pendingMergeBackTransfers.length > 0) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Thread ${command.threadId} has a pending merge-back transfer; queued merge-back consumption is not implemented yet.`,
          });
        }
        const queueProviderThread =
          activeProviderThread ??
          projection.providerThreads.find(
            (candidate) => candidate.id === queueBehindRun.providerThreadId,
          );
        if (queueProviderThread === undefined) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Active run ${queueBehindRun.id} has no provider thread for queued dispatch.`,
          });
        }
        const now = yield* DateTime.now;
        const ordinal = nextRunOrdinal(projection);
        const runId = idAllocator.derive.run({ threadId: command.threadId, ordinal });
        const targetProviderThread =
          modelSelection.instanceId === queueProviderThread.providerInstanceId
            ? queueProviderThread
            : rootProviderThreadsForProvider(projection, modelSelection.instanceId)[0];
        const queuedAdapter = yield* providerAdapters
          .get(modelSelection.instanceId)
          .pipe(mapDispatchError(command));
        const selectedProviderSession =
          targetProviderThread?.providerSessionId === null ||
          targetProviderThread?.providerSessionId === undefined
            ? undefined
            : projection.providerSessions.find(
                (candidate) => candidate.id === targetProviderThread.providerSessionId,
              );
        const queuedCapabilities =
          selectedProviderSession?.capabilities ??
          (yield* queuedAdapter.getCapabilities().pipe(mapDispatchError(command)));
        yield* enforceCommandPolicy(command)(
          commandPolicy.ensureQueuedMessages({
            commandId: command.commandId,
            threadId: command.threadId,
            providerInstanceId: modelSelection.instanceId,
            capabilities: queuedCapabilities,
          }),
        );
        const queuedProviderThread: OrchestrationV2ProviderThread = targetProviderThread ?? {
          id: idAllocator.derive.providerThread({
            driver: queuedAdapter.driver,
            nativeThreadId: `pending:${runId}`,
          }),
          driver: queuedAdapter.driver,
          providerInstanceId: modelSelection.instanceId,
          providerSessionId: null,
          appThreadId: command.threadId,
          ownerNodeId: null,
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          status: "not_loaded",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
        };
        const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
        const rootNodeId = idAllocator.derive.rootNode({ runId });
        const checkpointScope =
          queueBehindRun.status === "preparing" || worktreeMissingRun !== undefined
            ? null
            : yield* runtimePolicy.resolve({ thread: projection.thread, modelSelection }).pipe(
                Effect.flatMap((resolvedRuntimePolicy) =>
                  checkpointService.prepareRootRunScope({
                    threadId: command.threadId,
                    runId,
                    rootNodeId,
                    providerThreadId: queuedProviderThread.id,
                    cwd:
                      resolvedRuntimePolicy.cwd ??
                      selectedProviderSession?.cwd ??
                      projection.thread.worktreePath ??
                      process.cwd(),
                    createdAt: now,
                  }),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause,
                    }),
                ),
              );
        const run: OrchestrationV2Run = {
          id: runId,
          threadId: command.threadId,
          ordinal,
          providerInstanceId: modelSelection.instanceId,
          modelSelection,
          providerThreadId: queuedProviderThread.id,
          userMessageId: command.messageId,
          rootNodeId,
          activeAttemptId: attemptId,
          status: "queued",
          ...(steerAfterCompaction === undefined ? {} : { steerAfterCompaction }),
          ...(worktreeMissingRun !== undefined ||
          stoppedStartupTarget !== undefined ||
          stoppedTarget !== undefined ||
          projection.runs.some(
            (candidate) => candidate.status === "queued" && candidate.queueHeld === true,
          )
            ? { queueHeld: true }
            : {}),
          queuePosition:
            Math.max(
              0,
              ...projection.runs
                .filter((candidate) => candidate.status === "queued")
                .map((candidate) => candidate.queuePosition ?? candidate.ordinal),
            ) + 1,
          requestedAt: now,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
          ...(command.sourcePlanRef === undefined ? {} : { sourcePlanRef: command.sourcePlanRef }),
          ...(command.restartContinuationOfRunId === undefined
            ? {}
            : { restartContinuationOfRunId: command.restartContinuationOfRunId }),
          ...(command.usageLimitContinuationOfRunId === undefined
            ? {}
            : { usageLimitContinuationOfRunId: command.usageLimitContinuationOfRunId }),
          ...(continuedTaskId === undefined ? {} : { delegatedTaskId: continuedTaskId }),
        };
        const attempt: OrchestrationV2RunAttempt = {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          providerThreadId: queuedProviderThread.id,
          providerTurnId: null,
          reason: "initial",
          status: "pending",
          startedAt: null,
          completedAt: null,
        };
        const rootNode: OrchestrationV2ExecutionNode = {
          id: rootNodeId,
          threadId: command.threadId,
          runId,
          parentNodeId: null,
          rootNodeId,
          kind: "root_turn",
          status: "pending",
          countsForRun: true,
          providerThreadId: queuedProviderThread.id,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: checkpointScope?.id ?? null,
          startedAt: null,
          completedAt: null,
        };
        const message: OrchestrationV2ConversationMessage = {
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          ...(command.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: command.scheduledTaskId }),
          ...(command.senderThreadId === undefined
            ? {}
            : { senderThreadId: command.senderThreadId }),
          id: command.messageId,
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          role: "user",
          text: dispatchText,
          ...(command.context ? { context: command.context } : {}),
          attachments: command.attachments,
          streaming: false,
          createdAt: now,
          updatedAt: now,
          ...(delegatedCompletion === undefined ? {} : { delegatedCompletion }),
          ...(command.notification === undefined ? {} : { notification: command.notification }),
        };
        const emitEvent = emit(events, command);
        if (targetProviderThread === undefined) {
          yield* emitEvent({
            type: "provider-thread.updated",
            threadId: command.threadId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: queuedProviderThread,
          });
        }
        yield* emitEvent({
          type: "run.created",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: run,
        });
        yield* completeSourcePlan(now);
        yield* emitEvent({
          type: "run-attempt.created",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: attempt,
        });
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: rootNode,
        });
        if (checkpointScope !== null) {
          yield* emitEvent({
            type: "checkpoint-scope.created",
            threadId: command.threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: yield* checkpointService.ensureScope(checkpointScope).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause,
                  }),
              ),
            ),
          });
        }
        yield* emitEvent({
          type: "message.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: message,
        });
        const existingItem = projection.turnItems.find(
          (item) => item.type === "user_message" && item.messageId === command.messageId,
        );
        if (existingItem?.type === "user_message") {
          yield* emitEvent({
            type: "turn-item.updated",
            threadId: command.threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: {
              ...existingItem,
              runId,
              nodeId: rootNodeId,
              providerThreadId: queuedProviderThread.id,
              providerTurnId: null,
              inputIntent: "queued_turn",
              updatedAt: now,
            },
          });
        }
        return;
      }
      const pendingForkTransfer = pendingForkTransferForThread(projection);
      const pendingMergeBackSourceThreadIds = new Set(
        pendingMergeBackTransfers.map((transfer) => transfer.sourceThreadId),
      );
      if (pendingMergeBackSourceThreadIds.size > 1) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} has pending merge-back transfers from multiple forks.`,
        });
      }
      const pendingMergeBackTransfer = latestContextTransfer(pendingMergeBackTransfers);
      const supersededMergeBackTransfers = pendingMergeBackTransfers.filter(
        (transfer) => transfer.id !== pendingMergeBackTransfer?.id,
      );
      const now = yield* DateTime.now;
      if (
        !modelSelectionsEqual(projection.thread.modelSelection, modelSelection) ||
        projection.thread.providerInstanceId !== modelSelection.instanceId
      ) {
        yield* emit(
          events,
          command,
        )({
          type:
            projection.thread.providerInstanceId === modelSelection.instanceId
              ? "thread.model-selection-updated"
              : "thread.provider-switched",
          threadId: command.threadId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...projection.thread,
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            updatedAt: now,
          },
        });
      }
      const ordinal = nextRunOrdinal(projection);
      const runId = idAllocator.derive.run({ threadId: command.threadId, ordinal });
      const latestCompletedRun = projection.runs.findLast((run) => run.status === "completed");
      const latestHandoffRun = projection.runs.findLast(isHandoffSourceRun);
      const legacyImportItems =
        projection.thread.historyOrigin === "v1_import"
          ? yield* readHandoffItems(command.threadId, [null])
          : [];
      const isProviderSwitch =
        activeProviderThread !== undefined &&
        activeProviderThread.providerInstanceId !== modelSelection.instanceId;
      // Account overlays share native history. Selection commands may already
      // have updated the app thread, so classify against the native thread's owner.
      const canResumeAcrossInstances =
        isProviderSwitch &&
        activeProviderThread.nativeThreadRef !== null &&
        (yield* providerSwitchService
          .plan({
            projection: {
              ...projection,
              thread: {
                ...projection.thread,
                modelSelection: {
                  ...projection.thread.modelSelection,
                  instanceId: activeProviderThread.providerInstanceId,
                },
              },
            },
            targetModelSelection: modelSelection,
          })
          .pipe(mapDispatchError(command))).transition.type === "restart_and_resume";

      if (
        pendingForkTransfer === undefined &&
        pendingMergeBackTransfer === undefined &&
        !isProviderSwitch
      ) {
        const adapter = yield* providerAdapters.get(modelSelection.instanceId).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProviderAdapterError({
                commandId: command.commandId,
                providerInstanceId: modelSelection.instanceId,
                cause,
              }),
          ),
        );
        const providerSessionId =
          activeProviderThread?.providerSessionId ??
          (yield* mapDispatchError(command)(
            providerSessionIdFor({
              adapter,
              providerInstanceId: modelSelection.instanceId,
              threadId: command.threadId,
            }),
          ));
        const providerThreadId =
          activeProviderThread?.id ??
          idAllocator.derive.providerThread({
            driver: adapter.driver,
            nativeThreadId: `pending:${runId}`,
          });
        const legacyImportHandoff = shouldPrepareLegacyImportHandoff({
          historyOrigin: projection.thread.historyOrigin,
          hasCompletedRun: latestCompletedRun !== undefined,
          legacyImportItemCount: legacyImportItems.length,
        })
          ? yield* contextHandoffService
              .prepareLegacyImport({
                threadId: command.threadId,
                targetRunId: runId,
                toProviderThreadId: providerThreadId,
                toProviderInstanceId: modelSelection.instanceId,
                items: legacyImportItems,
                createdAt: now,
              })
              .pipe(mapDispatchError(command))
          : null;
        const providerThread: OrchestrationV2ProviderThread =
          activeProviderThread === undefined
            ? {
                id: providerThreadId,
                driver: adapter.driver,
                providerInstanceId: modelSelection.instanceId,
                providerSessionId,
                appThreadId: command.threadId,
                ownerNodeId: null,
                nativeThreadRef: null,
                nativeConversationHeadRef: null,
                status: "not_loaded",
                firstRunOrdinal: ordinal,
                lastRunOrdinal: ordinal,
                handoffIds: legacyImportHandoff === null ? [] : [legacyImportHandoff.id],
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
              }
            : {
                ...activeProviderThread,
                providerSessionId,
                lastRunOrdinal: ordinal,
                handoffIds: appendContextHandoffId(
                  activeProviderThread.handoffIds,
                  legacyImportHandoff?.id ?? null,
                ),
                updatedAt: now,
              };
        const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
        const rootNodeId = idAllocator.derive.rootNode({ runId });
        const checkpointScope =
          dispatchMode.type === "defer_start"
            ? null
            : yield* runtimePolicy
                .resolve({
                  thread: projection.thread,
                  modelSelection,
                })
                .pipe(
                  mapDispatchError(command),
                  Effect.flatMap((resolvedRuntimePolicy) =>
                    checkpointService.prepareRootRunScope({
                      threadId: command.threadId,
                      runId,
                      rootNodeId,
                      providerThreadId,
                      cwd:
                        resolvedRuntimePolicy.cwd ??
                        projection.thread.worktreePath ??
                        process.cwd(),
                      createdAt: now,
                    }),
                  ),
                  mapDispatchError(command),
                );
        const run: OrchestrationV2Run = {
          id: runId,
          threadId: command.threadId,
          ordinal,
          providerInstanceId: modelSelection.instanceId,
          modelSelection,
          providerThreadId,
          userMessageId: command.messageId,
          rootNodeId,
          activeAttemptId: attemptId,
          status: dispatchMode.type === "defer_start" ? "preparing" : "starting",
          queuePosition: null,
          requestedAt: now,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: legacyImportHandoff?.id ?? null,
          ...(command.sourcePlanRef === undefined ? {} : { sourcePlanRef: command.sourcePlanRef }),
          ...(command.restartContinuationOfRunId === undefined
            ? {}
            : { restartContinuationOfRunId: command.restartContinuationOfRunId }),
          ...(dispatchMode.type === "defer_start" && dispatchMode.workspaceStrategy !== undefined
            ? { workspacePreparation: dispatchMode.workspaceStrategy }
            : {}),
          ...(command.usageLimitContinuationOfRunId === undefined
            ? {}
            : { usageLimitContinuationOfRunId: command.usageLimitContinuationOfRunId }),
          ...(continuedTaskId === undefined ? {} : { delegatedTaskId: continuedTaskId }),
          ...wakeWorkStartedAt(projection.runs, command),
        };
        const attempt: OrchestrationV2RunAttempt = {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          providerThreadId,
          providerTurnId: null,
          reason: "initial",
          status: "pending",
          startedAt: null,
          completedAt: null,
        };
        const rootNode: OrchestrationV2ExecutionNode = {
          id: rootNodeId,
          threadId: command.threadId,
          runId,
          parentNodeId: null,
          rootNodeId,
          kind: "root_turn",
          status: "pending",
          countsForRun: true,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: checkpointScope?.id ?? null,
          startedAt: null,
          completedAt: null,
        };
        const message: OrchestrationV2ConversationMessage = {
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          ...(command.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: command.scheduledTaskId }),
          ...(command.senderThreadId === undefined
            ? {}
            : { senderThreadId: command.senderThreadId }),
          id: command.messageId,
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          role: "user",
          text: dispatchText,
          ...(command.context ? { context: command.context } : {}),
          attachments: command.attachments,
          streaming: false,
          createdAt: now,
          updatedAt: now,
          ...(delegatedCompletion === undefined ? {} : { delegatedCompletion }),
          ...(command.notification === undefined ? {} : { notification: command.notification }),
        };
        const turnItem: OrchestrationV2TurnItem = {
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          ...(command.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: command.scheduledTaskId }),
          ...(command.senderThreadId === undefined
            ? {}
            : { senderThreadId: command.senderThreadId }),
          id: idAllocator.derive.userTurnItem({ messageId: command.messageId }),
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: yield* nextTurnItemOrdinal(projection),
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "user_message",
          messageId: command.messageId,
          inputIntent: "turn_start",
          text: dispatchText,
          ...(command.context ? { context: command.context } : {}),
          attachments: command.attachments,
        };
        const preparationTurnItem: OrchestrationV2TurnItem | null =
          dispatchMode.type === "defer_start"
            ? {
                id: idAllocator.derive.turnItemFromProviderItem({
                  driver: adapter.driver,
                  nativeItemId: `workspace-preparation:${runId}`,
                }),
                threadId: command.threadId,
                runId,
                nodeId: rootNodeId,
                providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: turnItem.ordinal + 1,
                status: "running",
                title: WORKSPACE_PREPARATION_INPUT,
                startedAt: now,
                completedAt: null,
                updatedAt: now,
                type: "command_execution",
                input: WORKSPACE_PREPARATION_INPUT,
              }
            : null;
        const emitEvent = emit(events, command);
        yield* emitEvent({
          type: "provider-thread.updated",
          threadId: command.threadId,
          driver: adapter.driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: providerThread,
        });
        if (legacyImportHandoff !== null) {
          yield* emitEvent({
            type: "context-handoff.updated",
            threadId: command.threadId,
            runId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: legacyImportHandoff,
          });
        }
        yield* emitEvent({
          type: "run.created",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: run,
        });
        yield* completeSourcePlan(now);
        yield* emitEvent({
          type: "run-attempt.created",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: attempt,
        });
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: rootNode,
        });
        if (checkpointScope !== null) {
          yield* emitEvent({
            type: "checkpoint-scope.created",
            threadId: command.threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: checkpointScope,
          });
        }
        yield* emitEvent({
          type: "message.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: message,
        });
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: notificationTurnItem(turnItem, message, projection.subagents),
        });
        if (preparationTurnItem !== null) {
          yield* emitEvent({
            type: "turn-item.updated",
            threadId: command.threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: preparationTurnItem,
          });
        }
        const pendingEffect = {
          id: `effect:${command.commandId}:provider-turn.start:${runId}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: { type: "provider-turn.start", runId },
        } satisfies PendingOrchestrationEffectV2;
        if (dispatchMode.type !== "defer_start") {
          yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
        }
        return;
      }
      const sourceProjection =
        pendingForkTransfer === undefined
          ? null
          : yield* projectionStore
              .getThreadRecords(pendingForkTransfer.sourceThreadId, [
                "runs",
                "attempts",
                "providerThreads",
                "providerTurns",
              ])
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorProjectionError({
                      threadId: pendingForkTransfer.sourceThreadId,
                      cause,
                    }),
                ),
              );
      const sourceRun =
        pendingForkTransfer?.sourcePoint.runId === undefined || sourceProjection === null
          ? null
          : (sourceProjection.runs.find(
              (candidate) => candidate.id === pendingForkTransfer.sourcePoint.runId,
            ) ?? null);
      const sourceProviderThread =
        sourceProjection === null || sourceRun === null
          ? undefined
          : providerThreadForRun(sourceProjection, sourceRun);
      const sourceProviderTurnId =
        sourceProjection === null || sourceRun === null || sourceRun.activeAttemptId === null
          ? undefined
          : (latestProviderTurnForAttempt(sourceProjection.providerTurns, sourceRun.activeAttemptId)
              ?.id ??
            sourceProjection.attempts.find(
              (candidate) => candidate.id === sourceRun.activeAttemptId,
            )?.providerTurnId ??
            undefined);
      if (pendingForkTransfer !== undefined) {
        if (sourceRun === null || sourceProviderThread === undefined) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Pending fork transfer ${pendingForkTransfer.id} has no resolvable source provider thread.`,
          });
        }
        if (pendingForkTransfer.sourceProviderInstanceId === null) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Pending fork transfer ${pendingForkTransfer.id} has no source provider.`,
          });
        }
      }

      const adapter = yield* providerAdapters.get(modelSelection.instanceId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: command.commandId,
              providerInstanceId: modelSelection.instanceId,
              cause,
            }),
        ),
      );
      const targetProviderThread =
        isProviderSwitch && !canResumeAcrossInstances
          ? rootProviderThreadsForProvider(projection, modelSelection.instanceId)[0]
          : activeProviderThread;
      const providerSessionId =
        (canResumeAcrossInstances ? undefined : targetProviderThread?.providerSessionId) ??
        (yield* mapDispatchError(command)(
          providerSessionIdFor({
            adapter,
            providerInstanceId: modelSelection.instanceId,
            threadId: command.threadId,
          }),
        ));
      const existingProviderSession = projection.providerSessions.find(
        (candidate) => candidate.id === providerSessionId,
      );
      const resolvedRuntimePolicy = yield* runtimePolicy
        .resolve({ thread: projection.thread, modelSelection })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        );

      const capabilities = yield* adapter.getCapabilities().pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: command.commandId,
              providerInstanceId: modelSelection.instanceId,
              cause,
            }),
        ),
      );
      const forkExecution =
        pendingForkTransfer === undefined || sourceRun === null
          ? null
          : yield* enforceCommandPolicy(command)(
              commandPolicy.decideForkExecution({
                commandId: command.commandId,
                threadId: command.threadId,
                providerInstanceId: modelSelection.instanceId,
                capabilities,
                sameProvider:
                  pendingForkTransfer.sourceProviderInstanceId === modelSelection.instanceId,
                hasStrongNativeSource: sourceProviderThread?.nativeThreadRef?.strength === "strong",
                sourceRunStatus: sourceRun.status,
                fromSpecificTurn: sourceRun !== null,
              }),
            );
      const canResolveForkNatively = forkExecution === "native_fork";
      const requiresPortableFork = forkExecution === "portable_context";

      if (canResolveForkNatively) {
        yield* enforceCommandPolicy(command)(
          commandPolicy.ensureNativeFork({
            commandId: command.commandId,
            threadId: command.threadId,
            providerInstanceId: modelSelection.instanceId,
            capabilities,
            fromSpecificTurn: sourceRun !== null,
          }),
        );
      }

      const ensuredProviderThread: OrchestrationV2ProviderThread =
        targetProviderThread === undefined
          ? {
              id: idAllocator.derive.providerThread({
                driver: adapter.driver,
                nativeThreadId: `pending:${runId}`,
              }),
              driver: adapter.driver,
              providerInstanceId: modelSelection.instanceId,
              providerSessionId,
              appThreadId: command.threadId,
              ownerNodeId: null,
              nativeThreadRef: null,
              nativeConversationHeadRef: null,
              status: "not_loaded",
              firstRunOrdinal: ordinal,
              lastRunOrdinal: ordinal,
              handoffIds: [],
              forkedFrom:
                canResolveForkNatively && sourceProviderThread !== undefined
                  ? {
                      providerThreadId: sourceProviderThread.id,
                      ...(sourceProviderTurnId === undefined
                        ? {}
                        : { providerTurnId: sourceProviderTurnId }),
                    }
                  : null,
              createdAt: now,
              updatedAt: now,
            }
          : {
              ...targetProviderThread,
              providerInstanceId: modelSelection.instanceId,
              providerSessionId,
              updatedAt: now,
            };
      const portableForkItems =
        !requiresPortableFork || sourceProjection === null || sourceRun === null
          ? []
          : yield* readHandoffItems(sourceProjection.thread.id, [
              ...sourceProjection.runs
                .filter((run) => run.ordinal <= sourceRun.ordinal)
                .map((run) => run.id),
              ...(sourceProjection.thread.historyOrigin === "v1_import" ? [null] : []),
            ]);
      const portableForkHandoff =
        !requiresPortableFork ||
        pendingForkTransfer === undefined ||
        sourceProjection === null ||
        sourceRun === null
          ? null
          : yield* contextHandoffService
              .prepareProviderHandoff({
                threadId: command.threadId,
                targetRunId: runId,
                transferId: pendingForkTransfer.id,
                fromProviderThreadIds:
                  sourceProviderThread === undefined ? [] : [sourceProviderThread.id],
                toProviderThreadId: ensuredProviderThread.id,
                fromProviderInstanceId: sourceRun.providerInstanceId,
                toProviderInstanceId: modelSelection.instanceId,
                coveredRunOrdinals: visibleDeltaRunOrdinals(sourceProjection, portableForkItems),
                strategy: "full_thread_summary",
                items: portableForkItems,
                runs: sourceProjection.runs,
                createdAt: now,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause,
                    }),
                ),
              );
      const requiresFullProviderSwitchContext =
        isProviderSwitch && pendingMergeBackTransfer !== undefined;
      const targetLastCompletedRun =
        targetProviderThread === undefined
          ? undefined
          : lastDeliveredRunForProviderThread(projection, targetProviderThread.id);
      const providerSwitchCoveredRuns =
        !isProviderSwitch || canResumeAcrossInstances || latestHandoffRun === undefined
          ? []
          : projection.runs.filter(
              (run) =>
                isHandoffSourceRun(run) &&
                run.ordinal >
                  (requiresFullProviderSwitchContext
                    ? 0
                    : (targetLastCompletedRun?.ordinal ?? 0)) &&
                run.ordinal <= latestHandoffRun.ordinal,
            );
      const providerSwitchItems =
        providerSwitchCoveredRuns.length === 0
          ? []
          : [
              ...(latestCompletedRun !== undefined &&
              (targetProviderThread === undefined || requiresFullProviderSwitchContext)
                ? legacyImportItems
                : []),
              ...(yield* readHandoffItems(
                command.threadId,
                providerSwitchCoveredRuns.map((run) => run.id),
              )),
            ];
      const providerSwitchTransferId =
        providerSwitchCoveredRuns.length === 0 || latestHandoffRun === undefined
          ? null
          : yield* mapDispatchError(command)(
              idAllocator.allocate.contextTransfer({
                sourceThreadId: command.threadId,
                targetThreadId: command.threadId,
                type: "provider_handoff",
              }),
            );
      if (providerSwitchTransferId !== null) {
        yield* enforceCommandPolicy(command)(
          commandPolicy.ensureContextHandoff({
            commandId: command.commandId,
            threadId: command.threadId,
            providerInstanceId: modelSelection.instanceId,
            capabilities,
            strategy:
              targetProviderThread === undefined || requiresFullProviderSwitchContext
                ? "full_thread_summary"
                : "delta_context",
          }),
        );
      }
      const providerSwitchHandoff =
        providerSwitchTransferId === null || latestHandoffRun === undefined
          ? null
          : yield* contextHandoffService
              .prepareProviderHandoff({
                threadId: command.threadId,
                targetRunId: runId,
                transferId: providerSwitchTransferId,
                fromProviderThreadIds: Array.from(
                  new Set(
                    providerSwitchCoveredRuns.flatMap((run) =>
                      run.providerThreadId === null ? [] : [run.providerThreadId],
                    ),
                  ),
                ),
                toProviderThreadId: ensuredProviderThread.id,
                fromProviderInstanceId: latestHandoffRun.providerInstanceId,
                toProviderInstanceId: modelSelection.instanceId,
                coveredRunOrdinals: {
                  from: providerSwitchCoveredRuns[0]!.ordinal,
                  to: providerSwitchCoveredRuns.at(-1)!.ordinal,
                },
                strategy:
                  targetProviderThread === undefined || requiresFullProviderSwitchContext
                    ? "full_thread_summary"
                    : "delta_since_target_last_seen",
                items: providerSwitchItems,
                runs: projection.runs,
                createdAt: now,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause,
                    }),
                ),
              );
      const legacyImportRecoveryHandoff =
        isProviderSwitch &&
        !canResumeAcrossInstances &&
        latestCompletedRun === undefined &&
        legacyImportItems.length > 0
          ? yield* contextHandoffService
              .prepareLegacyImport({
                threadId: command.threadId,
                targetRunId: runId,
                toProviderThreadId: ensuredProviderThread.id,
                toProviderInstanceId: modelSelection.instanceId,
                items: legacyImportItems,
                createdAt: now,
              })
              .pipe(mapDispatchError(command))
          : null;
      const providerThread: OrchestrationV2ProviderThread = {
        ...ensuredProviderThread,
        status: "active",
        firstRunOrdinal: ensuredProviderThread.firstRunOrdinal ?? ordinal,
        lastRunOrdinal: ordinal,
        handoffIds: [
          ...ensuredProviderThread.handoffIds,
          ...[portableForkHandoff, providerSwitchHandoff, legacyImportRecoveryHandoff].flatMap(
            (handoff) => (handoff === null ? [] : [handoff.id]),
          ),
        ],
        updatedAt: now,
      };

      const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
      const rootNodeId = idAllocator.derive.rootNode({ runId });
      const emitEvent = emit(events, command);
      const mergeBackSourceProjection =
        pendingMergeBackTransfer === undefined
          ? null
          : yield* projectionStore
              .getThreadRecords(pendingMergeBackTransfer.sourceThreadId, [
                "runs",
                "attempts",
                "providerThreads",
                "providerTurns",
              ])
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorProjectionError({
                      threadId: pendingMergeBackTransfer.sourceThreadId,
                      cause,
                    }),
                ),
              );
      const mergeBackSourceRun =
        pendingMergeBackTransfer?.sourcePoint.runId === undefined ||
        mergeBackSourceProjection === null
          ? null
          : (mergeBackSourceProjection.runs.find(
              (candidate) => candidate.id === pendingMergeBackTransfer.sourcePoint.runId,
            ) ?? null);
      if (pendingMergeBackTransfer !== undefined && mergeBackSourceRun === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Pending merge-back transfer ${pendingMergeBackTransfer.id} has no resolvable source run.`,
        });
      }
      const mergeBackSourceProviderThread =
        mergeBackSourceProjection === null || mergeBackSourceRun === null
          ? undefined
          : providerThreadForRun(mergeBackSourceProjection, mergeBackSourceRun);
      if (pendingMergeBackTransfer !== undefined && mergeBackSourceProviderThread === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Pending merge-back transfer ${pendingMergeBackTransfer.id} has no resolvable source provider thread.`,
        });
      }
      if (pendingMergeBackTransfer !== undefined) {
        yield* enforceCommandPolicy(command)(
          commandPolicy.ensureContextHandoff({
            commandId: command.commandId,
            threadId: command.threadId,
            providerInstanceId: modelSelection.instanceId,
            capabilities,
            strategy: "fork_delta_context",
          }),
        );
      }
      const mergeBackDeltaItems =
        mergeBackSourceProjection === null || mergeBackSourceRun === null
          ? []
          : yield* readHandoffItems(
              mergeBackSourceProjection.thread.id,
              mergeBackSourceProjection.runs
                .filter((run) => run.ordinal <= mergeBackSourceRun.ordinal)
                .map((run) => run.id),
            );
      const mergeBackHandoff =
        pendingMergeBackTransfer === undefined ||
        mergeBackSourceProjection === null ||
        mergeBackSourceRun === null ||
        mergeBackSourceProviderThread === undefined
          ? null
          : yield* contextHandoffService
              .prepareForkDelta({
                sourceThreadId: pendingMergeBackTransfer.sourceThreadId,
                targetThreadId: command.threadId,
                targetRunId: runId,
                transferId: pendingMergeBackTransfer.id,
                fromProviderThreadIds: [mergeBackSourceProviderThread.id],
                toProviderThreadId: providerThread.id,
                fromProviderInstanceId: mergeBackSourceRun.providerInstanceId,
                toProviderInstanceId: modelSelection.instanceId,
                coveredRunOrdinals: visibleDeltaRunOrdinals(
                  mergeBackSourceProjection,
                  mergeBackDeltaItems,
                ),
                deltaItems: mergeBackDeltaItems,
                createdAt: now,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause,
                    }),
                ),
              );
      const checkpointScope = yield* checkpointService
        .prepareRootRunScope({
          threadId: command.threadId,
          runId,
          rootNodeId,
          providerThreadId: providerThread.id,
          cwd:
            resolvedRuntimePolicy.cwd ??
            existingProviderSession?.cwd ??
            projection.thread.worktreePath ??
            process.cwd(),
          createdAt: now,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        );
      const run: OrchestrationV2Run = {
        id: runId,
        threadId: command.threadId,
        ordinal,
        providerInstanceId: modelSelection.instanceId,
        modelSelection,
        providerThreadId: providerThread.id,
        userMessageId: command.messageId,
        rootNodeId,
        activeAttemptId: attemptId,
        status: "starting",
        queuePosition: null,
        requestedAt: now,
        startedAt: null,
        completedAt: null,
        checkpointId: null,
        contextHandoffId:
          portableForkHandoff?.id ??
          providerSwitchHandoff?.id ??
          mergeBackHandoff?.id ??
          legacyImportRecoveryHandoff?.id ??
          null,
        ...(command.sourcePlanRef === undefined ? {} : { sourcePlanRef: command.sourcePlanRef }),
        ...(command.restartContinuationOfRunId === undefined
          ? {}
          : { restartContinuationOfRunId: command.restartContinuationOfRunId }),
        ...(continuedTaskId === undefined ? {} : { delegatedTaskId: continuedTaskId }),
        ...wakeWorkStartedAt(projection.runs, command),
      };
      const attempt: OrchestrationV2RunAttempt = {
        id: attemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        providerThreadId: providerThread.id,
        providerTurnId: null,
        reason: "initial",
        status: "pending",
        startedAt: null,
        completedAt: null,
      };
      const rootNode: OrchestrationV2ExecutionNode = {
        id: rootNodeId,
        threadId: command.threadId,
        runId,
        parentNodeId: null,
        rootNodeId,
        kind: "root_turn",
        status: "pending",
        countsForRun: true,
        providerThreadId: providerThread.id,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: checkpointScope.id,
        startedAt: null,
        completedAt: null,
      };
      const message: OrchestrationV2ConversationMessage = {
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        ...(command.scheduledTaskId === undefined
          ? {}
          : { scheduledTaskId: command.scheduledTaskId }),
        ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
        id: command.messageId,
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        role: "user",
        text: dispatchText,
        ...(command.context ? { context: command.context } : {}),
        attachments: command.attachments,
        streaming: false,
        createdAt: now,
        updatedAt: now,
        ...(delegatedCompletion === undefined ? {} : { delegatedCompletion }),
        ...(command.notification === undefined ? {} : { notification: command.notification }),
      };
      const turnItem: OrchestrationV2TurnItem = {
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        ...(command.scheduledTaskId === undefined
          ? {}
          : { scheduledTaskId: command.scheduledTaskId }),
        ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
        id: idAllocator.derive.userTurnItem({ messageId: command.messageId }),
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerThreadId: providerThread.id,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: ordinal * 100,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "user_message",
        messageId: command.messageId,
        inputIntent: "turn_start",
        text: dispatchText,
        ...(command.context ? { context: command.context } : {}),
        attachments: command.attachments,
      };
      const activeHandoff = portableForkHandoff ?? mergeBackHandoff ?? providerSwitchHandoff;
      const handoffSourceRuns =
        portableForkHandoff !== null
          ? sourceRun === null
            ? []
            : [sourceRun]
          : providerSwitchHandoff === null
            ? mergeBackSourceRun === null
              ? []
              : [mergeBackSourceRun]
            : providerSwitchCoveredRuns;
      const handoffFromModelSelections = Array.from(
        new Map(
          handoffSourceRuns.map((run) => [
            `${run.modelSelection.instanceId}\0${run.modelSelection.model}`,
            run.modelSelection,
          ]),
        ).values(),
      );
      const handoffTurnItem: OrchestrationV2TurnItem | null =
        activeHandoff === null
          ? null
          : {
              id: idAllocator.derive.runSignalTurnItem({
                runId,
                signal: `context-handoff:${activeHandoff.id}`,
              }),
              threadId: command.threadId,
              runId,
              nodeId: rootNodeId,
              providerThreadId: providerThread.id,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: ordinal * 100 - 1,
              status: "completed",
              title:
                portableForkHandoff !== null
                  ? "Fork context"
                  : providerSwitchHandoff !== null
                    ? "Provider handoff"
                    : "Merge-back context",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "handoff",
              contextHandoffId: activeHandoff.id,
              fromProviderThreadIds: activeHandoff.fromProviderThreadIds,
              toProviderThreadId: activeHandoff.toProviderThreadId,
              fromProviderInstanceIds: Array.from(
                new Set(handoffSourceRuns.map((run) => run.providerInstanceId)),
              ),
              toProviderInstanceId: modelSelection.instanceId,
              fromModelSelections: handoffFromModelSelections,
              toModel: modelSelection.model,
              strategy: activeHandoff.strategy,
              summary: activeHandoff.summaryText,
            };
      const nativeForkResolution: OrchestrationV2ContextTransferResolution | null =
        !canResolveForkNatively || providerThread.nativeThreadRef === null
          ? null
          : {
              strategy: "native_fork",
              providerThreadRef: providerThread.nativeThreadRef,
            };
      const portableForkResolution: OrchestrationV2ContextTransferResolution | null =
        pendingForkTransfer === undefined || portableForkHandoff === null
          ? null
          : {
              strategy: "portable_context",
              contextHandoffId: portableForkHandoff.id,
            };
      const mergeBackResolution: OrchestrationV2ContextTransferResolution | null =
        pendingMergeBackTransfer === undefined || mergeBackHandoff === null
          ? null
          : {
              strategy: "fork_delta_context",
              contextHandoffId: mergeBackHandoff.id,
            };

      if (pendingForkTransfer !== undefined && canResolveForkNatively) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...pendingForkTransfer,
            targetProviderInstanceId: modelSelection.instanceId,
            targetRunId: runId,
            status: "pending",
            resolution: null,
            error: null,
            updatedAt: now,
          },
        });
      }
      if (pendingForkTransfer !== undefined && portableForkResolution !== null) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...pendingForkTransfer,
            targetProviderInstanceId: modelSelection.instanceId,
            targetRunId: runId,
            status: "resolved_portable",
            resolution: portableForkResolution,
            error: null,
            updatedAt: now,
          },
        });
      }
      yield* emitEvent({
        type: "provider-thread.updated",
        threadId: command.threadId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: providerThread,
      });
      if (portableForkHandoff !== null) {
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: portableForkHandoff,
        });
      }
      if (legacyImportRecoveryHandoff !== null) {
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: legacyImportRecoveryHandoff,
        });
      }
      if (
        providerSwitchTransferId !== null &&
        providerSwitchHandoff !== null &&
        latestHandoffRun !== undefined
      ) {
        const transfer: OrchestrationV2ContextTransfer = {
          id: providerSwitchTransferId,
          type: "provider_handoff",
          sourceThreadId: command.threadId,
          targetThreadId: command.threadId,
          sourcePoint: contextSourcePointForRun(projection, latestHandoffRun),
          basePoint:
            requiresFullProviderSwitchContext || targetLastCompletedRun === undefined
              ? null
              : contextSourcePointForRun(projection, targetLastCompletedRun),
          sourceProviderInstanceId: latestHandoffRun.providerInstanceId,
          targetProviderInstanceId: modelSelection.instanceId,
          targetRunId: runId,
          status: "consumed",
          resolution: {
            strategy:
              providerSwitchHandoff.strategy === "full_thread_summary"
                ? "portable_context"
                : "delta_context",
            contextHandoffId: providerSwitchHandoff.id,
          },
          createdBy: command.createdBy,
          error: null,
          createdAt: now,
          updatedAt: now,
          consumedAt: now,
        };
        yield* emitEvent({
          type: "context-transfer.created",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: transfer,
        });
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: providerSwitchHandoff,
        });
      }
      if (mergeBackHandoff !== null) {
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: mergeBackHandoff,
        });
      }
      for (const supersededTransfer of supersededMergeBackTransfers) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...supersededTransfer,
            status: "superseded",
            error:
              pendingMergeBackTransfer === undefined
                ? "Superseded while consuming merge-back transfer."
                : `Superseded by merge-back transfer ${pendingMergeBackTransfer.id}.`,
            updatedAt: now,
          },
        });
      }
      if (pendingMergeBackTransfer !== undefined && mergeBackResolution !== null) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...pendingMergeBackTransfer,
            targetProviderInstanceId: modelSelection.instanceId,
            targetRunId: runId,
            status: "consumed",
            resolution: mergeBackResolution,
            error: null,
            updatedAt: now,
            consumedAt: now,
          },
        });
      }
      yield* emitEvent({
        type: "run.created",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: run,
      });
      yield* completeSourcePlan(now);
      yield* emitEvent({
        type: "run-attempt.created",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: attempt,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: rootNode,
      });
      yield* emitEvent({
        type: "checkpoint-scope.created",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: yield* checkpointService.ensureScope(checkpointScope).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        ),
      });
      if (handoffTurnItem !== null) {
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: handoffTurnItem,
        });
      }
      yield* emitEvent({
        type: "message.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: message,
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: notificationTurnItem(turnItem, message, projection.subagents),
      });
      const forkResolution = nativeForkResolution ?? portableForkResolution;
      if (pendingForkTransfer !== undefined && forkResolution !== null) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...pendingForkTransfer,
            targetProviderInstanceId: modelSelection.instanceId,
            targetRunId: runId,
            status: "consumed",
            resolution: forkResolution,
            error: null,
            updatedAt: now,
            consumedAt: now,
          },
        });
      }

      if (canResumeAcrossInstances && activeProviderThread.providerSessionId !== null) {
        const previousProviderSessionId = activeProviderThread.providerSessionId;
        yield* emitEvent({
          type: "provider-session.detached",
          threadId: command.threadId,
          driver: activeProviderThread.driver,
          providerInstanceId: activeProviderThread.providerInstanceId,
          occurredAt: now,
          payload: {
            providerSessionId: previousProviderSessionId,
            detachedAt: now,
            reason: "Provider account changed; continuing the native thread.",
          },
        });
        yield* Ref.update(effects, (existing) => [
          ...existing,
          {
            id: `effect:${command.commandId}:provider-session.detach:${previousProviderSessionId}`,
            commandId: command.commandId,
            threadId: command.threadId,
            request: {
              type: "provider-session.detach",
              providerSessionId: previousProviderSessionId,
              detail: "Provider account changed; continuing the native thread.",
            },
          } satisfies PendingOrchestrationEffectV2,
        ]);
      }
      const pendingEffect = {
        id: `effect:${command.commandId}:provider-turn.start:${runId}`,
        commandId: command.commandId,
        threadId: command.threadId,
        request: { type: "provider-turn.start", runId },
      } satisfies PendingOrchestrationEffectV2;
      yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
    });

  const dispatchDelegatedTaskRequest = Effect.fn("orchestrationV2.dispatch.delegatedTaskRequest")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "delegated_task.request" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const parentProjection = yield* projectionStore
        .getThreadRecords(command.parentThreadId, [
          "runs",
          "nodes",
          "subagents",
          "providerThreads",
          "providerTurns",
          "attempts",
        ])
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProjectionError({
                threadId: command.parentThreadId,
                cause,
              }),
          ),
        );
      const parentRun = parentProjection.runs.find(
        (candidate) => candidate.id === command.parentRunId,
      );
      if (parentRun === undefined || !isBlockingRun(parentRun)) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Parent run ${command.parentRunId} is not active.`,
        });
      }
      if (yield* stopReachedRun(command, command.parentThreadId, parentRun.id)) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Parent run ${command.parentRunId} is stopping.`,
        });
      }
      if (
        command.predecessorTaskId !== undefined &&
        !parentProjection.subagents.some(
          (task) =>
            task.id === command.predecessorTaskId &&
            task.origin === "app_owned" &&
            task.status === "completed" &&
            task.threadId === command.parentThreadId,
        )
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The predecessor must be a completed delegated task in this thread.",
        });
      }
      if (command.workerDelivery?.kind === "integration") {
        // Claim the inputs inside the existing serialized parent dispatch. Two agents
        // can finish the Git checks concurrently, even with distinct request IDs.
        const inputs = new Set(command.workerDelivery.inputs.map(part => part.taskId));
        const owner = parentProjection.subagents.find(task =>
          task.origin === "app_owned" && task.workerDelivery?.kind === "integration" &&
          !["cancelled", "interrupted", "failed"].includes(task.status) &&
          task.workerDelivery.inputs.some(part => inputs.has(part.taskId)));
        if (owner) return yield* new OrchestratorCommandRejectedError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Already assigned to integration worker ${owner.childThreadId} (task ${owner.id}). Continue that owner for the combined PR.`,
        });
        const parts = parentProjection.subagents.filter(task => inputs.has(task.id) &&
          task.origin === "app_owned" && task.childThreadId && task.status === "completed");
        if (parts.length !== command.workerDelivery.inputs.length ||
            new Set(parts.map(task => task.childThreadId)).size !== parts.length)
          return yield* new OrchestratorCommandRejectedError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Integration needs distinct completed workers owned by this thread.",
          });
      }
      const parentNode = parentProjection.nodes.find(
        (candidate) => candidate.id === command.parentNodeId,
      );
      if (
        parentNode === undefined ||
        parentNode.runId !== parentRun.id ||
        parentRun.rootNodeId === null
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Parent node ${command.parentNodeId} is not part of active run ${parentRun.id}.`,
        });
      }

      const targetAdapter = yield* providerAdapters.get(command.modelSelection.instanceId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: command.commandId,
              providerInstanceId: command.modelSelection.instanceId,
              cause,
            }),
        ),
      );

      const now = command.createdAt ?? (yield* DateTime.now);
      const taskNodeId = idAllocator.derive.delegatedTaskNode({
        commandId: command.commandId,
      });
      const childThreadId = idAllocator.derive.delegatedTaskThread({
        commandId: command.commandId,
      });
      const childMessageId = idAllocator.derive.delegatedTaskMessage({
        commandId: command.commandId,
      });
      const taskTurnItemId = idAllocator.derive.delegatedTaskTurnItem({
        commandId: command.commandId,
      });
      const taskTitle = subagentThreadTitle({
        parentTitle: parentProjection.thread.title,
        prompt: command.task,
        ...(command.title === undefined ? {} : { title: command.title }),
        ordinal: parentProjection.subagents.length + 1,
      });
      const childThread: OrchestrationV2AppThread = {
        ...makeSubagentChildThread({
          parentThread: parentProjection.thread,
          childThreadId,
          parentNodeId: taskNodeId,
          activeProviderThreadId: null,
          providerInstanceId: command.modelSelection.instanceId,
          modelSelection: command.modelSelection,
          title: taskTitle,
          now,
          createdBy: command.createdBy,
          creationSource: command.creationSource,
        }),
        runtimeMode: command.runtimeMode,
        interactionMode: command.interactionMode,
        ...(command.workspaceStrategy === undefined ? {} : { branch: null, worktreePath: null }),
      };
      const task: OrchestrationV2Subagent = {
        id: taskNodeId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        parentNodeId: command.parentNodeId,
        origin: "app_owned",
        createdBy: command.createdBy,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        providerThreadId: null,
        childThreadId,
        ...(command.workerInputId ? { workerInputId: command.workerInputId } : {}),
        ...(command.workerDelivery ? { workerDelivery: command.workerDelivery } : {}),
        ...(command.predecessorTaskId === undefined
          ? {}
          : { predecessorTaskId: command.predecessorTaskId }),
        nativeTaskRef: null,
        prompt: command.task,
        title: command.title ?? null,
        model: command.modelSelection.model,
        ...(command.completionWake === undefined ? {} : { completionWake: command.completionWake }),
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      };
      const taskNode: OrchestrationV2ExecutionNode = {
        id: taskNodeId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        parentNodeId: command.parentNodeId,
        rootNodeId: parentRun.rootNodeId,
        kind: "subagent",
        status: "running",
        countsForRun: false,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: now,
        completedAt: null,
      };
      const parentProviderTurn = providerTurnForRun(parentProjection, parentRun);
      const taskTurnItem: OrchestrationV2TurnItem = {
        id: taskTurnItemId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        providerThreadId: parentRun.providerThreadId,
        providerTurnId: parentProviderTurn?.id ?? null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal(parentProjection),
        status: "running",
        title: command.title ?? taskTitle,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "subagent",
        subagentId: taskNodeId,
        origin: "app_owned",
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        childThreadId,
        prompt: command.task,
        result: null,
      };
      const emitEvent = emit(events, command);

      yield* emitEvent({
        type: "thread.created",
        threadId: childThreadId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: childThread,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: taskNode,
      });
      yield* emitEvent({
        type: "subagent.updated",
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: task,
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: taskTurnItem,
      });

      const childMessageCommand = {
        type: "message.dispatch",
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        commandId: command.commandId,
        threadId: childThreadId,
        senderThreadId: command.parentThreadId,
        messageId: childMessageId,
        text: command.task,
        attachments: command.attachments ?? [],
        ...(command.workerReference || command.workerDelivery ? {
          context: {
            version: 1 as const, records: [],
            ...(command.workerReference ? { totWorkerReference: command.workerReference } : {}),
            ...(command.workerDelivery ? { totWorkerDelivery: command.workerDelivery } : {}),
          },
        } : {}),
        modelSelection: command.modelSelection,
        dispatchMode:
          command.workspaceStrategy === undefined
            ? { type: "start_immediately" }
            : { type: "defer_start", workspaceStrategy: command.workspaceStrategy },
      } satisfies Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
      yield* dispatchMessage(childMessageCommand, events, effects);

      const childProjection = yield* getProjectionWithPendingEvents(childThreadId, events);
      const childRun = childProjection.runs[0];
      if (childRun === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Delegated child thread ${childThreadId} did not create a run.`,
        });
      }
      const spawnTransferId = yield* mapDispatchError(command)(
        idAllocator.allocate.contextTransfer({
          sourceThreadId: command.parentThreadId,
          targetThreadId: childThreadId,
          type: "subagent_spawn",
        }),
      );
      const spawnTransfer: OrchestrationV2ContextTransfer = {
        id: spawnTransferId,
        type: "subagent_spawn",
        sourceThreadId: command.parentThreadId,
        targetThreadId: childThreadId,
        sourcePoint: {
          ...contextSourcePointForRun(parentProjection, parentRun),
          turnItemId: taskTurnItemId,
        },
        basePoint: null,
        sourceProviderInstanceId: parentRun.providerInstanceId,
        targetProviderInstanceId: command.modelSelection.instanceId,
        targetRunId: childRun.id,
        status: "consumed",
        resolution: null,
        createdBy: command.createdBy,
        error: null,
        createdAt: now,
        updatedAt: now,
        consumedAt: now,
      };
      yield* emitEvent({
        type: "context-transfer.created",
        threadId: childThreadId,
        runId: childRun.id,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: spawnTransfer,
      });
    },
  );

  const recordSubagentFollowup = Effect.fnUntraced(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    child: OrchestrationV2AppThread,
  ) {
    if (
      command.scheduledTaskId !== undefined ||
      command.notification !== undefined ||
      command.restartContinuationOfRunId !== undefined ||
      (command.createdBy !== "user" &&
        command.creationSource !== "mcp" &&
        command.expectedIdleRun === undefined)
    )
      return;
    const parentThreadId = child.lineage.parentThreadId;
    if (
      child.lineage.relationshipToParent !== "subagent" ||
      parentThreadId === null ||
      (command.createdBy !== "user" && command.senderThreadId !== parentThreadId)
    )
      return;
    const projectBotFollowup =
      parentThreadId.startsWith("tot-project-bot:") &&
      command.creationSource === "mcp" &&
      command.senderThreadId === parentThreadId;
    const pending = yield* Ref.get(events);
    const message = pending
      .flatMap((event) =>
        event.type === "message.updated" && event.payload.id === command.messageId
          ? [event.payload]
          : [],
      )
      .at(-1);
    if (message?.runId == null) return;
    const startsAttempt = pending.some(
      (event) =>
        (event.type === "run.created" && event.payload.id === message.runId) ||
        (event.type === "run-attempt.created" && event.payload.runId === message.runId),
    );
    if (!startsAttempt && !projectBotFollowup) return;
    const recoverySourceId =
      command.usageLimitContinuationOfRunId ?? command.expectedIdleRun?.runId;
    const childRuns =
      recoverySourceId === undefined
        ? undefined
        : (yield* projectionStore.getThreadRecords(command.threadId, ["runs"])).runs;
    const recoverySource = childRuns?.find((row) => row.id === recoverySourceId);
    const run =
      pending
        .flatMap((event) =>
          (event.type === "run.created" || event.type === "run.updated") &&
          event.payload.id === message.runId
            ? [event.payload]
            : [],
        )
        .at(-1) ??
      (
        childRuns ?? (yield* projectionStore.getThreadRecords(command.threadId, ["runs"])).runs
      ).find((row) => row.id === message.runId);
    if (run === undefined || run.delegatedTaskId !== undefined) return;
    const parent = yield* projectionStore
      .getThreadRecords(parentThreadId, ["runs", "subagents", "providerTurns", "attempts"])
      .pipe(mapDispatchError(command));
    const original = parent.subagents.find(
      (task) =>
        task.origin === "app_owned" &&
        task.childThreadId === child.id &&
        task.id ===
          (recoverySource?.delegatedTaskId ??
            (child.forkedFrom?.type === "node" ? child.forkedFrom.nodeId : undefined)),
    );
    if (original === undefined) return;
    if (original.result === null) {
      // Until the original task settles, it owns steers even without a run-level task ID.
      if (!startsAttempt || (!projectBotFollowup && recoverySource === undefined)) return;
    }
    // An automatic retry belongs to the assignment that failed, even if the
    // lead has handled an unrelated request while waiting for the reset.
    const owner = recoverySource
      ? (parent.runs.find((row) => row.id === original.runId) ?? null)
      : (parent.runs.filter(isBlockingRun).toSorted((a, b) => b.ordinal - a.ordinal)[0] ??
        latestExecutedRun(parent.runs));
    if (owner === null || owner.rootNodeId === null) return;
    if (
      recoverySource &&
      (original.completionDelivery?.state === "disposed" ||
        (owner.delegatedCompletion !== undefined &&
          owner.delegatedCompletion.disposition !== "open"))
    )
      return;
    const now = message.createdAt;
    const adapter = yield* providerAdapters.get(run.providerInstanceId);
    const taskId = idAllocator.derive.delegatedTaskNode({ commandId: command.commandId });
    const task: OrchestrationV2Subagent = {
      ...original,
      // A recovery continues the original assignment. A new follow-up can have a
      // different owner even when both requests steered the same parent turn.
      workerInputId: recoverySource ? original.workerInputId : command.workerInputId,
      createdBy: command.createdBy,
      driver: adapter.driver,
      id: taskId,
      runId: owner.id,
      parentNodeId: owner.rootNodeId,
      providerInstanceId: run.providerInstanceId,
      providerThreadId: run.providerThreadId,
      model: run.modelSelection.model,
      modelSelection: run.modelSelection,
      prompt: command.text,
      title: child.title,
      completionWake: "always",
      completionDelivery: { state: "pending", observedByRunId: null },
      status: run.status === "queued" ? "pending" : "running",
      progress: undefined,
      result: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    };
    const node: OrchestrationV2ExecutionNode = {
      id: taskId,
      threadId: parentThreadId,
      runId: owner.id,
      parentNodeId: owner.rootNodeId,
      rootNodeId: owner.rootNodeId,
      kind: "subagent",
      status: task.status,
      countsForRun: false,
      providerThreadId: run.providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: now,
      completedAt: null,
    };
    const turnItem: OrchestrationV2TurnItem = {
      id: idAllocator.derive.delegatedTaskTurnItem({ commandId: command.commandId }),
      threadId: parentThreadId,
      runId: owner.id,
      nodeId: taskId,
      providerThreadId: owner.providerThreadId,
      providerTurnId: providerTurnForRun(parent, owner)?.id ?? null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: yield* nextTurnItemOrdinal(parent),
      status: task.status,
      title: child.title,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      type: "subagent",
      subagentId: taskId,
      origin: "app_owned",
      driver: task.driver,
      providerInstanceId: task.providerInstanceId,
      childThreadId: child.id,
      prompt: command.text,
      result: null,
    };
    const emitEvent = emit(events, command);
    yield* emitEvent({
      type: "run.updated",
      threadId: child.id,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, delegatedTaskId: taskId },
    });
    yield* emitEvent({
      type: "node.updated",
      threadId: parentThreadId,
      runId: owner.id,
      nodeId: taskId,
      occurredAt: now,
      payload: node,
    });
    yield* emitEvent({
      type: "subagent.updated",
      threadId: parentThreadId,
      runId: owner.id,
      nodeId: taskId,
      occurredAt: now,
      payload: task,
    });
    yield* emitEvent({
      type: "turn-item.updated",
      threadId: parentThreadId,
      runId: owner.id,
      nodeId: taskId,
      occurredAt: now,
      payload: turnItem,
    });
  });

  const dispatchQueuedMessagePromoteToSteer = (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-message.promote-to-steer" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* projectionStore
        .getThreadRecords(
          command.threadId,
          [
            "runs",
            "nodes",
            "attempts",
            "messages",
            "providerThreads",
            "providerTurns",
            "providerSessions",
            "turnItems",
            "runtimeRequests",
            "subagents",
          ],
          { turnItemTypes: [], messageRoles: ["user"] },
        )
        .pipe(
          Effect.mapError(() => new OrchestratorProjectionError({ threadId: command.threadId })),
        );
      if (
        projection.thread.archivedAt !== null ||
        projection.thread.deletedAt !== null ||
        projection.thread.settledAt != null ||
        projection.thread.settledOverride === "settled"
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} is not active.`,
        });
      }
      const queuedRun = projection.runs.find((candidate) => candidate.id === command.queuedRunId);
      if (queuedRun === undefined || queuedRun.status !== "queued") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Queued run ${command.queuedRunId} is not queued.`,
        });
      }
      const queuedRootNode =
        queuedRun.rootNodeId === null
          ? undefined
          : projection.nodes.find((candidate) => candidate.id === queuedRun.rootNodeId);
      const queuedAttempt =
        queuedRun.activeAttemptId === null
          ? undefined
          : projection.attempts.find((candidate) => candidate.id === queuedRun.activeAttemptId);
      const queuedMessage = projection.messages.find(
        (candidate) => candidate.id === queuedRun.userMessageId,
      );
      if (
        queuedRootNode === undefined ||
        queuedAttempt === undefined ||
        queuedMessage === undefined
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Queued run ${queuedRun.id} is missing message or execution state.`,
        });
      }
      if (
        queuedMessage.delegatedCompletion !== undefined ||
        queuedMessage.notification !== undefined
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Automatic completion deliveries cannot be promoted to Steer.",
        });
      }

      const targetRun = projection.runs.find((run) => run.id === command.targetRunId);
      if (
        queuedRun.queueHeld ||
        queuedRun.sourcePlanRef ||
        queuedRun.workspacePreparation ||
        targetRun === undefined ||
        targetRun.status !== "running" ||
        !modelSelectionsEqual(targetRun.modelSelection, queuedRun.modelSelection) ||
        (command.expectedMessageId !== undefined &&
          (command.expectedMessageId !== queuedMessage.id || queuedMessage.runId !== queuedRun.id))
      ) {
        return yield* new OrchestratorCommandRejectedError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The queued message is held, changed, or cannot join this active run.",
        });
      }
      const now = yield* DateTime.now;
      const emitEvent = emit(events, command);
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        nodeId: queuedRootNode.id,
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...queuedRun,
          status: "cancelled",
          queuePosition: null,
          completedAt: now,
        },
      });
      yield* emitEvent({
        type: "run-attempt.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        nodeId: queuedRootNode.id,
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...queuedAttempt,
          status: "cancelled",
          completedAt: now,
        },
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        nodeId: queuedRootNode.id,
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...queuedRootNode,
          status: "cancelled",
          completedAt: now,
        },
      });

      yield* dispatchSteerIntoRun({
        command,
        events,
        effects,
        projection,
        modelSelection: targetRun.modelSelection,
        targetRunId: command.targetRunId,
        messageId: queuedMessage.id,
        text: queuedMessage.text,
        attachments: queuedMessage.attachments,
        ...(queuedMessage.context ? { context: queuedMessage.context } : {}),
        createdBy: queuedMessage.createdBy,
        creationSource: queuedMessage.creationSource,
        ...(queuedMessage.scheduledTaskId === undefined
          ? {}
          : { scheduledTaskId: queuedMessage.scheduledTaskId }),
        ...(queuedMessage.senderThreadId === undefined
          ? {}
          : { senderThreadId: queuedMessage.senderThreadId }),
        forceRestart: false,
      });
    });

  return {
    ...deps,
    hasPendingSteeringDecision,
    dispatchSteerIntoRun,
    dispatchMessage,
    dispatchDelegatedTaskRequest,
    recordSubagentFollowup,
    dispatchQueuedMessagePromoteToSteer,
  };
}

export type OrchestratorMessageDispatch = ReturnType<typeof createOrchestratorMessageDispatch>;
