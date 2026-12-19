import { idleThreadDeletionRejection } from "@t3tools/shared/idleThreadDeletion";
import { isProjectWorkerThread } from "@t3tools/shared/projectWorkerQuestion";
import { usageLimitBlockedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import {
  CommandId,
  isProviderNativeSubagentThread,
  type NodeId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { type CommandReceiptV2 } from "./CommandReceiptStore.ts";
import { runOutcome } from "./RestartBackgroundNote.ts";
import type { OrchestrationEffectRequestV2, PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import { DispatchModeLimit } from "./DispatchModeLimit.ts";
import { delegatedTaskProgress } from "@t3tools/provider-core/server/subagentProjection";
import { planThreadDeletion } from "./ThreadDeletion.ts";
import type { OrchestratorThreadCommands } from "./OrchestratorThreadCommands.ts";

export interface OrchestratorV2DispatchResult {
  readonly sequence: number;
  readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
}
import {
  StartupSteerPending,
  commandThreadId,
  delegatedTaskTerminalStatus,
  isBlockingRun,
  isDirectTotSend,
  withQueueHold,
  type StartupSteer,
} from "./OrchestratorModel.ts";
import {
  OrchestratorCommandIdConflictError,
  OrchestratorCommandPreviouslyRejectedError,
  OrchestratorCommandRejectedError,
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  OrchestratorSubagentThreadReadOnlyError,
  OrchestratorV2Error,
  canReplayCommandReceipt,
} from "./OrchestratorErrors.ts";

export function createOrchestratorDispatch(deps: OrchestratorThreadCommands) {
  const {
    appOwnedSubagentParentThreadId,
    childAwaitsRestartContinuation,
    commandReceipts,
    directIntake,
    dispatchBackgroundWorkSettle,
    dispatchCheckpointRollback,
    dispatchCheckpointRollbackFail,
    dispatchCreatedThreadRecord,
    dispatchDelegatedTaskCompletionDeliveryResolution,
    dispatchDelegatedTaskRequest,
    dispatchDelegatedTaskWakePolicy,
    dispatchMessage,
    dispatchNotificationAccepted,
    dispatchPreparedRunFail,
    dispatchPreparedRunProgress,
    dispatchPreparedRunRelease,
    dispatchPreparedRunRetry,
    dispatchProjectWorkerNote,
    dispatchProviderSessionDetach,
    dispatchPullRequestWatchSync,
    dispatchQueuedMessagePromoteToSteer,
    dispatchQueuedRunCancel,
    dispatchQueuedRunEdit,
    dispatchQueuedRunReorder,
    dispatchRunInterrupt,
    dispatchRuntimeRequestRespond,
    dispatchSecretRequestRecord,
    dispatchSteeringUnconfirmed,
    dispatchSubagentStop,
    dispatchThreadCreate,
    dispatchThreadFork,
    dispatchThreadMergeBack,
    dispatchThreadMutation,
    dispatchThreadStop,
    dispatchThreadUserInputDismiss,
    dispatchThreadVisit,
    dispatchTotFact,
    emit,
    eventSink,
    finalizeAppOwnedSubagentTask,
    finalizeDelegatedCompletionDelivery,
    idAllocator,
    loadProjectionForCommand,
    mapDispatchError,
    offerDelegatedCompletionDeliveries,
    offerDelegatedCompletionDelivery,
    projectionStore,
    recordSubagentFollowup,
    refuseAboveDispatchModeLimit,
    startNextQueuedRun,
    threadDispatch,
  } = deps;

  const finalizeAppOwnedSubagent = (
    childThreadId: ThreadId,
    options?: { readonly settledContinuationOf?: RunId },
  ) =>
    Effect.gen(function* () {
      const childControls = yield* projectionStore.getThreadRecords(
        childThreadId,
        ["runs", "messages", "subagents", "providerThreads", "providerTurns", "attempts"],
        { messageRoles: ["user"] },
      );
      const parentThreadId = childControls.thread.lineage.parentThreadId;
      if (
        childControls.thread.lineage.relationshipToParent !== "subagent" ||
        parentThreadId === null ||
        childControls.thread.forkedFrom?.type !== "node"
      )
        return;
      const progress = delegatedTaskProgress(childControls);
      const parent = yield* projectionStore.getThreadRecords(
        parentThreadId,
        ["subagents", "contextTransfers"],
        { resultChildId: childThreadId },
      );
      for (const task of parent.subagents) {
        if (
          task.origin !== "app_owned" ||
          task.childThreadId !== childThreadId ||
          (task.id === childControls.thread.forkedFrom.nodeId &&
            progress.state !== "result_available") ||
          (task.result !== null &&
            parent.contextTransfers.some(
              (transfer) =>
                transfer.type === "subagent_result" && transfer.sourceThreadId === childThreadId,
            ))
        )
          continue;
        yield* finalizeAppOwnedSubagentTask(childControls, {
          ...options,
          taskId: task.id,
          ...(progress.resultRun === undefined ? {} : { resultRun: progress.resultRun }),
        });
      }

      const { resultRun } = progress;
      if (progress.state !== "result_available" || resultRun === undefined) return;
      const status = delegatedTaskTerminalStatus(runOutcome(resultRun));
      if (status !== "cancelled" && status !== "interrupted") return;
      if (
        yield* childAwaitsRestartContinuation(
          childControls.runs,
          resultRun,
          options?.settledContinuationOf,
        )
      )
        return;
      // Callers hold the parent lock; dismiss takes the child lock, as follow-up intake does.
      const { runtimeRequests } = yield* projectionStore.getThreadRecords(childThreadId, [
        "runtimeRequests",
      ]);
      const pendingQuestions = runtimeRequests.filter(
        (request) =>
          request.status === "pending" &&
          request.kind === "user_input" &&
          request.responseCapability.type === "message",
      );
      if (pendingQuestions.length === 0) return;
      const { nodes } = yield* projectionStore.getThreadRecords(childThreadId, ["nodes"]);
      const childRunsById = new Map(
        [...childControls.runs].reverse().map((candidate) => [candidate.id, candidate]),
      );
      const resultRunIds = new Set<RunId>();
      let run: OrchestrationV2Run | undefined = resultRun;
      while (run !== undefined && !resultRunIds.has(run.id)) {
        resultRunIds.add(run.id);
        const previousRunId: RunId | undefined = run.restartContinuationOfRunId;
        run = previousRunId === undefined ? undefined : childRunsById.get(previousRunId);
      }
      for (const request of pendingQuestions) {
        if (
          nodes.some(
            (node) =>
              node.id === request.nodeId && node.runId !== null && resultRunIds.has(node.runId),
          )
        ) {
          yield* dispatchWithReceipt({
            type: "thread.user-input.dismiss",
            commandId: CommandId.make(`command:system:delegated-task-question:${request.id}`),
            threadId: childThreadId,
            requestId: request.id,
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Failed to dismiss task question", {
                requestId: request.id,
                cause,
              }),
            ),
          );
        }
      }
    });

  const dispatchUnsupported = (command: OrchestrationV2ServerCommand) =>
    Effect.fail(
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
      }),
    );

  const dispatchOnce = Effect.fn("orchestrationV2.dispatch.once")(function* (
    command: OrchestrationV2ServerCommand,
    startupSteer?: StartupSteer,
  ): Effect.fn.Return<
    {
      readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
      readonly effects: ReadonlyArray<PendingOrchestrationEffectV2>;
      readonly cancelUnsettledEffects?: {
        readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
        readonly reason: string;
      };
    },
    OrchestratorV2Error | StartupSteerPending
  > {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.thread_id": commandThreadId(command),
    });

    const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
    const effects = yield* Ref.make<Array<PendingOrchestrationEffectV2>>([]);
    let cancelUnsettledEffects:
      | {
          readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
          readonly reason: string;
        }
      | undefined;
    switch (command.type) {
      case "thread.create":
        yield* dispatchThreadCreate(command, events);
        break;
      case "thread.visit":
        yield* dispatchThreadVisit(command, events);
        break;
      case "thread.auto-settle": {
        // Automatic settlement (#8600): the sweep evaluated a shell snapshot,
        // so re-check against the live thread before settling. Any change
        // after the snapshot — or any explicit override, including the
        // un-settle button's "active" — wins over the sweep.
        const thread = yield* projectionStore
          .getThread(command.threadId)
          .pipe(
            Effect.mapError(
              (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
            ),
          );
        if (
          thread.settledOverride !== null ||
          DateTime.toEpochMillis(thread.updatedAt) > DateTime.toEpochMillis(command.snapshotAt)
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Thread ${command.threadId} changed before automatic settlement.`,
          });
        }
        if (isProjectWorkerThread(thread)) {
          const { runs, turnItems } = yield* projectionStore
            .getThreadRecords(thread.id, ["runs", "turnItems"], { turnItemTypes: ["error"] })
            .pipe(mapDispatchError(command));
          if (usageLimitBlockedRun(runs, turnItems, null) !== null)
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause: "A project worker is waiting on a provider usage limit.",
            });
        }
        yield* dispatchThreadMutation(
          {
            type: "thread.settle",
            commandId: command.commandId,
            threadId: command.threadId,
            ...(command.settledAt === undefined ? {} : { settledAt: command.settledAt }),
          },
          events,
          effects,
          { automatic: true },
        );
        break;
      }
      case "thread.delete": {
        const projection = yield* projectionStore
          .getThreadRecords(command.threadId, [
            "runs",
            "attempts",
            "nodes",
            "runtimeRequests",
            "subagents",
            "providerSessions",
          ])
          .pipe(
            Effect.mapError(
              (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
            ),
          );
        const deletionBlock =
          command.expectedIdleRunIds === undefined
            ? undefined
            : idleThreadDeletionRejection(command.expectedIdleRunIds, projection);
        if (deletionBlock) {
          return yield* new OrchestratorCommandRejectedError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Worker deletion blocked. ${deletionBlock}`,
          });
        }
        return yield* mapDispatchError(command)(
          planThreadDeletion({
            command,
            projection,
            attachmentIds: yield* projectionStore
              .getThreadAttachmentIds(command.threadId)
              .pipe(mapDispatchError(command)),
            now: yield* DateTime.now,
            idAllocator,
          }),
        );
      }
      case "thread.archive":
      case "thread.unarchive":
      case "thread.settle":
      case "thread.unsettle":
      case "thread.snooze":
      case "thread.unsnooze":
      case "thread.auto-settle.set":
      case "thread.pin":
      case "thread.unpin":
      case "thread.pin.reorder":
      case "thread.active.reorder":
      case "thread.mark-unread":
      case "thread.metadata.update":
      case "thread.pull-request.link":
      case "thread.pull-request.unlink":
      case "thread.pull-request-link.sync":
      case "thread.pull-request.watch":
      case "thread.pull-request.sync":
      case "thread.title.regeneration.complete":
      case "thread.runtime-mode.set":
      case "thread.interaction-mode.set":
      case "thread.model-selection.set":
      case "provider.switch":
        yield* dispatchThreadMutation(command, events, effects);
        break;
      case "thread.pull-request-watch.sync":
        yield* dispatchPullRequestWatchSync(command, events, effects);
        break;
      case "provider-session.detach":
        yield* dispatchProviderSessionDetach(command, events, effects);
        break;
      case "message.dispatch": {
        // The provider owns a native subagent's conversation, so a sent
        // message has nowhere to go. Answers to a subagent's questions never
        // target it either: adapters ask them on the top-level parent thread.
        const thread = yield* projectionStore
          .getThread(command.threadId)
          .pipe(
            Effect.mapError(
              (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
            ),
          );
        if (isProviderNativeSubagentThread(thread)) {
          return yield* new OrchestratorSubagentThreadReadOnlyError({
            commandId: command.commandId,
            threadId: command.threadId,
          });
        }
        yield* dispatchMessage(command, events, effects, startupSteer);
        yield* recordSubagentFollowup(command, events, thread).pipe(mapDispatchError(command));
        break;
      }
      case "notification.delivery.accept":
        yield* dispatchNotificationAccepted(command, events);
        break;
      case "project.worker-note.record":
        yield* dispatchProjectWorkerNote(command, events);
        break;
      case "tot.fact.record":
        yield* dispatchTotFact(command, events);
        break;
      case "prepared-run.release":
        yield* dispatchPreparedRunRelease(command, events, effects);
        break;
      case "prepared-run.progress":
        yield* dispatchPreparedRunProgress(command, events);
        break;
      case "prepared-run.fail":
        yield* dispatchPreparedRunFail(command, events);
        break;
      case "prepared-run.retry":
        yield* dispatchPreparedRunRetry(command, events);
        break;
      case "runtime-request.respond":
        yield* dispatchRuntimeRequestRespond(command, events, effects);
        break;
      case "thread.user-input.dismiss":
        yield* dispatchThreadUserInputDismiss(command, events, effects);
        break;
      case "subagent.stop":
        yield* dispatchSubagentStop(command, events, effects);
        break;
      case "run.interrupt":
        cancelUnsettledEffects = yield* dispatchRunInterrupt(command, events, effects);
        if (command.holdQueue === true) {
          yield* Ref.update(effects, (existing) => [
            ...existing,
            {
              id: `effect:${command.commandId}:delegated-tasks.stop`,
              commandId: command.commandId,
              threadId: command.threadId,
              request: {
                type: "delegated-tasks.stop",
                ...(command.reason === undefined ? {} : { reason: command.reason }),
              },
            } satisfies PendingOrchestrationEffectV2,
          ]);
        }
        break;
      case "thread.stop":
        cancelUnsettledEffects = yield* dispatchThreadStop(command, events, effects);
        break;
      case "steering.delivery-unconfirmed":
        yield* dispatchSteeringUnconfirmed(command, events);
        break;
      case "queued-message.promote-to-steer":
        yield* dispatchQueuedMessagePromoteToSteer(command, events, effects);
        break;
      // Unlike Stop, holding a queue retains buffered notifications and never interrupts a run.
      // This lets an owner revoke its coordinator grant before parking the former thread.
      case "queue.hold": {
        const projection = yield* loadProjectionForCommand(command, ["runs"], {
          runStatuses: ["queued"],
        });
        const now = yield* DateTime.now;
        const queued = projection.runs.filter(
          (run) => run.queueHeld !== true || run.restartQueueHold !== undefined,
        );
        for (const run of queued) {
          yield* emit(
            events,
            command,
          )({
            type: "run.updated",
            threadId: command.threadId,
            runId: run.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: withQueueHold(run, true),
          });
        }
        if (queued.length === 0) {
          yield* emit(
            events,
            command,
          )({
            type: "thread.metadata-updated",
            threadId: command.threadId,
            occurredAt: now,
            payload: projection.thread,
          });
        }
        break;
      }
      case "queue.resume": {
        const projection = yield* loadProjectionForCommand(
          command,
          ["runs", "turnItems", "providerSessions"],
          { turnItemTypes: ["error"] },
        );
        if (projection.thread.archivedAt !== null || projection.thread.deletedAt !== null) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Thread ${command.threadId} is not active.`,
          });
        }
        const sessionError =
          projection.providerSessions
            .filter(
              (session) => session.providerInstanceId === projection.thread.providerInstanceId,
            )
            .toSorted(
              (left, right) =>
                DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
            )[0]?.lastError ?? null;
        if (usageLimitBlockedRun(projection.runs, projection.turnItems, sessionError) !== null) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Continue the limited thread before resuming its queue.",
          });
        }
        const now = yield* DateTime.now;
        const queued = projection.runs.filter((run) => run.status === "queued");
        for (const run of queued) {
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
        if (queued.length === 0) {
          yield* emit(
            events,
            command,
          )({
            type: "thread.metadata-updated",
            threadId: command.threadId,
            occurredAt: now,
            payload: projection.thread,
          });
        }
        break;
      }
      case "queued-run.reorder":
        yield* dispatchQueuedRunReorder(command, events);
        break;
      case "queued-run.cancel":
        yield* dispatchQueuedRunCancel(command, events);
        break;
      case "queued-run.edit":
        yield* dispatchQueuedRunEdit(command, events);
        break;
      case "checkpoint.rollback":
        yield* dispatchCheckpointRollback(command, events, effects);
        break;
      case "checkpoint.rollback.fail":
        yield* dispatchCheckpointRollbackFail(command, events);
        break;
      case "thread.background-work.settle":
        yield* dispatchBackgroundWorkSettle(command, events, effects);
        break;
      case "thread.fork":
        yield* dispatchThreadFork(command, events);
        break;
      case "thread.merge_back":
        yield* dispatchThreadMergeBack(command, events);
        break;
      case "delegated_task.request":
        yield* dispatchDelegatedTaskRequest(command, events, effects);
        break;
      case "delegated_task.wake-policy":
        yield* dispatchDelegatedTaskWakePolicy(command, events);
        break;
      case "delegated_task.completion-delivery.acknowledge":
      case "delegated_task.completion-delivery.dispose":
        yield* dispatchDelegatedTaskCompletionDeliveryResolution(command, events);
        break;
      case "thread.created.record":
        yield* dispatchCreatedThreadRecord(command, events);
        break;
      case "secret_request.record":
        yield* dispatchSecretRequestRecord(command, events);
        break;
      default:
        return yield* dispatchUnsupported(command);
    }
    return {
      events: yield* Ref.get(events),
      effects: yield* Ref.get(effects),
      ...(cancelUnsettledEffects === undefined ? {} : { cancelUnsettledEffects }),
    };
  });

  const dispatchWithReceiptEffect = Effect.fn("orchestrationV2.dispatch.withReceipt")(function* (
    command: OrchestrationV2ServerCommand,
    startupSteer?: StartupSteer,
  ): Effect.fn.Return<OrchestratorV2DispatchResult, OrchestratorV2Error | StartupSteerPending> {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.thread_id": commandThreadId(command),
    });

    const targetThread = commandThreadId(command);
    const verifyOwner = (
      receipt: CommandReceiptV2,
    ): Effect.Effect<
      void,
      OrchestratorCommandIdConflictError | OrchestratorCommandRejectedError
    > => {
      if (!canReplayCommandReceipt(receipt.threadId, targetThread))
        return Effect.fail(
          new OrchestratorCommandIdConflictError({
            commandId: command.commandId,
            commandType: command.type,
            receiptThreadId: receipt.threadId,
            commandThreadId: targetThread,
          }),
        );
      if (receipt.commandType !== command.type)
        return Effect.fail(
          new OrchestratorCommandRejectedError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "This command ID was used for a different operation.",
          }),
        );
      return Effect.void;
    };
    const lookupReceipt = () =>
      commandReceipts.getByCommandId(command.commandId).pipe(mapDispatchError(command));
    const replay = (receipt: CommandReceiptV2) =>
      Effect.gen(function* () {
        yield* verifyOwner(receipt);
        if (receipt.status === "rejected") {
          return yield* new OrchestratorCommandPreviouslyRejectedError({
            commandId: command.commandId,
            commandType: command.type,
            detail: receipt.error ?? "Previously rejected.",
          });
        }
        const storedEvents = yield* eventSink
          .readByCommandId({ commandId: command.commandId })
          .pipe(
            Stream.runCollect,
            Effect.map((events): ReadonlyArray<OrchestrationV2StoredEvent> => Array.from(events)),
            mapDispatchError(command),
          );
        if (
          command.type === "queued-run.cancel" &&
          command.expectedMessageId !== undefined &&
          !storedEvents.some(
            ({ event }) =>
              event.type === "run.updated" &&
              event.payload.id === command.runId &&
              event.payload.status === "cancelled" &&
              event.payload.userMessageId === command.expectedMessageId,
          )
        ) {
          return yield* new OrchestratorCommandRejectedError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "The saved cancellation belongs to a different message.",
          });
        }
        if (command.type === "queue.resume")
          yield* mapDispatchError(command)(startNextQueuedRun(command.threadId));
        return { sequence: receipt.resultSequence, storedEvents };
      });

    const existingReceipt = yield* lookupReceipt();
    if (Option.isSome(existingReceipt)) return yield* replay(existingReceipt.value);

    // A limited sender checked these modes before dispatching; the thread's
    // user may have raised them since, and only here can they not change.
    const limit = yield* DispatchModeLimit;
    if (limit !== undefined) {
      // A fork or merge-back source is not under this lock: its dispatch
      // checks the copy it reads instead.
      const threadId = commandThreadId(command);
      const shell = yield* projectionStore
        .getThreadShell(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
      if (shell !== null) yield* refuseAboveDispatchModeLimit(command, threadId, shell);
    }

    const plan = yield* dispatchOnce(command, startupSteer).pipe(
      Effect.flatMap((planned) =>
        planned.events.length > 0 ||
        command.type === "tot.fact.record" ||
        command.type === "thread.background-work.settle" ||
        command.type === "thread.stop" ||
        command.type === "subagent.stop"
          ? Effect.succeed(planned)
          : Effect.fail(
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause: "Command produced no domain events.",
              }),
            ),
      ),
      Effect.catch((cause) =>
        Effect.gen(function* () {
          if (
            cause._tag === "OrchestratorThreadAboveModeLimitError" ||
            cause._tag === "OrchestratorProjectRecoveryDeferredError" ||
            cause._tag === "StartupSteerPending"
          )
            return yield* cause;
          const rejectedAt = yield* DateTime.now;
          const receipt = yield* eventSink
            .commitRejectedCommand({
              commandId: command.commandId,
              threadId: commandThreadId(command),
              commandType: command.type,
              rejectedAt,
              error:
                command.type === "queued-run.cancel" &&
                cause._tag === "OrchestratorCommandRejectedError" &&
                typeof cause.cause === "string"
                  ? cause.cause
                  : cause instanceof Error
                    ? cause.message
                    : String(cause),
            })
            .pipe(
              Effect.mapError(
                (receiptCause) =>
                  new OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause: receiptCause,
                  }),
              ),
            );
          yield* verifyOwner(receipt);
          if (
            // Only a durable rejection allows intake to discard its private file copies.
            (command.type === "queued-run.edit" ||
              ((command.type === "delegated_task.request" || command.type === "message.dispatch") &&
                command.creationSource === "mcp" && command.attachments?.length)) &&
            receipt.status === "rejected" &&
            cause._tag === "OrchestratorDispatchError"
          ) {
            return yield* new OrchestratorCommandRejectedError({
              commandId: cause.commandId,
              commandType: cause.commandType,
              cause: cause.cause,
            });
          }
          return yield* cause;
        }),
      ),
    );

    if (plan.events.length === 0) {
      // Keep a receipt for a no-op so its replay cannot act on later state.
      const sequence = yield* eventSink
        .latestSequence({ threadId: targetThread })
        .pipe(mapDispatchError(command));
      const inserted = yield* commandReceipts
        .insertIfAbsent({
          commandId: command.commandId,
          threadId: targetThread,
          commandType: command.type,
          acceptedAt: yield* DateTime.now,
          resultSequence: sequence,
          status: "accepted",
          error: null,
        })
        .pipe(mapDispatchError(command));
      if (inserted) return { sequence, storedEvents: [] };
      const winner = yield* lookupReceipt();
      if (Option.isSome(winner)) return yield* replay(winner.value);
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "This command ID is already reserved outside this thread.",
      });
    }
    const acceptedAt = plan.events.at(-1)?.occurredAt ?? (yield* DateTime.now);
    const committed = yield* eventSink
      .commitCommand({
        commandId: command.commandId,
        threadId: commandThreadId(command),
        commandType: command.type,
        acceptedAt,
        events: plan.events,
        effects: plan.effects,
        ...(plan.cancelUnsettledEffects === undefined
          ? {}
          : { cancelUnsettledEffects: plan.cancelUnsettledEffects }),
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

    yield* verifyOwner(committed.receipt);
    if (committed.receipt.status === "rejected") {
      return yield* new OrchestratorCommandPreviouslyRejectedError({
        commandId: command.commandId,
        commandType: command.type,
        detail: committed.receipt.error ?? "Previously rejected.",
      });
    }
    if (command.type === "queue.resume") {
      yield* mapDispatchError(command)(startNextQueuedRun(command.threadId));
    }
    if (command.type === "notification.delivery.accept") {
      yield* mapDispatchError(command)(offerDelegatedCompletionDeliveries(command.threadId));
    }
    if (command.type === "delegated_task.wake-policy") {
      yield* mapDispatchError(command)(offerDelegatedCompletionDeliveries(command.parentThreadId));
    }

    return {
      sequence: committed.receipt.resultSequence,
      storedEvents: committed.storedEvents,
    } satisfies OrchestratorV2DispatchResult;
  });

  const dispatchWithReceipt = (command: OrchestrationV2ServerCommand) =>
    Effect.gen(function* () {
      const threadId = commandThreadId(command);
      const parentThreadId =
        command.type === "message.dispatch" &&
        (command.createdBy === "user" || command.creationSource === "mcp")
          ? yield* appOwnedSubagentParentThreadId(threadId).pipe(
              Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
            )
          : undefined;
      const attempt = (startupSteer?: StartupSteer) => {
        const dispatch = threadDispatch.withLock(
          threadId,
          dispatchWithReceiptEffect(command, startupSteer),
        );
        // Follow-up intake and Stop serialize on the parent before taking the child lock.
        return parentThreadId === undefined
          ? dispatch
          : threadDispatch.withLock(parentThreadId, dispatch);
      };
      const commit = (startupSteer?: StartupSteerPending) =>
        attempt(startupSteer).pipe(Effect.catchTag("StartupSteerPending", Effect.die));
      if (
        command.type === "message.dispatch" &&
        isDirectTotSend(command) &&
        command.context?.totProjectHandoff === undefined &&
        command.context?.totVoice !== true &&
        command.manualContinuationOfRunId === undefined &&
        command.sourcePlanRef === undefined
      ) {
        // The host has retained the input. Let a just-starting native turn take it
        // without holding the lock that Stop and other thread mutations need.
        return yield* directIntake.withLock(
          threadId,
          attempt("observe").pipe(
            Effect.catchTag("StartupSteerPending", (pending) =>
              eventSink.stream({ threadId, afterSequence: pending.afterSequence }).pipe(
                Stream.filter(
                  ({ event }) =>
                    (event.type === "provider-turn.updated" &&
                      event.payload.runAttemptId === pending.attemptId &&
                      event.payload.nodeId === pending.rootNodeId &&
                      event.payload.status !== "pending") ||
                    (event.type === "run.updated" &&
                      event.payload.id === pending.runId &&
                      !isBlockingRun(event.payload)) ||
                    (event.type === "turn-item.updated" &&
                      event.payload.type === "run_interrupt_request" &&
                      event.payload.runId === pending.runId),
                ),
                Stream.take(1),
                Stream.runDrain,
                Effect.timeoutOption("2 seconds"),
                Effect.tap((boundary) =>
                  Effect.annotateCurrentSpan({ boundaryObserved: Option.isSome(boundary) }),
                ),
                Effect.withSpan("orchestrationV2.dispatch.awaitSteeringBoundary", {
                  attributes: { threadId, runId: pending.runId },
                }),
                Effect.catch((cause) =>
                  Effect.logWarning("Could not wait for native steering readiness", {
                    threadId,
                    runId: pending.runId,
                    cause,
                  }),
                ),
                Effect.andThen(commit(pending)),
              ),
            ),
          ),
        );
      }
      return yield* commit();
    });

  const handleTerminalRun = (stored: OrchestrationV2StoredEvent) =>
    Effect.gen(function* () {
      const threadId = stored.event.threadId;
      // finalize writes the parent thread and startNextQueuedRun writes this
      // thread, so each takes its own thread's lock, sequentially and never
      // nested: dispatchDelegatedTaskRequest already writes child events
      // while holding the parent lock, so nesting the parent lock inside the
      // child lock here would invert that order, and the keyed executor's
      // semaphores are neither reentrant nor deadlock-aware.
      if (stored.event.type === "run.updated") {
        yield* threadDispatch
          .withLock(
            threadId,
            finalizeDelegatedCompletionDelivery(threadId, stored.event.payload.id),
          )
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Failed to finalize the previous delegated result", {
                threadId,
                cause,
              }),
            ),
          );
      }
      // Removing a queued input did not free an executing slot.
      const queueCancellation =
        stored.event.type === "run.updated" &&
        stored.event.payload.status === "cancelled" &&
        stored.event.payload.startedAt === null &&
        stored.commandId !== null &&
        Option.exists(
          yield* commandReceipts.getByCommandId(stored.commandId),
          (receipt) => receipt.commandType === "queued-run.cancel",
        );
      if (!queueCancellation) {
        yield* threadDispatch
          .withLock(
            threadId,
            startNextQueuedRun(
              threadId,
              stored.event.type === "run.updated"
                ? {
                    endedRunId: stored.event.payload.id,
                    ...(stored.event.payload.status === "failed"
                      ? { failedRunId: stored.event.payload.id }
                      : {}),
                  }
                : undefined,
            ),
          )
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Failed to start the next queued V2 run", { threadId, cause }),
            ),
          );
      }
      const parentThreadId = yield* appOwnedSubagentParentThreadId(threadId);
      if (parentThreadId !== undefined) {
        yield* threadDispatch.withLock(parentThreadId, finalizeAppOwnedSubagent(threadId));
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to react to terminal V2 run", {
          threadId: stored.event.threadId,
          sequence: stored.sequence,
          cause,
        }),
      ),
    );

  const recoverDelegatedTasks = Effect.gen(function* () {
    yield* projectionStore.getRecoveryThreadIds("subagent-results").pipe(
      Effect.tap((threadIds) =>
        Effect.annotateCurrentSpan("recovery.subagentResultThreads", threadIds.length),
      ),
      Effect.flatMap((threadIds) =>
        Effect.forEach(
          threadIds,
          (threadId) =>
            Effect.gen(function* () {
              const thread = yield* projectionStore.getThreadShell(threadId);
              const parentThreadId = thread?.lineage.parentThreadId;
              if (parentThreadId === undefined || parentThreadId === null) return;
              yield* threadDispatch.withLock(parentThreadId, finalizeAppOwnedSubagent(threadId));
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Failed to recover terminal app-owned subagent", {
                  childThreadId: threadId,
                  cause,
                }),
              ),
            ),
          { concurrency: 8, discard: true },
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to inspect app-owned subagents during recovery", {
          cause,
        }),
      ),
    );
    yield* projectionStore.getRecoveryThreadIds("delegated-completions").pipe(
      Effect.tap((threadIds) =>
        Effect.annotateCurrentSpan("recovery.delegatedCompletionThreads", threadIds.length),
      ),
      Effect.flatMap((threadIds) =>
        Effect.forEach(
          threadIds,
          (threadId) =>
            threadDispatch
              .withLock(
                threadId,
                Effect.gen(function* () {
                  const projection = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
                    deliveryRunsOnly: true,
                  });
                  // Only the run that consumed a cohort's current delivery
                  // message can settle it. A long-lived parent keeps every
                  // past delivery run, and finalizing each of them would
                  // reload the thread once per historical delivery.
                  const openDeliveryMessageIds = new Set(
                    projection.runs.flatMap((run) =>
                      run.delegatedCompletion?.delivery == null
                        ? []
                        : [run.delegatedCompletion.delivery.messageId],
                    ),
                  );
                  const terminalDeliveryRunIds = projection.runs
                    .filter(
                      (run) =>
                        delegatedTaskTerminalStatus(run.status) !== null &&
                        openDeliveryMessageIds.has(run.userMessageId),
                    )
                    .map((run) => run.id);
                  for (const runId of terminalDeliveryRunIds) {
                    yield* finalizeDelegatedCompletionDelivery(threadId, runId);
                  }
                  const refreshed =
                    terminalDeliveryRunIds.length === 0
                      ? projection
                      : yield* projectionStore.getThreadRecords(threadId, ["runs"], {
                          deliveryRunsOnly: true,
                        });
                  for (const run of refreshed.runs) {
                    if (
                      run.delegatedCompletion?.delivery !== null &&
                      run.delegatedCompletion !== undefined
                    ) {
                      yield* offerDelegatedCompletionDelivery(threadId, run.id);
                    }
                  }
                }),
              )
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Failed to recover delegated completion delivery", {
                    threadId,
                    cause,
                  }),
                ),
              ),
          { concurrency: 8, discard: true },
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to inspect delegated completion delivery during recovery", {
          cause,
        }),
      ),
    );
  });

  const delegatedTaskResultPending = (childThreadId: ThreadId, taskId?: NodeId) =>
    Effect.gen(function* () {
      const child = yield* projectionStore.getThreadRecords(
        childThreadId,
        ["runs", "messages", "subagents", "providerThreads", "providerTurns", "attempts"],
        { messageRoles: ["user"] },
      );
      if (taskId !== undefined) {
        const runs = child.runs.filter((run) => run.delegatedTaskId === taskId);
        const run = runs.toSorted((a, b) => b.ordinal - a.ordinal)[0];
        if (run === undefined || delegatedTaskTerminalStatus(run.status) === null) return true;
        return yield* childAwaitsRestartContinuation(runs, run);
      }
      const progress = delegatedTaskProgress(child);
      if (progress.state !== "result_available") return true;
      if (progress.resultRun === undefined) return false;
      return yield* childAwaitsRestartContinuation(child.runs, progress.resultRun);
    }).pipe(
      Effect.mapError(
        (cause) => new OrchestratorProjectionError({ threadId: childThreadId, cause }),
      ),
    );

  const recoverDelegatedTask = (threadId: ThreadId, sourceRunId: RunId) =>
    Effect.gen(function* () {
      const parentThreadId = yield* appOwnedSubagentParentThreadId(threadId);
      if (parentThreadId === undefined) return;
      yield* threadDispatch.withLock(
        parentThreadId,
        finalizeAppOwnedSubagent(threadId, { settledContinuationOf: sourceRunId }),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to recover delegated task after restart", {
          childThreadId: threadId,
          cause,
        }),
      ),
    );

  return {
    ...deps,
    finalizeAppOwnedSubagent,
    dispatchUnsupported,
    dispatchOnce,
    dispatchWithReceiptEffect,
    dispatchWithReceipt,
    handleTerminalRun,
    recoverDelegatedTasks,
    delegatedTaskResultPending,
    recoverDelegatedTask,
  };
}

export type OrchestratorDispatch = ReturnType<typeof createOrchestratorDispatch>;
