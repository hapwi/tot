import type {
  OrchestrationV2SearchThreadInput,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2ThreadHistoryPage,
} from "@t3tools/contracts";
import type { NativeAttemptReceipts } from "@t3tools/contracts";
import {
  CommandId,
  type NodeId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadShellSnapshot,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ProjectStore from "./ProjectStore.ts";
import { CheckpointServiceV2 } from "./CheckpointService.ts";
import { CommandPolicyV2 } from "./CommandPolicy.ts";
import { CommandReceiptStoreV2 } from "./CommandReceiptStore.ts";
import { ContextHandoffServiceV2 } from "./ContextHandoffService.ts";
import { EventSinkV2 } from "./EventSink.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import {
  ProjectionStoreV2,
  type ProjectionRecordField,
  type ProjectionTimelinePage,
  type ProjectionTimelinePageOptions,
  type ProjectionRecordFilter,
  type ProjectionRecords,
  type ProjectionCheckpointContext,
  type ShellSnapshotOptions,
} from "./ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "./ProviderAdapterRegistry.ts";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";
import { ProviderSwitchServiceV2 } from "./ProviderSwitchService.ts";
import { RuntimePolicyV2 } from "./RuntimePolicy.ts";
import { ThreadForkServiceV2 } from "./ThreadForkService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { createOrchestratorDelegatedCompletion } from "./OrchestratorDelegatedCompletion.ts";
import {
  createOrchestratorDispatch,
  type OrchestratorV2DispatchResult,
} from "./OrchestratorDispatch.ts";
import { createOrchestratorEvents } from "./OrchestratorEvents.ts";
import { createOrchestratorMessageDispatch } from "./OrchestratorMessageDispatch.ts";
import { createOrchestratorQueue } from "./OrchestratorQueuedRuns.ts";
import { createOrchestratorRunControl } from "./OrchestratorRunControl.ts";
import { createOrchestratorRuntimeRecords } from "./OrchestratorRuntimeRecords.ts";
import { createOrchestratorThreadCommands } from "./OrchestratorThreadCommands.ts";
import {
  OrchestratorDomainEventStreamError,
  OrchestratorProjectionError,
  OrchestratorV2Error,
} from "./OrchestratorErrors.ts";

export {
  canReplayCommandReceipt,
  OrchestratorCommandIdConflictError,
  OrchestratorCommandPreviouslyRejectedError,
  OrchestratorCommandRejectedError,
  OrchestratorDispatchError,
  OrchestratorDomainEventStreamError,
  OrchestratorProjectRecoveryDeferredError,
  OrchestratorProjectionError,
  OrchestratorProviderAdapterError,
  OrchestratorSubagentThreadReadOnlyError,
  OrchestratorThreadAboveModeLimitError,
  OrchestratorV2Error,
} from "./OrchestratorErrors.ts";
export { appendContextHandoffId, shouldPrepareLegacyImportHandoff } from "./OrchestratorModel.ts";

export type { OrchestratorV2DispatchResult } from "./OrchestratorDispatch.ts";

export interface OrchestratorV2Shape {
  readonly resumeQueuedRuns: Effect.Effect<number, OrchestratorV2Error>;
  readonly recoverDelegatedTasks: Effect.Effect<void>;
  readonly recoverDelegatedTask: (threadId: ThreadId, sourceRunId: RunId) => Effect.Effect<void>;
  readonly delegatedTaskResultPending: (
    childThreadId: ThreadId,
    taskId?: NodeId,
  ) => Effect.Effect<boolean, OrchestratorProjectionError>;
  readonly restartContinuationPending: (run: OrchestrationV2Run) => Effect.Effect<boolean>;
  /**
   * A declined one records no thread event, so a waiter needs this to wake.
   */
  readonly awaitRestartContinuation: (run: OrchestrationV2Run) => Effect.Effect<void>;
  readonly dispatch: (
    command: OrchestrationV2ServerCommand,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
  readonly searchThreadStream: (
    input: OrchestrationV2SearchThreadInput,
  ) => Stream.Stream<OrchestrationV2SearchThreadResult, OrchestratorV2Error>;
  readonly searchThread: (
    input: OrchestrationV2SearchThreadInput,
  ) => Effect.Effect<OrchestrationV2SearchThreadResult, OrchestratorV2Error>;
  readonly getThreadHistoryPage: (
    threadId: ThreadId,
    cursor: string,
    throughEntryId?: string,
    conversationOnly?: boolean,
  ) => Effect.Effect<OrchestrationV2ThreadHistoryPage, OrchestratorV2Error>;
  readonly getTimelinePage: (
    threadId: ThreadId,
    options: ProjectionTimelinePageOptions,
  ) => Effect.Effect<ProjectionTimelinePage, OrchestratorProjectionError>;
  readonly getMessageCount: (threadId: ThreadId) => Effect.Effect<number, OrchestratorV2Error>;
  readonly getRunCount: (threadId: ThreadId) => Effect.Effect<number, OrchestratorV2Error>;
  readonly getNativeAttemptObservations: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<Pick<NativeAttemptReceipts, "total" | "items">, OrchestratorProjectionError>;
  readonly getTurnItem: (input: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) => Effect.Effect<OrchestrationV2TurnItem | null, OrchestratorV2Error>;
  readonly getThreadRecords: <K extends ProjectionRecordField>(
    threadId: ThreadId,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) => Effect.Effect<ProjectionRecords<K>, OrchestratorV2Error>;
  readonly getThreadProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadProjection, OrchestratorV2Error>;
  readonly getCheckpointContext: (
    threadId: ThreadId,
  ) => Effect.Effect<ProjectionCheckpointContext, OrchestratorV2Error>;
  readonly getThreadSnapshot: (threadId: ThreadId) => Effect.Effect<
    {
      readonly schemaVersion: number;
      readonly snapshotSequence: number;
      readonly projection: OrchestrationV2ThreadProjection;
    },
    OrchestratorV2Error
  >;
  readonly getThreadSnapshotWindow: (
    threadId: ThreadId,
    options: Parameters<ProjectionStoreV2["Service"]["getThreadSnapshotWindow"]>[1],
  ) => Effect.Effect<
    {
      readonly schemaVersion: number;
      readonly snapshotSequence: number;
      readonly projection: OrchestrationV2ThreadProjection;
    },
    OrchestratorV2Error
  >;
  readonly getShellSnapshot: (
    options?: ShellSnapshotOptions,
  ) => Effect.Effect<OrchestrationV2ThreadShellSnapshot, OrchestratorV2Error>;
  readonly readShellSnapshot: (
    options?: ShellSnapshotOptions,
  ) => Effect.Effect<
    Effect.Effect<OrchestrationV2ThreadShellSnapshot, OrchestratorV2Error>,
    OrchestratorV2Error
  >;
  readonly getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadShell | null, OrchestratorV2Error>;
  readonly getThreadEventSequence: (
    threadId: ThreadId,
  ) => Effect.Effect<number, OrchestratorV2Error>;
  readonly streamStoredEvents: Stream.Stream<OrchestrationV2StoredEvent, OrchestratorV2Error>;
  readonly streamStoredEventsFrom: (input?: {
    readonly threadId?: ThreadId;
    readonly afterSequence?: number;
    readonly eventType?: OrchestrationV2DomainEvent["type"];
  }) => Stream.Stream<OrchestrationV2StoredEvent, OrchestratorV2Error>;
  readonly streamDomainEvents: Stream.Stream<OrchestrationV2DomainEvent, OrchestratorV2Error>;
}

export class OrchestratorV2 extends Context.Service<OrchestratorV2, OrchestratorV2Shape>()(
  "t3/orchestration-v2/Orchestrator/OrchestratorV2",
) {}

const makeOrchestrator = Effect.fn("orchestrationV2.Orchestrator.layer")(function* () {
  const checkpointService = yield* CheckpointServiceV2;
  const commandPolicy = yield* CommandPolicyV2;
  const contextHandoffService = yield* ContextHandoffServiceV2;
  const eventSink = yield* EventSinkV2;
  const commandReceipts = yield* CommandReceiptStoreV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const projectionStore = yield* ProjectionStoreV2;
  const effectOutbox = yield* EffectOutbox.EffectOutboxV2;

  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const providerAdapters = yield* ProviderAdapterRegistryV2;
  const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
  const providerSessions = yield* ProviderSessionManagerV2;
  const providerSwitchService = yield* ProviderSwitchServiceV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const runtimePolicy = yield* RuntimePolicyV2;
  const threadForkService = yield* ThreadForkServiceV2;
  const threadDispatch = yield* ThreadCommandExecutor.ThreadCommandExecutor;

  const orchestratorEvents = createOrchestratorEvents({
    checkpointService,
    commandPolicy,
    contextHandoffService,
    eventSink,
    commandReceipts,
    idAllocator,
    projects,
    projectionStore,
    effectOutbox,
    fileSystem,
    path,
    providerAdapters,
    continuationRequests,
    providerSessions,
    providerSwitchService,
    serverSettings,
    runtimePolicy,
    threadForkService,
    threadDispatch,
  });
  const orchestratorQueue = createOrchestratorQueue(orchestratorEvents);
  const delegatedCompletion = createOrchestratorDelegatedCompletion(orchestratorQueue);
  const runControl = createOrchestratorRunControl(delegatedCompletion);
  const messageDispatch = createOrchestratorMessageDispatch(runControl);
  const runtimeRecords = createOrchestratorRuntimeRecords(messageDispatch);
  const threadCommands = createOrchestratorThreadCommands(runtimeRecords);
  const orchestratorDispatch = createOrchestratorDispatch(threadCommands);
  const {
    awaitsRestartContinuation,
    delegatedTaskResultPending,
    dispatchWithReceipt,
    dispatchWithReceiptEffect,
    handleTerminalRun,
    recoverDelegatedTask,
    recoverDelegatedTasks,
    resumeQueuedRuns,
  } = orchestratorDispatch;

  // Historical terminal events are already represented by the projections
  // below. Replaying the full event table on every server start delays live
  // queue promotion in proportion to the lifetime size of the database.
  const terminalEventsAfterSequence = yield* eventSink.latestSequence().pipe(Effect.orDie);
  // Queue promotion can wait on a provider or a thread lock. Subscribe to run
  // updates before buffering so that wait never retains unrelated tool bodies.
  yield* eventSink
    .stream({ afterSequence: terminalEventsAfterSequence, eventType: "run.updated" })
    .pipe(
      Stream.filter(
        (stored) =>
          stored.event.type === "run.updated" &&
          !stored.event.payload.promotedToRunId &&
          !String(stored.commandId).startsWith("command:runtime-reconcile:") &&
          (stored.event.payload.status === "completed" ||
            stored.event.payload.status === "interrupted" ||
            stored.event.payload.status === "failed" ||
            stored.event.payload.status === "cancelled" ||
            stored.event.payload.status === "rolled_back"),
      ),
      Stream.runForEach(handleTerminalRun),
      Effect.forkDetach,
    );

  // Adapted from T3 Code's deferred steering (MIT, see backend/LICENSE).
  // A running turn can race the original submission. Read and promote under
  // the same thread lock so the committed queue is observed in input order.
  yield* eventSink
    .stream({ afterSequence: terminalEventsAfterSequence, eventType: "provider-turn.updated" })
    .pipe(
      Stream.filter(({ event }) =>
        event.type === "provider-turn.updated" && event.payload.status === "running" &&
        event.payload.runAttemptId !== null,
      ),
      Stream.changesWith((a, b) =>
        a.event.type === "provider-turn.updated" && b.event.type === "provider-turn.updated" &&
        a.event.payload.id === b.event.payload.id &&
        a.event.payload.runAttemptId === b.event.payload.runAttemptId,
      ),
      Stream.runForEach(({ event, sequence }) =>
        threadDispatch.withLock(event.threadId, Effect.gen(function* () {
          if (event.type !== "provider-turn.updated") return;
          const { threadId, payload: turn } = event;
          const { runs } = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
            runStatuses: ["queued", "running"],
          });
          const target = runs.find((run) =>
            run.status === "running" && run.activeAttemptId === turn.runAttemptId &&
            run.rootNodeId === turn.nodeId,
          );
          if (!target) return;
          const pending = runs
            .filter((run) =>
              run.status === "queued" && run.steerWhenReady?.runId === target.id &&
              run.steerWhenReady.attemptId === turn.runAttemptId,
            )
            .sort((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal));
          for (const run of pending) {
            yield* dispatchWithReceiptEffect({
              type: "queued-message.promote-to-steer",
              commandId: CommandId.make(`command:deferred-steer:${run.id}:${turn.runAttemptId}`),
              threadId,
              queuedRunId: run.id,
              targetRunId: target.id,
              expectedMessageId: run.userMessageId,
            });
          }
        })).pipe(
          Effect.catchCause(() =>
            Effect.logDebug("Startup follow-up left to normal queue delivery", { sequence }),
          ),
        ),
      ),
      Effect.forkDetach,
    );

  // Reuse the normal guarded promotion path. If the provider has moved on,
  // the durable queue will deliver the message at the next turn instead.
  yield* eventSink
    .stream({ afterSequence: terminalEventsAfterSequence, eventType: "turn-item.updated" })
    .pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "turn-item.updated" &&
          event.payload.type === "compaction" &&
          event.payload.status === "completed",
      ),
      Stream.runForEach(({ event, sequence }) =>
        Effect.gen(function* () {
          if (event.type !== "turn-item.updated" || event.payload.runId === null) return;
          const { threadId, payload } = event;
          // Wait for any dispatch that observed the running compaction to commit.
          const { runs } = yield* threadDispatch.withLock(
            threadId,
            projectionStore.getThreadRecords(threadId, ["runs"], { runStatuses: ["queued"] }),
          );
          const queue = runs
            .filter((run) => run.status === "queued")
            .sort((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal));
          for (const run of queue) {
            if (run.queueHeld || run.steerAfterCompaction !== payload.id) break;
            yield* dispatchWithReceipt({
              type: "queued-message.promote-to-steer",
              threadId,
              commandId: CommandId.make(`command:after-compaction:${sequence}:${run.ordinal}`),
              queuedRunId: run.id,
              targetRunId: event.payload.runId,
              expectedMessageId: run.userMessageId,
            });
          }
        }).pipe(
          Effect.catchCause(() =>
            Effect.logDebug("Compaction follow-up left to normal queue delivery", { sequence }),
          ),
        ),
      ),
      Effect.forkDetach,
    );

  const shellProjectionError = (cause: unknown) =>
    new OrchestratorProjectionError({ threadId: ThreadId.make("thread:shell"), cause });

  return OrchestratorV2.of({
    resumeQueuedRuns,
    recoverDelegatedTasks,
    recoverDelegatedTask,
    delegatedTaskResultPending,
    restartContinuationPending: (run) =>
      awaitsRestartContinuation(run).pipe(Effect.orElseSucceed(() => false)),
    awaitRestartContinuation: (run) =>
      effectOutbox.awaitSettled(`effect:restart-continuation:${run.id}`).pipe(Effect.ignore),
    dispatch: dispatchWithReceipt,
    searchThreadStream: (input) =>
      projectionStore
        .searchThreadStream(input)
        .pipe(
          Stream.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: input.threadId, cause }),
          ),
        ),
    searchThread: (input) =>
      projectionStore
        .searchThread(input)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: input.threadId, cause }),
          ),
        ),
    getThreadHistoryPage: (threadId, cursor, throughEntryId, conversationOnly) =>
      projectionStore
        .getThreadHistoryPage(threadId, cursor, throughEntryId, conversationOnly)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getTimelinePage: (threadId, options) =>
      projectionStore
        .getTimelinePage(threadId, options)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getMessageCount: (threadId) =>
      projectionStore
        .getMessageCount(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getRunCount: (threadId) =>
      projectionStore
        .getRunCount(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getNativeAttemptObservations: (threadId, runId) =>
      projectionStore
        .getNativeAttemptObservations(threadId, runId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getTurnItem: (input) =>
      projectionStore
        .getTurnItem(input)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: input.threadId, cause }),
          ),
        ),
    getThreadRecords: (threadId, fields, filter) =>
      projectionStore
        .getThreadRecords(threadId, fields, filter)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getThreadProjection: (threadId) =>
      projectionStore
        .getThreadProjection(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getCheckpointContext: (threadId) =>
      projectionStore
        .getCheckpointContext(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getThreadSnapshot: (threadId) =>
      projectionStore
        .getThreadSnapshot(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getThreadSnapshotWindow: (threadId, options) =>
      projectionStore
        .getThreadSnapshotWindow(threadId, options)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getShellSnapshot: (options) =>
      projectionStore.getShellSnapshot(options).pipe(Effect.mapError(shellProjectionError)),
    readShellSnapshot: (options) =>
      projectionStore
        .readShellSnapshot(options)
        .pipe(
          Effect.mapError(shellProjectionError),
          Effect.map(Effect.mapError(shellProjectionError)),
        ),
    getThreadShell: (threadId) =>
      projectionStore
        .getThreadShell(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getThreadEventSequence: (threadId) =>
      eventSink
        .latestSequence({ threadId })
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    streamStoredEvents: eventSink.stream().pipe(
      Stream.mapError(
        (cause) =>
          new OrchestratorDomainEventStreamError({
            cause,
          }),
      ),
    ),
    streamStoredEventsFrom: (input) =>
      eventSink.stream({ ...input, bounded: true }).pipe(
        Stream.mapError(
          (cause) =>
            new OrchestratorDomainEventStreamError({
              cause,
            }),
        ),
      ),
    // Live tail only. eventSink.stream() with no cursor replays the whole
    // store from genesis first; domain-event subscribers (the awareness relay)
    // react to new activity, and startup replay made them grind through the
    // entire event history doing per-event work after every boot.
    streamDomainEvents: Stream.unwrap(
      eventSink
        .latestSequence()
        .pipe(Effect.map((latest) => eventSink.stream({ afterSequence: latest }))),
    ).pipe(
      Stream.map((stored) => stored.event),
      Stream.mapError(
        (cause) =>
          new OrchestratorDomainEventStreamError({
            cause,
          }),
      ),
    ),
  });
});

export const layer: Layer.Layer<
  OrchestratorV2,
  never,
  | CheckpointServiceV2
  | FileSystem.FileSystem
  | Path.Path
  | CommandPolicyV2
  | CommandReceiptStoreV2
  | ContextHandoffServiceV2
  | EffectOutbox.EffectOutboxV2
  | EventSinkV2
  | IdAllocator.IdAllocatorV2
  | ProjectStore.ProjectStoreV2
  | ProviderAdapterRegistryV2
  | ProviderSessionManagerV2
  | ProviderSwitchServiceV2
  | ProjectionStoreV2
  | RuntimePolicyV2
  | ServerSettings.ServerSettingsService
  | ThreadForkServiceV2
> = Layer.effect(OrchestratorV2, makeOrchestrator()).pipe(
  Layer.provide(ThreadCommandExecutor.layer),
);
