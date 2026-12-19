import {
  isAsyncUserQuestion,
  isProjectWorkerThread,
  isSupersededWorkerQuestion,
} from "@t3tools/shared/projectWorkerQuestion";
import { verifyTotFactProof } from "../totFact.ts";
import { HTML_RENDER_TOOL_NAME, readHtmlRenderReference } from "@t3tools/shared/htmlRender";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import {
  MessageId,
  OrchestrationMessageContext,
  OrchestrationV2Command,
  type OrchestrationV2InternalCommand,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type { PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import type { OrchestratorMessageDispatch } from "./OrchestratorMessageDispatch.ts";
import {
  hasLiveRun,
  isTerminalDelegatedTaskStatus,
  nextCompletionTaskIds,
  providerTurnForRun,
} from "./OrchestratorModel.ts";
import { OrchestratorDispatchError, OrchestratorProjectionError } from "./OrchestratorErrors.ts";

export function createOrchestratorRuntimeRecords(deps: OrchestratorMessageDispatch) {
  const {
    dispatchMessage,
    emit,
    getProjectionWithPendingEvents,
    idAllocator,
    mapDelegatedCompletionError,
    mapDispatchError,
    nextTurnItemOrdinal,
    projectionStore,
    providerSessions,
  } = deps;

  const dispatchCreatedThreadRecord = Effect.fn("orchestrationV2.dispatch.createdThreadRecord")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "thread.created.record" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const parentProjection = yield* projectionStore
        .getThreadRecords(
          command.parentThreadId,
          ["runs", "nodes", "turnItems", "attempts", "providerTurns"],
          { turnItemTypes: [], messageRoles: ["user"] },
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProjectionError({
                threadId: command.parentThreadId,
                cause,
              }),
          ),
        );
      const targetProjection = yield* projectionStore
        .getThreadRecords(
          command.targetThreadId,
          ["runs", "nodes", "turnItems", "attempts", "providerTurns"],
          { turnItemTypes: [], messageRoles: ["user"] },
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProjectionError({
                threadId: command.targetThreadId,
                cause,
              }),
          ),
        );
      const parentRun = parentProjection.runs.find(
        (candidate) => candidate.id === command.parentRunId,
      );
      const parentNode = parentProjection.nodes.find(
        (candidate) => candidate.id === command.parentNodeId,
      );
      if (
        parentRun === undefined ||
        parentNode === undefined ||
        parentNode.runId !== command.parentRunId ||
        parentRun.rootNodeId !== command.parentNodeId
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Parent node ${command.parentNodeId} is not the root of run ${command.parentRunId}.`,
        });
      }
      if (parentProjection.thread.projectId !== targetProjection.thread.projectId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Target thread ${command.targetThreadId} belongs to another project.`,
        });
      }
      if (
        command.targetRunId !== null &&
        !targetProjection.runs.some((candidate) => candidate.id === command.targetRunId)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Target run ${command.targetRunId} does not belong to thread ${command.targetThreadId}.`,
        });
      }

      const now = yield* DateTime.now;
      const parentProviderTurn = providerTurnForRun(parentProjection, parentRun);
      const turnItem: OrchestrationV2TurnItem = {
        id: idAllocator.derive.createdThreadTurnItem({ commandId: command.commandId }),
        threadId: command.parentThreadId,
        runId: command.parentRunId,
        nodeId: command.parentNodeId,
        providerThreadId: parentRun.providerThreadId,
        providerTurnId: parentProviderTurn?.id ?? null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal(parentProjection),
        status: "completed",
        title: targetProjection.thread.title,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "thread_created",
        targetThreadId: command.targetThreadId,
        targetRunId: command.targetRunId,
        targetProviderInstanceId: targetProjection.thread.modelSelection.instanceId,
        targetModel: targetProjection.thread.modelSelection.model,
      };

      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.parentThreadId,
        runId: command.parentRunId,
        nodeId: command.parentNodeId,
        providerInstanceId: parentRun.providerInstanceId,
        occurredAt: now,
        payload: turnItem,
      });
    },
  );

  const dispatchSecretRequestRecord = Effect.fn("orchestrationV2.dispatch.secretRequestRecord")(
    function* (
      command: Extract<OrchestrationV2InternalCommand, { readonly type: "secret_request.record" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const projection = yield* projectionStore
        .getThreadRecords(
          command.threadId,
          ["runs", "nodes", "turnItems", "attempts", "providerTurns"],
          { turnItemTypes: ["secret_request"], messageRoles: [] },
        )
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const run = projection.runs.find((candidate) => candidate.id === command.runId);
      if (run === undefined || run.rootNodeId !== command.nodeId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Node ${command.nodeId} is not the root of run ${command.runId}.`,
        });
      }
      const existing = projection.turnItems.find((item) => item.id === command.turnItemId);
      if (existing !== undefined && existing.type !== "secret_request") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Turn item ${command.turnItemId} is not a secret request.`,
        });
      }
      if (existing !== undefined && existing.runId !== command.runId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Secret request ${command.turnItemId} belongs to another run.`,
        });
      }
      const now = yield* DateTime.now;
      const unchanged =
        existing !== undefined &&
        (existing.secretStatus !== "pending" || command.secretStatus === "pending");
      const pending = command.secretStatus === "pending";
      const turnItem: OrchestrationV2TurnItem = unchanged
        ? existing
        : {
            id: command.turnItemId,
            threadId: command.threadId,
            runId: command.runId,
            nodeId: command.nodeId,
            providerThreadId: run.providerThreadId,
            providerTurnId: providerTurnForRun(projection, run)?.id ?? null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: existing?.ordinal ?? (yield* nextTurnItemOrdinal(projection)),
            status: pending
              ? "waiting"
              : command.secretStatus === "saved"
                ? "completed"
                : "cancelled",
            title: command.label,
            startedAt: existing?.startedAt ?? now,
            completedAt: pending ? null : now,
            updatedAt: now,
            type: "secret_request",
            label: command.label,
            reason: command.reason,
            ...(command.placeholder === undefined ? {} : { placeholder: command.placeholder }),
            secretStatus: command.secretStatus,
          };
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: command.runId,
        nodeId: command.nodeId,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: turnItem,
      });
    },
  );

  const dispatchRuntimeRequestRespond = (
    command: Extract<OrchestrationV2Command, { readonly type: "runtime-request.respond" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const context = yield* projectionStore
        .getRuntimeResponseContext(command.threadId, command.requestId)
        .pipe(
          Effect.mapError(() => new OrchestratorProjectionError({ threadId: command.threadId })),
        );
      const runtimeRequest = context.request;
      if (runtimeRequest === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Runtime request ${command.requestId} was not found.`,
        });
      }
      if (runtimeRequest.status !== "pending") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Runtime request ${command.requestId} is ${runtimeRequest.status}.`,
        });
      }
      if (command.answers !== undefined && isAsyncUserQuestion(runtimeRequest)) {
        const ownerRunId = context.node?.runId ?? context.item?.runId;
        if (ownerRunId != null) {
          const { thread, runs } = yield* projectionStore
            .getThreadRecords(command.threadId, ["runs"])
            .pipe(mapDispatchError(command));
          if (
            isProjectWorkerThread(thread) &&
            isSupersededWorkerQuestion(runtimeRequest, runs, latestExecutedRun(runs), ownerRunId)
          )
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause: "The question belongs to a previous worker run.",
            });
        }
      }
      if (runtimeRequest.responseCapability.type === "not_resumable") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: runtimeRequest.responseCapability.reason,
        });
      }
      const providerSessionId =
        runtimeRequest.responseCapability.type === "live"
          ? runtimeRequest.responseCapability.providerSessionId
          : null;
      const providerSession = context.session;
      if (providerSessionId !== null && providerSession === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Provider session ${providerSessionId} was not found.`,
        });
      }

      const now = yield* DateTime.now;
      const resolvedRequest = {
        ...runtimeRequest,
        status: "resolved" as const,
        resolvedAt: now,
        ...(command.decision === undefined ? {} : { decision: command.decision }),
        ...(command.answers === undefined ? {} : { answers: command.answers }),
      };
      const emitEvent = emit(events, command);
      const requestNode = context.node;
      const resolvedNodeStatus =
        command.decision === "decline" || command.decision === "cancel"
          ? ("cancelled" as const)
          : ("completed" as const);
      yield* emitEvent({
        type: "runtime-request.updated",
        threadId: command.threadId,
        ...(requestNode?.runId == null ? {} : { runId: requestNode.runId }),
        nodeId: runtimeRequest.nodeId,
        ...(providerSession === undefined
          ? {}
          : {
              driver: providerSession.driver,
              providerInstanceId: providerSession.providerInstanceId,
            }),
        occurredAt: now,
        payload: resolvedRequest,
      });
      if (requestNode !== undefined) {
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          ...(requestNode.runId === null ? {} : { runId: requestNode.runId }),
          nodeId: requestNode.id,
          ...(providerSession === undefined
            ? {}
            : {
                driver: providerSession.driver,
                providerInstanceId: providerSession.providerInstanceId,
              }),
          occurredAt: now,
          payload: {
            ...requestNode,
            status: resolvedNodeStatus,
            completedAt: now,
          },
        });
      }

      const approvalTurnItem = context.item;
      if (approvalTurnItem !== undefined) {
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          ...(approvalTurnItem.runId === null ? {} : { runId: approvalTurnItem.runId }),
          ...(approvalTurnItem.nodeId === null ? {} : { nodeId: approvalTurnItem.nodeId }),
          ...(providerSession === undefined
            ? {}
            : {
                driver: providerSession.driver,
                providerInstanceId: providerSession.providerInstanceId,
              }),
          occurredAt: now,
          payload: {
            ...approvalTurnItem,
            ...(approvalTurnItem.type === "user_input_request" && command.answers !== undefined
              ? {
                  questionAnswer: {
                    requestId: command.requestId,
                    answers: command.answers ?? {},
                    attachmentsByQuestionId: command.attachmentsByQuestionId ?? {},
                    questionTextById: Object.fromEntries(
                      approvalTurnItem.questions.map((question) => [
                        question.id,
                        question.question,
                      ]),
                    ),
                  },
                }
              : {}),
            status: resolvedNodeStatus,
            completedAt: now,
            updatedAt: now,
          },
        });
      }
      if (runtimeRequest.responseCapability.type === "message") {
        if (resolvedNodeStatus === "cancelled") return;
        if (approvalTurnItem?.type !== "user_input_request") {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "The question for this request was not found.",
          });
        }
        const replies: string[] = [];
        for (const question of approvalTurnItem.questions) {
          const answer = command.answers?.[question.id];
          if (typeof answer !== "string" || answer.trim().length === 0) {
            if (question.required === false) continue;
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause: "Answer each question before sending.",
            });
          }
          replies.push(`${question.question}\n${answer.trim()}`);
        }
        if (replies.length === 0) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Enter an answer before sending.",
          });
        }
        let dispatchMode: Extract<
          OrchestrationV2Command,
          { type: "message.dispatch" }
        >["dispatchMode"] = {
          type: "queue_after_active",
        };
        const {
          run: activeRun,
          providerThread: activeProviderThread,
          providerTurn: activeProviderTurn,
        } = yield* projectionStore
          .getRunningTurnContext(command.threadId)
          .pipe(mapDispatchError(command));
        if (activeRun && activeProviderTurn && activeProviderThread?.providerSessionId) {
          const activeSession = yield* providerSessions
            .get(activeProviderThread.providerSessionId)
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
          if (
            Option.isSome(activeSession) &&
            activeSession.value.providerSession.capabilities.turns.supportsActiveSteering
          ) {
            dispatchMode = { type: "steer_active", targetRunId: activeRun.id };
          }
        }
        return yield* dispatchMessage(
          {
            type: "message.dispatch",
            commandId: command.commandId,
            threadId: command.threadId,
            messageId: MessageId.make(`async-answer:${command.requestId}`),
            text: replies.join("\n\n"),
            attachments: [],
            createdBy: "user",
            creationSource: "server",
            dispatchMode,
          },
          events,
          effects,
        );
      }
      if (providerSessionId === null) return;
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:runtime-request.respond:${command.requestId}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "runtime-request.respond",
            providerSessionId,
            requestId: command.requestId,
            ...(command.decision === undefined ? {} : { decision: command.decision }),
            ...(command.answers === undefined ? {} : { answers: command.answers }),
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    });

  const dispatchThreadUserInputDismiss = (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.user-input.dismiss" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const request = yield* projectionStore
        .getRuntimeRequest(command.threadId, command.requestId)
        .pipe(
          Effect.mapError(() => new OrchestratorProjectionError({ threadId: command.threadId })),
        );
      if (request === undefined || request.status !== "pending") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "This question has already been answered.",
        });
      }
      if (request.kind !== "user_input" || request.responseCapability.type !== "message") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "This question needs an answer. Answer it or stop the turn.",
        });
      }
      yield* dispatchRuntimeRequestRespond(
        {
          type: "runtime-request.respond",
          commandId: command.commandId,
          threadId: command.threadId,
          requestId: command.requestId,
          decision: "cancel",
        },
        events,
        effects,
      );
    });

  const dispatchSteeringUnconfirmed = Effect.fnUntraced(function* (
    command: Extract<OrchestrationV2InternalCommand, { type: "steering.delivery-unconfirmed" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* projectionStore
      .getThreadRecords(command.threadId, ["messages", "runs", "turnItems"], {
        messageIds: [command.messageId],
        turnItemTypes: ["user_message"],
        sinceLastCompaction: { keepRunIds: [], keepMessageId: command.messageId },
      })
      .pipe(mapDispatchError(command));
    const item = projection.turnItems.find(
      (candidate) =>
        candidate.type === "user_message" &&
        candidate.messageId === command.messageId &&
        (candidate.inputIntent === "steer" || candidate.inputIntent === "promoted_queued_to_steer"),
    );
    const now = yield* DateTime.now;
    if (item === undefined || item.runId === null || item.nodeId === null) {
      yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        occurredAt: now,
        payload: projection.thread,
      });
      return;
    }
    yield* emit(
      events,
      command,
    )({
      type: "turn-item.updated",
      threadId: command.threadId,
      runId: item.runId,
      nodeId: item.nodeId,
      occurredAt: now,
      payload: {
        threadId: command.threadId,
        runId: item.runId,
        nodeId: item.nodeId,
        providerThreadId: item.providerThreadId ?? null,
        providerTurnId: item.providerTurnId ?? null,
        nativeItemRef: null,
        id: TurnItemId.make(`turn-item:steering-unconfirmed:${item.id}`),
        ordinal: yield* nextTurnItemOrdinal(projection),
        parentItemId: item.id,
        title: "Steering not confirmed",
        type: "system_notice",
        status: "completed",
        message:
          "Tot could not confirm delivery of this follow-up. The original message is retained and was not resent.",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      },
    });
  });

  const dispatchProjectWorkerNote = Effect.fn("orchestrationV2.projectWorkerNote")(function* (
    command: Extract<OrchestrationV2ServerCommand, { type: "project.worker-note.record" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const { thread, subagents } = yield* projectionStore
      .getThreadRecords(command.threadId, ["subagents"], {
        subagentIds: [command.taskId],
      })
      .pipe(mapDispatchError(command));
    const assignment = subagents.find(
      (task) =>
        task.id === command.taskId &&
        task.origin === "app_owned" &&
        task.threadId === command.threadId &&
        task.childThreadId === command.senderThreadId &&
        task.completionDelivery?.state !== "disposed" &&
        (task.status === "pending" || task.status === "running" || task.status === "waiting"),
    );
    if (
      !thread.id.startsWith("tot-project-bot:") ||
      thread.archivedAt ||
      thread.deletedAt ||
      !assignment
    )
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "A project note needs the worker's active assignment.",
      });
    const now = yield* DateTime.now;
    const event = emit(events, command);
    const title = command.display ? "Worker progress" : "Worker note";
    const message = {
      id: command.messageId,
      threadId: command.threadId,
      runId: null,
      nodeId: null,
      createdBy: "agent",
      creationSource: "server",
      senderThreadId: command.senderThreadId,
      role: "user",
      text: command.text,
      attachments: [],
      streaming: false,
      createdAt: now,
      updatedAt: now,
      notification: {
        source: {
          kind: "delegated_task",
          taskIds: [command.taskId],
          childThreadId: command.senderThreadId,
        },
        outcome: "updated",
        summary: title,
        projectUpdate: command.display ? "progress" : "note",
      },
    } satisfies OrchestrationV2ConversationMessage;
    yield* event({
      type: "message.updated",
      threadId: command.threadId,
      occurredAt: now,
      payload: message,
    });
    yield* event({
      type: "turn-item.updated",
      threadId: command.threadId,
      occurredAt: now,
      payload: {
        id: idAllocator.derive.userTurnItem({ messageId: command.messageId }),
        threadId: command.threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal({ thread, turnItems: [] }),
        status: "completed",
        title,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "user_message",
        inputIntent: "turn_start",
        messageId: message.id,
        createdBy: message.createdBy,
        creationSource: message.creationSource,
        senderThreadId: message.senderThreadId,
        text: message.text,
        attachments: message.attachments,
      },
    });
  });

  // A Tot-authored factual message in the thread, recorded without starting or steering a run.
  // The same message ID is a no-op, so retries and restarts append it once.

  const dispatchTotFact = Effect.fn("orchestrationV2.totFact")(function* (
    command: Extract<OrchestrationV2Command, { type: "tot.fact.record" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const authentic = yield* Effect.sync(() =>
      verifyTotFactProof(
        {
          threadId: command.threadId,
          messageId: command.messageId,
          text: command.text,
          ...(command.attachments === undefined ? {} : { attachments: command.attachments }),
          ...(command.role === "user" ? { role: "user" as const } : {}),
          ...(command.context === undefined ? {} : { context: command.context }),
          ...(command.visual === undefined ? {} : { visual: command.visual }),
        },
        command.proof,
      ),
    );
    if (!authentic) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The Tot fact is not signed by the Tot service.",
      });
    }
    if (command.visual !== undefined) {
      const reference = readHtmlRenderReference(command.visual);
      if (
        !reference ||
        command.role === "user" ||
        !/^[a-z0-9_-]{1,120}-html$/i.test(reference.attachmentId)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Choose a published HTML visual.",
        });
      }
      const projection = yield* getProjectionWithPendingEvents(command.threadId, events);
      // Record only the public reference. Never expose the persona's inputs or tool transcript.
      const id = idAllocator.derive.userTurnItem({ messageId: command.messageId });
      if (projection.turnItems.some((item) => item.id === id)) return;
      const now = yield* DateTime.now;
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        occurredAt: now,
        payload: {
          type: "dynamic_tool",
          id,
          threadId: command.threadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: yield* nextTurnItemOrdinal(projection),
          status: "completed",
          title: reference.title,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          toolName: HTML_RENDER_TOOL_NAME,
          input: null,
          output: { htmlRender: reference },
        },
      });
      return;
    }

    // Verify the signed wire context before the message schema normalizes its records.
    const context =
      command.context === undefined
        ? undefined
        : yield* Schema.decodeUnknownEffect(OrchestrationMessageContext)(command.context).pipe(
            Effect.mapError(
              (cause) =>
                new OrchestratorDispatchError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause,
                }),
            ),
          );
    const cue = context?.totVoiceCue;
    if (
      cue !== undefined &&
      (!context?.totVoice ||
        command.role !== "user" ||
        !command.threadId.startsWith("tot-chat:") ||
        !/^voice-[a-z0-9-]+:caller$/i.test(command.messageId) ||
        context.records.length ||
        command.attachments?.length)
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "A voice cue must belong to a caller fact in Main.",
      });
    }
    const voiceContext = { version: 1 as const, records: [], totVoice: true as const };
    const facts = [
      {
        id: command.messageId,
        text: command.text,
        user: command.role === "user",
        context: cue === undefined ? context : voiceContext,
        attachments: command.attachments,
      },
      ...(cue === undefined
        ? []
        : [
            {
              id: MessageId.make(command.messageId.replace(/:caller$/, ":tot")),
              text: cue,
              user: false,
              context: voiceContext,
              attachments: undefined,
            },
          ]),
    ];
    const { thread, messages } = yield* projectionStore
      .getThreadRecords(command.threadId, ["messages"], {
        messageIds: facts.map(({ id }) => id),
      })
      .pipe(mapDispatchError(command));
    const existing = new Set(messages.map(({ id }) => id));
    const pendingFacts = facts.filter(({ id }) => !existing.has(id));
    if (!pendingFacts.length) return;
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    let ordinal = yield* nextTurnItemOrdinal({ thread });
    for (const fact of pendingFacts) {
      const { user } = fact;
      yield* emitEvent({
        type: "message.updated",
        threadId: command.threadId,
        occurredAt: now,
        payload: {
          createdBy: user ? "user" : "agent",
          creationSource: "server",
          id: fact.id,
          threadId: command.threadId,
          runId: null,
          nodeId: null,
          role: user ? "user" : "assistant",
          text: fact.text,
          ...(fact.context === undefined ? {} : { context: fact.context }),
          attachments: fact.attachments ?? [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        occurredAt: now,
        payload: {
          id: idAllocator.derive.userTurnItem({ messageId: fact.id }),
          threadId: command.threadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: ordinal++,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          ...(user
            ? {
                type: "user_message" as const,
                createdBy: "user" as const,
                creationSource: "server" as const,
                messageId: fact.id,
                inputIntent: "turn_start" as const,
                text: fact.text,
                attachments: fact.attachments ?? [],
              }
            : {
                type: "assistant_message" as const,
                messageId: fact.id,
                text: fact.text,
                ...(fact.attachments?.length ? { attachments: fact.attachments } : {}),
                streaming: false,
              }),
        },
      });
    }
  });

  const dispatchNotificationAccepted = Effect.fn("orchestrationV2.notificationAccepted")(function* (
    command: Extract<OrchestrationV2Command, { type: "notification.delivery.accept" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* getProjectionWithPendingEvents(command.threadId, events);
    const message = projection.messages.find((row) => row.id === command.messageId);
    const ownership = message?.delegatedCompletion;
    const parentRun = projection.runs.find((run) => run.id === ownership?.parentRunId);
    const cohort = parentRun?.delegatedCompletion;
    const delivery = cohort?.delivery;
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    if (
      parentRun === undefined ||
      cohort === undefined ||
      cohort.disposition !== "open" ||
      delivery == null ||
      delivery.messageId !== command.messageId ||
      delivery.generation !== ownership?.generation
    ) {
      yield* emitEvent({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        occurredAt: now,
        payload: projection.thread,
      });
      return;
    }
    const parentIsLive = hasLiveRun({ runs: [parentRun] });
    const pendingTaskIds =
      projection.thread.archivedAt === null && projection.thread.deletedAt === null
        ? nextCompletionTaskIds(projection.subagents
            .filter(
              (task) =>
                task.origin === "app_owned" &&
                task.runId === parentRun.id &&
                task.completionDelivery?.state === "pending" &&
                isTerminalDelegatedTaskStatus(task.status) &&
                (!parentIsLive || task.completionWake === "always"),
            ))
        : [];
    const nextDelivery =
      pendingTaskIds.length === 0
        ? null
        : {
            generation: cohort.nextGeneration,
            messageId: yield* mapDelegatedCompletionError(
              idAllocator.allocate.message({
                threadId: command.threadId,
                ordinal:
                  (yield* mapDelegatedCompletionError(
                    projectionStore.getMessageCount(projection.thread.id),
                  )) + 1,
              }),
            ),
            taskIds: pendingTaskIds,
          };
    const acceptedIds = new Set(delivery.taskIds);
    const pendingIds = new Set(pendingTaskIds);
    for (const task of projection.subagents) {
      const state = pendingIds.has(task.id)
        ? "claimed"
        : acceptedIds.has(task.id) && task.completionDelivery?.state === "claimed"
          ? "delivered"
          : undefined;
      if (state === undefined) continue;
      yield* emitEvent({
        type: "subagent.updated",
        threadId: command.threadId,
        runId: parentRun.id,
        nodeId: task.id,
        driver: task.driver,
        providerInstanceId: task.providerInstanceId,
        occurredAt: now,
        payload: { ...task, completionDelivery: { state, observedByRunId: null }, updatedAt: now },
      });
    }
    yield* emitEvent({
      type: "run.updated",
      threadId: command.threadId,
      runId: parentRun.id,
      providerInstanceId: parentRun.providerInstanceId,
      occurredAt: now,
      payload: {
        ...parentRun,
        delegatedCompletion: {
          ...cohort,
          nextGeneration: cohort.nextGeneration + (nextDelivery === null ? 0 : 1),
          delivery: nextDelivery,
        },
      },
    });
  });

  return {
    ...deps,
    dispatchCreatedThreadRecord,
    dispatchSecretRequestRecord,
    dispatchRuntimeRequestRespond,
    dispatchThreadUserInputDismiss,
    dispatchSteeringUnconfirmed,
    dispatchProjectWorkerNote,
    dispatchTotFact,
    dispatchNotificationAccepted,
  };
}

export type OrchestratorRuntimeRecords = ReturnType<typeof createOrchestratorRuntimeRecords>;
