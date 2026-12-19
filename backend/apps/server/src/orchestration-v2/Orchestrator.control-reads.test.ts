import { totFactProof } from "../totFact.ts";
import { readMainPublicFacts } from "./MainPublicFacts.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { vi } from "vite-plus/test";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  WORKSPACE_MISSING_ERROR_CODE,
  missingWorkspaceMessage,
  MessageId,
  EventId,
  NodeId,
  type OrchestrationV2DomainEvent,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as Option from "effect/Option";
import * as Receipts from "./CommandReceiptStore.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as DelegatedTaskQuestionReactor from "./DelegatedTaskQuestionReactor.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for metadata controls"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  Receipts.layer.pipe(Layer.provide(layerDatabase)),
  ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "control-reads" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

it.effect("recovers only the exact failed missing worktree without replaying the message", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped();
    const worktreePath = path.join(workspaceRoot, "removed");
    const notes = path.join(workspaceRoot, "unrelated.txt");
    yield* fs.writeFileString(notes, "user changes");
    const projects = yield* ProjectStore.ProjectStoreV2;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const projectId = ProjectId.make("project:workspace-recovery");
    const threadId = ThreadId.make("thread:workspace-recovery");
    const now = yield* DateTime.now;
    const timestamp = DateTime.formatIso(now);
    yield* projects.apply({
      sequence: 1,
      eventId: EventId.make("recovery-project"),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: timestamp,
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId, title: "Recovery project", workspaceRoot, defaultModelSelection: modelSelection,
        scripts: [], createdAt: timestamp, updatedAt: timestamp,
      },
    });
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-workspace-recovery"),
      projectId, threadId, modelSelection, worktreePath, branch: "chosen-branch",
      title: "Recovery", runtimeMode: "approval-required", interactionMode: "plan",
      createdBy: "user", creationSource: "web",
    });
    const message = {
      type: "message.dispatch",
      threadId,
      text: "Original request",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    } as const;
    yield* orchestrator.dispatch({
      ...message,
      commandId: CommandId.make("request-workspace-recovery"),
      messageId: MessageId.make("message:workspace-recovery"),
    });
    const [run] = (yield* projections.getThreadProjection(threadId)).runs;
    yield* projections.apply({
      id: EventId.make("failed-workspace-run"),
      type: "run.updated",
      threadId,
      runId: run!.id,
      occurredAt: now,
      payload: { ...run!, status: "failed", completedAt: now },
    });
    yield* projections.apply({
      id: EventId.make("missing-workspace-error"),
      type: "turn-item.updated",
      threadId,
      runId: run!.id,
      occurredAt: now,
      payload: {
        id: TurnItemId.make("missing-workspace-error"),
        type: "error", status: "failed", threadId, runId: run!.id, nodeId: run!.rootNodeId!,
        providerThreadId: run!.providerThreadId, providerTurnId: null, nativeItemRef: null,
        parentItemId: null, ordinal: 1, title: "Could not restore the worktree",
        startedAt: null, completedAt: now, updatedAt: now,
        failure: {
          class: "provider_error", code: WORKSPACE_MISSING_ERROR_CODE,
          message: missingWorkspaceMessage(worktreePath), retryable: null,
        },
      },
    });
    const recover = {
      type: "thread.metadata.update",
      commandId: CommandId.make("confirm-workspace-recovery"),
      threadId,
      expectedWorktreePath: worktreePath,
      expectedBranch: "chosen-branch",
      worktreePath: null,
      branch: null,
      recoverMissingWorktreeRunId: run!.id,
    } as const;
    const before = yield* projections.getThreadProjection(threadId);
    yield* orchestrator.dispatch({
      ...recover, commandId: CommandId.make("stale-workspace-recovery"), expectedBranch: "other-branch",
    }).pipe(Effect.flip);
    yield* fs.makeDirectory(worktreePath);
    yield* orchestrator.dispatch({
      ...recover, commandId: CommandId.make("restored-workspace-recovery"),
    }).pipe(Effect.flip);
    assert.deepEqual((yield* projections.getThreadProjection(threadId)).thread, before.thread);
    yield* fs.remove(worktreePath, { recursive: true });

    yield* orchestrator.dispatch(recover);
    const after = yield* projections.getThreadProjection(threadId);
    assert.isNull(after.thread.worktreePath);
    assert.isNull(after.thread.branch);
    assert.equal(after.thread.runtimeMode, "approval-required");
    assert.equal(after.thread.interactionMode, "plan");
    assert.deepEqual(after.thread.modelSelection, modelSelection);
    assert.deepEqual(after.runs, before.runs);
    assert.deepEqual(after.messages, before.messages);
    assert.equal(yield* fs.readFileString(notes), "user changes");

    yield* orchestrator.dispatch({
      ...message,
      commandId: CommandId.make("follow-up-after-workspace-recovery"),
      messageId: MessageId.make("message:workspace-recovery-follow-up"),
      text: "Continue in the project folder",
    });
    const continued = yield* projections.getThreadProjection(threadId);
    const next = continued.runs.at(-1)!;
    assert.notEqual(next.id, run!.id);
    assert.equal(next.status, "starting");
    assert.equal(next.userMessageId, "message:workspace-recovery-follow-up");
  }).pipe(Effect.provide(layerTest.pipe(Layer.provideMerge(NodeServices.layer)))),
);

it.effect("rejects a late message to a settled worker without changing its history", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:settled-worker");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-settled-worker"),
      threadId,
      projectId: ProjectId.make("project:settled-worker"),
      title: "Finished worker",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "thread.settle",
      commandId: CommandId.make("settle-worker"),
      threadId,
    });
    const before = yield* projections.getThread(threadId);
    const reply = {
      type: "message.dispatch",
      commandId: CommandId.make("late-worker-reply"),
      messageId: MessageId.make("late-worker-message"),
      threadId,
      text: "Start a new change",
      attachments: [],
      dispatchMode: { type: "defer_start" },
      createdBy: "user",
      creationSource: "web",
    } as const;
    const rejected = yield* orchestrator.dispatch(reply).pipe(Effect.flip);
    assert.match(String(rejected.cause), /settled.*fresh thread/);
    yield* orchestrator.dispatch({
      ...reply,
      commandId: CommandId.make("stale-worker-restart"),
      restartContinuationOfRunId: RunId.make("old-run"),
    });
    const after = yield* projections.getThreadProjection(threadId);
    assert.deepEqual(after.thread.settledAt, before.settledAt);
    assert.equal(after.thread.settledOverride, "settled");
    assert.deepEqual(after.messages, []);
    assert.deepEqual(after.runs, []);
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "dispatches metadata, queue resume and request controls without hydrating unrelated history",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:control-dispatch");
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-control"),
        threadId,
        projectId: ProjectId.make("project:control-dispatch"),
        title: "Before",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      for (const enabled of [false, true]) {
        yield* orchestrator.dispatch({
          type: "thread.auto-settle.set",
          commandId: CommandId.make(`auto-settle-${enabled}`),
          threadId,
          enabled,
        });
        const updated = yield* projections.getThreadProjection(threadId);
        assert.equal(updated.thread.autoSettleDisabledAt == null, enabled);
        const shell = yield* projections.getThreadShell(threadId);
        assert.ok(shell);
        assert.equal(shell.autoSettleDisabledAt == null, enabled);
      }
      yield* sql`INSERT INTO orchestration_v2_projection_messages
      (message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json)
      VALUES ('obsolete', ${threadId}, NULL, NULL, 'assistant', 0, ${DateTime.formatIso(now)}, ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
      assert.equal((yield* Effect.exit(projections.getThreadProjection(threadId)))._tag, "Failure");
      const hold = { type: "queue.hold" as const, commandId: CommandId.make("hold-empty-queue"), threadId };
      const held = yield* orchestrator.dispatch(hold);
      const retried = yield* orchestrator.dispatch(hold);
      assert.equal(held.sequence, retried.sequence);
      yield* orchestrator.dispatch({
        type: "queue.resume",
        commandId: CommandId.make("resume-empty-queue"),
        threadId,
      });
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("rename-control"),
        threadId,
        title: "After",
      });
      yield* orchestrator.dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make("mode-control"),
        threadId,
        runtimeMode: "approval-required",
      });
      yield* orchestrator.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make("model-control"),
        threadId,
        modelSelection: { ...modelSelection, model: "gpt-6" },
      });
      const sessionId = ProviderSessionId.make("session:control-dispatch");
      yield* projections.apply({
        id: EventId.make("attach-control"),
        type: "provider-session.attached",
        threadId,
        occurredAt: now,
        payload: {
          id: sessionId,
          driver: adapter.driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: "/repo",
          model: "gpt-6",
          capabilities: CodexProviderCapabilitiesV2,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
      });
      for (const mode of ["live", "message"] as const) {
        const requestId = RuntimeRequestId.make(`request:${mode}`);
        yield* projections.apply({
          id: EventId.make(`request:${mode}`),
          type: "runtime-request.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: requestId,
            nodeId: NodeId.make(`node:${mode}`),
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "user_input",
            status: "pending",
            responseCapability:
              mode === "live"
                ? { type: "live", providerSessionId: sessionId }
                : { type: "message" },
            createdAt: now,
            resolvedAt: null,
          },
        });
        const nodeId = NodeId.make(`node:${mode}`);
        yield* projections.apply({
          id: EventId.make(`node:${mode}`),
          type: "node.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: nodeId,
            threadId,
            runId: null,
            parentNodeId: null,
            rootNodeId: nodeId,
            kind: "user_input_request",
            status: "waiting",
            countsForRun: false,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: requestId,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: null,
          },
        });
        yield* projections.apply({
          id: EventId.make(`item:${mode}`),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`item:${mode}`),
            threadId,
            runId: null,
            nodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: mode === "live" ? 1 : 2,
            status: "waiting",
            title: null,
            startedAt: now,
            completedAt: null,
            updatedAt: now,
            type: "user_input_request",
            requestId,
            questions: [],
          },
        });
        yield* orchestrator.dispatch(
          mode === "live"
            ? {
                type: "runtime-request.respond",
                commandId: CommandId.make(`respond:${mode}`),
                threadId,
                requestId,
                decision: "accept",
              }
            : {
                type: "thread.user-input.dismiss",
                commandId: CommandId.make(`respond:${mode}`),
                threadId,
                requestId,
              },
        );
        assert.equal(
          (yield* projections.getRuntimeRequest(threadId, requestId))?.status,
          "resolved",
        );
        const response = yield* projections.getRuntimeResponseContext(threadId, requestId);
        assert.equal(response.node?.status, mode === "live" ? "completed" : "cancelled");
        assert.equal(response.item?.status, mode === "live" ? "completed" : "cancelled");
      }
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("workspace-control"),
        threadId,
        worktreePath: "/new-repo",
      });
      const thread = yield* projections.getThread(threadId);
      assert.equal(thread.title, "After");
      assert.equal(thread.modelSelection.model, "gpt-6");
      assert.equal(thread.runtimeMode, "approval-required");
      assert.deepEqual(
        (yield* projections.getThreadProviderContext(threadId)).providerSessions,
        [],
      );
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
          type, status, ordinal, updated_at, payload_json)
        VALUES ('obsolete-output', ${threadId}, NULL, NULL, NULL, NULL,
          'command_execution', 'completed', 900, ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_plans
        (plan_id, thread_id, run_id, node_id, kind, status, payload_json)
        VALUES ('obsolete-plan', ${threadId}, NULL, 'old-node', 'proposed', 'completed', '{"obsolete":true}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_context_handoffs
        (context_handoff_id, thread_id, target_run_id, to_provider_thread_id, strategy, status, updated_at, payload_json)
        VALUES ('obsolete-handoff', ${threadId}, 'old-run', 'old-provider-thread', 'full_thread_summary', 'ready', ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("dispatch-with-old-history"),
        threadId,
        messageId: MessageId.make("fresh-input"),
        text: "Continue",
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "user",
        creationSource: "web",
      });
      const fresh = yield* projections.getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["user_message"],
      });
      assert.isAbove(fresh.turnItems.at(-1)!.ordinal, 900);
      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("archive-with-old-history"),
        threadId,
      });
      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("delete-with-old-history"),
        threadId,
      });
      assert.isNotNull((yield* projections.getThread(threadId)).deletedAt);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a guarded delete preserves held messages and replays its rejection", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:held-delete");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("held-delete-create"),
      threadId,
      projectId: ProjectId.make("project:held-delete"),
      title: "Held worker",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const send = {
      type: "message.dispatch",
      threadId,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
    } as const;
    yield* orchestrator.dispatch({
      ...send,
      commandId: CommandId.make("held-delete-start"),
      messageId: MessageId.make("held-delete-start"),
      text: "Original assignment",
      dispatchMode: { type: "start_immediately" },
    });
    yield* orchestrator.dispatch({
      ...send,
      commandId: CommandId.make("held-delete-message"),
      messageId: MessageId.make("held-delete-message"),
      text: "Keep this in the queue.",
      dispatchMode: { type: "queue_after_active" },
    });
    const [original, queued] = (yield* projections.getThreadProjection(threadId)).runs;
    yield* orchestrator.dispatch({
      type: "run.interrupt", commandId: CommandId.make("held-delete-stop"),
      threadId, runId: original!.id, holdQueue: true,
    });
    const before = yield* projections.getThreadProjection(threadId);
    const held = before.runs.find((run) => run.id === queued!.id)!;
    assert.equal(held.status, "queued");
    assert.equal(held.queueHeld, true);
    const command = {
      type: "thread.delete",
      commandId: CommandId.make("held-delete-original"),
      threadId,
      expectedIdleRunIds: before.runs.map((run) => run.id),
    } as const;
    const failure = yield* orchestrator.dispatch(command).pipe(Effect.flip);
    assert.equal(failure._tag, "OrchestratorCommandRejectedError");
    assert.match(String(failure.cause), /held messages.*queued-message controls/);
    const unchanged = yield* projections.getThreadProjection(threadId);
    assert.isNull(unchanged.thread.deletedAt);
    assert.deepEqual(unchanged.runs, before.runs);

    const cancellation = {
      type: "queued-run.cancel", commandId: CommandId.make("held-delete-user-cancel"), threadId, runId: held.id,
      expectedMessageId: held.userMessageId!,
    } as const;
    const wrongMessage = {
      ...cancellation, commandId: CommandId.make("held-delete-wrong-input"),
      expectedMessageId: MessageId.make("wrong-input"),
    };
    const rejected = yield* orchestrator.dispatch(wrongMessage).pipe(Effect.flip);
    assert.equal(rejected._tag, "OrchestratorCommandRejectedError");
    const replayedRejection = yield* orchestrator.dispatch(wrongMessage).pipe(Effect.flip);
    assert.equal(replayedRejection._tag, "OrchestratorCommandPreviouslyRejectedError");
    if (replayedRejection._tag === "OrchestratorCommandPreviouslyRejectedError")
      assert.equal(replayedRejection.detail, "This message can no longer be cancelled independently.");
    assert.deepEqual((yield* projections.getThreadProjection(threadId)).runs, before.runs);

    const accepted = yield* orchestrator.dispatch(cancellation);
    assert.equal((yield* orchestrator.dispatch(cancellation)).sequence, accepted.sequence);
    const wrongReplay = yield* orchestrator.dispatch({
      ...cancellation, expectedMessageId: wrongMessage.expectedMessageId,
    }).pipe(Effect.flip);
    assert.equal(wrongReplay._tag, "OrchestratorCommandRejectedError");
    const afterCancel = yield* projections.getThreadProjection(threadId);
    assert.deepEqual(afterCancel.runs.filter((run) => run.id !== held.id),
      before.runs.filter((run) => run.id !== held.id));
    const cancelled = afterCancel.runs.find((run) => run.id === held.id)!;
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.queueHeld, true);
    assert.isNull(cancelled.startedAt);
    const window = yield* projections.getThreadSnapshotWindow(threadId, { rowLimit: 1 });
    assert.isFalse(window.projection.runs.some((run) => run.id === held.id));
    const exact = yield* projections.getThreadRecords(threadId, ["runs"], { runIds: [held.id] });
    assert.deepEqual(exact.runs, [cancelled]);
    const replay = yield* orchestrator.dispatch(command).pipe(Effect.flip);
    assert.equal(replay._tag, "OrchestratorCommandPreviouslyRejectedError");
    assert.isNull((yield* projections.getThread(threadId)).deletedAt);
    yield* orchestrator.dispatch({ ...command, commandId: CommandId.make("held-delete-reconfirmed") });
    assert.isNotNull((yield* projections.getThread(threadId)).deletedAt);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("cancelling one held input does not start a different parked input", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:held-cancel-only");
    yield* orchestrator.dispatch({
      type: "thread.create", commandId: CommandId.make("held-cancel-create"), threadId,
      projectId: ProjectId.make("project:held-cancel-only"), title: "Parked inputs",
      modelSelection, runtimeMode: "full-access", interactionMode: "default",
      branch: "worker", worktreePath: "/synthetic/worker", createdBy: "user", creationSource: "web",
    });
    for (const [index, text] of ["Original", "Held note", "Other note"].entries()) {
      yield* orchestrator.dispatch({
        type: "message.dispatch", commandId: CommandId.make(`held-cancel-input:${index}`),
        threadId, messageId: MessageId.make(`held-cancel-input:${index}`), text,
        attachments: [], createdBy: "agent", creationSource: "mcp",
        dispatchMode: { type: index === 0 ? "start_immediately" : "queue_after_active" },
      });
    }
    const now = yield* DateTime.now;
    const [original, selected, neighbor] = (yield* projections.getThreadProjection(threadId)).runs;
    assert.equal(neighbor!.status, "queued");
    for (const run of [
      { ...original!, status: "interrupted" as const, completedAt: now },
      { ...selected!, queueHeld: true },
    ]) {
      yield* projections.apply({
        type: "run.updated", id: EventId.make(`held-cancel-seed:${run.id}`),
        threadId, runId: run.id, occurredAt: now, payload: run,
      });
    }
    const before = yield* projections.getThreadProjection(threadId);
    yield* orchestrator.dispatch({
      type: "queued-run.cancel", commandId: CommandId.make("held-cancel-only"),
      threadId, runId: selected!.id, expectedMessageId: selected!.userMessageId!,
    });
    yield* TestClock.adjust(100);
    const after = yield* projections.getThreadProjection(threadId);
    assert.deepEqual(after.thread, before.thread);
    assert.deepEqual(after.runs.filter((run) => run.id !== selected!.id),
      before.runs.filter((run) => run.id !== selected!.id));
    assert.equal(after.runs.find((run) => run.id === selected!.id)?.status, "cancelled");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("implements a proposed plan that the command projection leaves out", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:implement-plan");
    const planId = PlanId.make("plan:implement-plan");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-implement-plan"),
      threadId,
      projectId: ProjectId.make("project:implement-plan"),
      title: "Plan",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "plan",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("plan:implement-plan"),
      type: "plan.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: planId,
        threadId,
        runId: null,
        nodeId: NodeId.make("node:implement-plan"),
        kind: "proposed_plan",
        status: "active",
        markdown: "# Plan\n\n1. Do the thing.",
      },
    });

    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("implement-plan"),
      threadId,
      messageId: MessageId.make("implement-plan-input"),
      text: "Implement the plan.",
      attachments: [],
      sourcePlanRef: { threadId, planId },
      dispatchMode: { type: "defer_start" },
      createdBy: "user",
      creationSource: "web",
    });

    assert.equal((yield* projections.getPlan(threadId, planId))?.status, "completed");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("settles only the stopped run's background work, once", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:settle-binding");
    const providerThreadId = ProviderThreadId.make("provider-thread:settle-binding");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-settle-binding"),
      threadId,
      projectId: ProjectId.make("project:settle-binding"),
      title: "Settle binding",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("settle-binding:provider-thread"),
      type: "provider-thread.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: providerThreadId,
        driver: adapter.driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 2,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      },
    });
    const commandItem = (ordinal: number) => TurnItemId.make(`turn-item:settle-binding:${ordinal}`);
    for (const ordinal of [1, 2]) {
      const runId = RunId.make(`run:settle-binding:${ordinal}`);
      const attemptId = RunAttemptId.make(`attempt:settle-binding:${ordinal}`);
      const nodeId = NodeId.make(`node:settle-binding:${ordinal}`);
      const providerTurnId = ProviderTurnId.make(`provider-turn:settle-binding:${ordinal}`);
      yield* projections.apply({
        id: EventId.make(`settle-binding:run:${ordinal}`),
        type: "run.created",
        threadId,
        occurredAt: now,
        payload: {
          id: runId,
          threadId,
          ordinal,
          providerInstanceId: instanceId,
          modelSelection,
          providerThreadId,
          userMessageId: MessageId.make(`message:settle-binding:${ordinal}`),
          rootNodeId: nodeId,
          activeAttemptId: attemptId,
          status: "completed",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      yield* projections.apply({
        id: EventId.make(`settle-binding:attempt:${ordinal}`),
        type: "run-attempt.created",
        threadId,
        occurredAt: now,
        payload: {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId: nodeId,
          providerInstanceId: instanceId,
          providerThreadId,
          providerTurnId,
          reason: "initial",
          status: "completed",
          startedAt: now,
          completedAt: now,
        },
      });
      yield* projections.apply({
        id: EventId.make(`settle-binding:turn:${ordinal}`),
        type: "provider-turn.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: providerTurnId,
          providerThreadId,
          nodeId,
          runAttemptId: attemptId,
          nativeTurnRef: null,
          ordinal,
          status: "completed",
          startedAt: now,
          completedAt: now,
        },
      });
      yield* projections.apply({
        id: EventId.make(`settle-binding:item:${ordinal}`),
        type: "turn-item.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          id: commandItem(ordinal),
          threadId,
          runId,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: ordinal * 10,
          status: "running",
          title: `Background command ${ordinal}`,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "command_execution",
          input: `sleep ${ordinal}`,
        },
      });
    }
    const itemStatuses = Effect.map(projections.getThreadProjection(threadId), (projection) =>
      projection.turnItems
        .flatMap((item) => (item.type === "command_execution" ? [`${item.id}:${item.status}`] : []))
        .toSorted(),
    );
    const settle = {
      type: "thread.background-work.settle",
      commandId: CommandId.make("stop-run-1:background-work-settled"),
      threadId,
      providerThreadId,
      providerTurnId: ProviderTurnId.make("provider-turn:settle-binding:1"),
    } as const;
    yield* orchestrator.dispatch(settle);
    assert.deepEqual(yield* itemStatuses, [
      `${commandItem(1)}:interrupted`,
      `${commandItem(2)}:running`,
    ]);

    const emptySettle = {
      ...settle,
      commandId: CommandId.make("stop-run-1-again:background-work-settled"),
    };
    const first = yield* orchestrator.dispatch(emptySettle);
    assert.lengthOf(first.storedEvents, 0);
    yield* projections.apply({
      id: EventId.make("settle-binding:item:late"),
      type: "turn-item.updated",
      threadId,
      runId: RunId.make("run:settle-binding:1"),
      occurredAt: now,
      payload: {
        id: commandItem(3),
        threadId,
        runId: RunId.make("run:settle-binding:1"),
        nodeId: NodeId.make("node:settle-binding:1"),
        providerThreadId,
        providerTurnId: ProviderTurnId.make("provider-turn:settle-binding:1"),
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 30,
        status: "running",
        title: "Late background command",
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "command_execution",
        input: "sleep 3",
      },
    });
    const replayed = yield* orchestrator.dispatch(emptySettle);
    assert.lengthOf(replayed.storedEvents, 0);
    assert.deepEqual(yield* itemStatuses, [
      `${commandItem(1)}:interrupted`,
      `${commandItem(2)}:running`,
      `${commandItem(3)}:running`,
    ]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps delegated child pull-request links independent of the parent", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const parentThreadId = ThreadId.make("thread:parent-pr");
    const projectId = ProjectId.make("project:parent-pr");
    const parentPullRequest = {
      projectId,
      repository: "pingdotgg/t3code",
      number: 123,
      url: "https://github.com/pingdotgg/t3code/pull/123",
    };
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-parent-pr"),
      threadId: parentThreadId,
      projectId,
      title: "Parent with a linked PR",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "feature/parent-pr",
      worktreePath: "/repo-worktree",
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("link-parent-pr"),
      threadId: parentThreadId,
      linkedPullRequest: parentPullRequest,
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("start-parent-pr"),
      threadId: parentThreadId,
      messageId: MessageId.make("message:parent-pr"),
      text: "Delegate a review",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parent = yield* projections.getThreadProjection(parentThreadId);
    const parentRun = parent.runs[0]!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("delegate-parent-pr"),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task: "Review the changes",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const updatedParent = yield* projections.getThreadProjection(parentThreadId);
    const childThreadId = updatedParent.subagents[0]!.childThreadId!;
    const child = yield* projections.getThreadProjection(childThreadId);
    assert.isNull(child.thread.linkedPullRequest);
    assert.deepEqual(child.thread.pullRequests, []);
    assert.equal(child.thread.branch, parent.thread.branch);
    assert.equal(child.thread.worktreePath, parent.thread.worktreePath);
    assert.equal(child.thread.lineage.parentThreadId, parentThreadId);

    const childPullRequest = {
      ...parentPullRequest,
      number: 456,
      url: "https://github.com/pingdotgg/t3code/pull/456",
    };
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("link-child-pr"),
      threadId: childThreadId,
      linkedPullRequest: childPullRequest,
    });
    const linkedChild = yield* projections.getThreadProjection(childThreadId);
    assert.deepEqual(linkedChild.thread.linkedPullRequest, childPullRequest);
    assert.deepEqual(
      linkedChild.thread.pullRequests?.map((link) => link.number),
      [456],
    );
    const parentAfterChildLink = yield* projections.getThreadProjection(parentThreadId);
    assert.deepEqual(parentAfterChildLink.thread.linkedPullRequest, parentPullRequest);
    assert.deepEqual(parentAfterChildLink.thread.pullRequests, parent.thread.pullRequests);
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each(process.env.TOT_QUEUE_PROMOTION_TIMING === "compare"
  ? Array.from({ length: 6 }).flatMap(() => ["legacy", "bounded"])
  : ["bounded"]
)("promotes queued input without hydrating obsolete user history (%s)", (mode) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("tot-chat:queued-history-fixture");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-queued-history"),
      threadId,
      projectId: ProjectId.make("project:queue-history"),
      title: "Queue history fixture",
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    for (const [index, id] of ["finished-input", "first-queued", "second-queued"].entries()) {
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(id),
        messageId: MessageId.make(id),
        threadId,
        text: id,
        attachments: [],
        dispatchMode: { type: index === 0 ? "start_immediately" : "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
    }
    const [previous, first, second] = (yield* projections.getThreadRecords(threadId, ["runs"])).runs;
    const now = yield* DateTime.now;
    yield* projections.apply({
      id: EventId.make("terminal-before-queue-promotion"),
      type: "run.updated",
      threadId,
      runId: previous!.id,
      occurredAt: now,
      payload: { ...previous!, status: "completed", startedAt: now, completedAt: now },
    });

    const rows = process.env.TOT_QUEUE_PROMOTION_TIMING ? 6_000 : 20;
    yield* sql`
      WITH RECURSIVE history(i) AS (
        VALUES (1) UNION ALL SELECT i + 1 FROM history WHERE i < ${rows}
      )
      INSERT INTO orchestration_v2_projection_messages
        (message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json)
      SELECT 'obsolete-' || i, thread_id, 'obsolete-run', node_id, role, streaming,
        created_at, updated_at, json_set(payload_json, '$.id', 'obsolete-' || i,
          '$.runId', 'obsolete-run', '$.text', ${"x".repeat(2_048)})
      FROM orchestration_v2_projection_messages CROSS JOIN history
      WHERE message_id = 'finished-input'
    `;
    // A bounded message read alone is insufficient. Dispatch also reads the
    // corresponding timeline items, including any active compaction.
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
         type, status, ordinal, updated_at, payload_json)
      SELECT m.message_id, m.thread_id, m.run_id, i.node_id, i.provider_thread_id, i.provider_turn_id,
        i.type, i.status, 9000 + m.rowid, i.updated_at,
        json_set(i.payload_json, '$.id', m.message_id, '$.messageId', m.message_id,
          '$.runId', m.run_id, '$.ordinal', 9000 + m.rowid, '$.text', json_extract(m.payload_json, '$.text'))
      FROM orchestration_v2_projection_messages m
      JOIN orchestration_v2_projection_turn_items i ON i.run_id = ${previous!.id}
      WHERE m.run_id = 'obsolete-run' AND i.type = 'user_message'
    `;
    const receipt = yield* projections.getThreadRecords(threadId, ["messages", "turnItems"], {
      messageIds: [first!.userMessageId],
      turnItemTypes: ["user_message"],
      sinceLastCompaction: { keepRunIds: [], keepMessageId: first!.userMessageId },
    });
    assert.deepEqual(receipt.messages.map((message) => message.runId), [first!.id]);
    assert.isTrue(receipt.turnItems.some((item) => item.runId === previous!.id));
    assert.isFalse(receipt.turnItems.some((item) => item.id.startsWith("obsolete-")));
    const read = projections.getThreadRecords;
    let obsoleteInputs = 0;
    let obsoleteItems = 0;
    const reads = vi.spyOn(projections, "getThreadRecords").mockImplementation((id, fields, filter) => {
      const options = filter && { ...filter };
      if (mode === "legacy" && options) delete options.sinceLastCompaction;
      return read(id, fields, options).pipe(Effect.tap((records) => Effect.sync(() => {
        obsoleteInputs += records.messages.filter((row) => row.id.startsWith("obsolete-")).length;
        obsoleteItems += records.turnItems.filter((row) => row.id.startsWith("obsolete-")).length;
      })));
    });
    const started = performance.now();
    try {
      assert.equal(yield* orchestrator.resumeQueuedRuns, 1);
    } finally {
      reads.mockRestore();
    }
    const promotionMs = performance.now() - started;
    const after = yield* projections.getThreadRecords(threadId, ["runs", "turnItems"], {
      turnItemRunId: first!.id,
    });
    assert.equal(after.runs.find(({ id }) => id === first!.id)?.status, "starting");
    assert.equal(after.runs.find(({ id }) => id === second!.id)?.status, "queued");
    assert.deepEqual(after.turnItems.flatMap((item) => item.type === "user_message" ? [
      [item.messageId, item.inputIntent],
    ] : []), [["first-queued", "queued_turn"]]);
    if (process.env.TOT_QUEUE_PROMOTION_TIMING)
      process.stdout.write(`Queue promotion ${mode}: ${promotionMs.toFixed(1)} ms; obsolete inputs hydrated: ${obsoleteInputs}/${rows}\n`);
    assert.equal(obsoleteInputs, mode === "legacy" ? rows : 0);
    assert.equal(obsoleteItems, mode === "legacy" ? rows : 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("worker notes and progress are replayable without creating lead runs", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("tot-project-bot:note-fixture");
    const projectId = ProjectId.make("project:worker-notes");
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    const at = DateTime.formatIso(yield* DateTime.now);
    yield* projectStore.apply({
      sequence: 1, eventId: EventId.make("note-fixture-project"), aggregateKind: "project", aggregateId: projectId,
      occurredAt: at, commandId: null, causationEventId: null, correlationId: null, metadata: {},
      type: "project.created",
      payload: {
        projectId, title: "Worker notes fixture", workspaceRoot: "/notes",
        defaultModelSelection: modelSelection, scripts: [], createdAt: at, updatedAt: at,
      },
    });
    yield* orchestrator.dispatch({
      type: "thread.create", commandId: CommandId.make("create-bot-for-note"), threadId,
      projectId, title: "Verify a deployment", modelSelection,
      runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null,
      createdBy: "user", creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch", commandId: CommandId.make("request-for-note"), threadId,
      messageId: MessageId.make("message:request-for-note"), text: "Verify the deployment.",
      attachments: [], dispatchMode: { type: "start_immediately" }, createdBy: "user", creationSource: "web",
    });
    const parent = (yield* orchestrator.getThreadRecords(threadId, ["runs"])).runs[0]!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request", commandId: CommandId.make("delegate-for-note"),
      parentThreadId: threadId, parentRunId: parent.id, parentNodeId: parent.rootNodeId!,
      task: "Read the exact deployment receipt.", modelSelection,
      runtimeMode: "approval-required", interactionMode: "default", createdBy: "agent", creationSource: "mcp",
    });
    const task = (yield* orchestrator.getThreadRecords(threadId, ["subagents"])).subagents[0]!;
    const senderThreadId = task.childThreadId!;
    const attempted = {
      type: "project.worker-note.record" as const, threadId, senderThreadId, taskId: task.id,
      commandId: CommandId.make("wrong-worker-note"), messageId: MessageId.make("message:wrong-worker-note"),
      text: "This must not be recorded from an unrelated thread.",
    };
    yield* orchestrator.dispatch({ ...attempted, senderThreadId: ThreadId.make("unrelated-worker") }).pipe(Effect.flip);
    const recovered = "Deployment read timed out. The exact retry returned HTTP 200 and the expected receipt.";
    const noteMeasurements: number[] = [], oldMeasurements: number[] = [];
    const sample = (type: "note" | "old", n: number) => Effect.gen(function* () {
      const commandId = CommandId.make(`note-fixture:${type}:${n}`);
      const messageId = MessageId.make(`message:note-fixture:${type}:${n}`);
      const text = n === 0 && type === "note" ? recovered : "Worker owns the isolated checkout.";
      const before = performance.now();
      const receipt = yield* type === "note"
        ? orchestrator.dispatch({ ...attempted, commandId, messageId, text })
        : orchestrator.dispatch({
            type: "message.dispatch", threadId, commandId, messageId, text, senderThreadId,
            attachments: [], dispatchMode: { type: "queue_after_active" },
            createdBy: "agent", creationSource: "server",
            notification: { source: { kind: "delegated_task", taskIds: [task.id] }, outcome: "updated", summary: "Worker message" },
          });
      (type === "note" ? noteMeasurements : oldMeasurements).push(performance.now() - before);
      assert.deepEqual(receipt.storedEvents.map(({ event }) => event.type), type === "note"
        ? ["message.updated", "turn-item.updated"]
        : ["run.created", "run-attempt.created", "node.updated", "checkpoint-scope.created", "message.updated"]);
      return { commandId, messageId };
    });
    const sampleCount = process.env.TOT_WAKE_MEASUREMENT ? 5 : 1;
    for (let n = 0; n < sampleCount; n++) {
      yield* sample("old", n);
      yield* sample("note", n);
    }
    const note = { ...attempted, commandId: CommandId.make("note-fixture:note:0"),
      messageId: MessageId.make("message:note-fixture:note:0"), text: recovered };
    const sequence = yield* orchestrator.getThreadEventSequence(threadId);
    const replay = yield* orchestrator.dispatch(note);
    assert.deepEqual(replay.storedEvents.map(({ event }) => event.type), ["message.updated", "turn-item.updated"]);
    assert.equal(yield* orchestrator.getThreadEventSequence(threadId), sequence);
    const records = yield* orchestrator.getThreadRecords(threadId, ["runs", "messages"]);
    assert.equal(records.runs.length, sampleCount + 1);
    const stored = records.messages.filter((message) => message.id === note.messageId);
    assert.deepEqual(stored.map((message) => [message.runId, message.text]), [[null, recovered]]);
    const activity = yield* orchestrator.getTimelinePage(threadId, { view: "activity", limit: 40 });
    assert.include(activity.items.flatMap(({ item }) => item.type === "user_message" ? [item.text] : []), recovered);
    const project = yield* orchestrator.getTimelinePage(threadId, { view: "project-conversation", limit: 40 });
    assert.notInclude(project.items.flatMap(({ item }) => item.type === "user_message" ? [item.text] : []), recovered);
    const progress = (id: string, text: string) => ({
      ...attempted, display: true as const, commandId: CommandId.make(id), messageId: MessageId.make(id), text,
    });
    const first = progress("zz-worker-progress", "Test setup is ready.");
    const second = progress("aa-worker-progress", "The tests are running.");
    yield* orchestrator.dispatch(first);
    yield* orchestrator.dispatch(second);
    yield* orchestrator.dispatch(first);
    const afterProgress = yield* orchestrator.getThreadRecords(threadId, ["runs", "messages"]);
    assert.lengthOf(afterProgress.runs, sampleCount + 1);
    const visible = yield* orchestrator.getTimelinePage(threadId, { view: "project-conversation", limit: 40 });
    assert.deepEqual(visible.items.flatMap(({ item }) =>
      item.type === "user_message" && item.title === "Worker progress"
        ? [[item.messageId, item.text, item.senderThreadId, item.runId]] : []), [
      [first.messageId, first.text, senderThreadId, null],
      [second.messageId, second.text, senderThreadId, null],
    ]);
    const search = yield* orchestrator.searchThread({ threadId, query: "exact retry returned" });
    assert.equal(search.totalMatches, 1);
    if (process.env.TOT_WAKE_MEASUREMENT) yield* Effect.logInfo(JSON.stringify({ type: "project", oldMeasurements, noteMeasurements }));
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each(["tot-chat:diagnostic-fixture", "tot-project-bot:diagnostic-fixture"])(
  "delivers exact-run native failures with one existing completion for %s",
  (name) => Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projection = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make(name);
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create", commandId: CommandId.make("diagnostic-lead"), threadId,
      projectId: ProjectId.make("project:diagnostic-evidence"), modelSelection, title: "Lead",
      runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null,
      createdBy: "user", creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch", commandId: CommandId.make("diagnostic-request"), threadId,
      messageId: MessageId.make("message:diagnostic-request"), text: "Verify the project on the isolated host.",
      attachments: [], dispatchMode: { type: "start_immediately" }, createdBy: "user", creationSource: "web",
    });
    const parent = (yield* orchestrator.getThreadRecords(threadId, ["runs"])).runs[0]!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request", commandId: CommandId.make("diagnostic-worker"),
      parentThreadId: threadId, parentRunId: parent.id, parentNodeId: parent.rootNodeId!,
      task: "Verify the build", modelSelection, runtimeMode: "approval-required",
      interactionMode: "default", completionWake: "always", createdBy: "agent", creationSource: "mcp",
    });
    const task = (yield* orchestrator.getThreadRecords(threadId, ["subagents"])).subagents[0]!;
    const childThreadId = task.childThreadId!;
    const run = (yield* orchestrator.getThreadRecords(childThreadId, ["runs"])).runs[0]!;
    const item = (id: string, ordinal: number) => ({
      id: TurnItemId.make(id), threadId: childThreadId, runId: run.id, ordinal, nodeId: run.rootNodeId,
      providerThreadId: run.providerThreadId, providerTurnId: null, nativeItemRef: null,
      parentItemId: null, title: null, startedAt: now, completedAt: now, updatedAt: now,
    });
    const requestId = RuntimeRequestId.make("declined-access");
    const failure = { class: "transport_error", message: "token=fixture-secret", code: null, retryable: true } as const;
    const rows = [
      { ...item("command-nonzero", 20), type: "command_execution", status: "completed",
        input: "API_KEY=fixture-secret command", output: "fixture-secret", exitCode: 2 },
      { ...item("tool-failed", 21), type: "dynamic_tool", status: "failed", toolName: "fixture-secret",
        input: { token: "fixture-secret" }, output: { error: "fixture-secret" } },
      { ...item("decline-item", 22), type: "approval_request", status: "completed",
        requestId, requestKind: "command", prompt: "fixture-secret" },
      { ...item("retry-recovered", 23), type: "error", status: "completed", failure,
        retry: { attempt: 1, maxAttempts: 3, retryDelayMs: null } },
      { ...item("provider-failed", 24), type: "error", status: "failed", failure },
      { ...item("safe-tool-name", 25), type: "dynamic_tool", status: "failed", toolName: "Read",
        input: { token: "fixture-secret" }, output: { error: "fixture-secret" } },
      { ...item("other-run", 25), type: "dynamic_tool", status: "failed",
        runId: RunId.make("not-this-run"), toolName: "tool", input: {} },
      { ...item("tool-cancelled", 26), type: "dynamic_tool", status: "cancelled", toolName: "tool", input: {} },
      { ...item("command-cancelled", 29), type: "command_execution", status: "cancelled",
        input: "command stopped by the user", exitCode: 130 },
      { ...item("not-denied", 27), type: "approval_request", status: "failed",
        requestId: RuntimeRequestId.make("missing-approval"), requestKind: "command" },
      { ...item("zero-exit", 28), type: "command_execution", status: "completed",
        input: "command", exitCode: 0, output: "error-shaped text with no structured failure" },
    ] as const;
    for (const row of rows)
      yield* projection.apply({
        id: EventId.make(`diagnostic:${row.id}`), type: "turn-item.updated",
        threadId: childThreadId, runId: row.runId!, occurredAt: now, payload: row,
      });
    yield* projection.apply({
      id: EventId.make("diagnostic:declined"), type: "runtime-request.updated",
      threadId: childThreadId, runId: run.id, occurredAt: now, payload: {
        id: requestId, nodeId: run.rootNodeId!, nativeRequestRef: null, providerTurnId: null,
        kind: "command", status: "resolved", decision: "decline",
        responseCapability: { type: "not_resumable", reason: "Request resolved" }, createdAt: now, resolvedAt: now,
      },
    });
    const before = yield* orchestrator.getThreadProjection(threadId);
    assert.lengthOf(before.messages, 1, "failed attempts do not separately wake a working lead");
    yield* projection.apply({
      id: EventId.make("diagnostic:completed"), type: "run.updated",
      threadId: childThreadId, runId: run.id, occurredAt: now,
      payload: { ...run, status: "completed", completedAt: now },
    });
    yield* orchestrator.recoverDelegatedTask(childThreadId, run.id);
    yield* orchestrator.recoverDelegatedTask(childThreadId, run.id);
    const reserved = (yield* orchestrator.getThreadRecords(threadId, ["runs"])).runs
      .find((record) => record.id === parent.id)?.delegatedCompletion?.delivery;
    assert.deepEqual(reserved?.taskIds, [task.id]);
    // This fixture has no continuation worker. Accept the one native reservation
    // with the same message dispatch used by the continuation service.
    const dispatch = {
      type: "message.dispatch", commandId: CommandId.make("diagnostic-delivery"),
      threadId, messageId: reserved!.messageId, text: "Delegated task result.",
      attachments: [], dispatchMode: { type: "queue_after_active" }, createdBy: "agent", creationSource: "server",
      delegatedCompletion: { parentRunId: parent.id, generation: reserved!.generation, taskIds: [task.id] },
    } as const;
    yield* orchestrator.dispatch(dispatch);
    yield* orchestrator.dispatch(dispatch);
    const final = yield* orchestrator.getThreadProjection(threadId);
    const persisted = final.subagents.find((row) => row.id === task.id)?.nativeFailureEvidence;
    assert.deepEqual(persisted, {
      runId: run.id, total: 6, items: [
        { itemId: TurnItemId.make("command-nonzero"), kind: "command", exitCode: 2 },
        { itemId: TurnItemId.make("tool-failed"), kind: "tool" },
        { itemId: TurnItemId.make("decline-item"), kind: "approval-declined", requestId },
        { itemId: TurnItemId.make("retry-recovered"), kind: "provider", status: "retry-recovered" },
        { itemId: TurnItemId.make("provider-failed"), kind: "provider", status: "failed" },
        { itemId: TurnItemId.make("safe-tool-name"), kind: "tool", tool: "Read" },
      ],
    });
    const wakes = final.messages.filter((message) => message.delegatedCompletion);
    assert.lengthOf(wakes, 1);
    assert.include(wakes[0]?.text, "command exit 2");
    assert.include(wakes[0]?.text, "provider retry recovered");
    assert.include(wakes[0]?.text, "does not mean the request is blocked");
    assert.notInclude(JSON.stringify([persisted, wakes]), "fixture-secret");
    assert.lengthOf(final.contextTransfers.filter((transfer) => transfer.type === "subagent_result"), 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("retains exact native attempt receipts mid-turn through duplicate, rewrite and rebuild", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const projection = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:attempt-evidence");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create", commandId: CommandId.make("attempt-create"), threadId,
      projectId: ProjectId.make("project:attempt-evidence"), modelSelection, title: "Diagnostic worker",
      runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null,
      createdBy: "user", creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch", commandId: CommandId.make("attempt-request"), threadId,
      messageId: MessageId.make("message:attempt-request"), text: "Run the checked action.",
      attachments: [], dispatchMode: { type: "start_immediately" }, createdBy: "user", creationSource: "web",
    });
    const [run] = (yield* orchestrator.getThreadRecords(threadId, ["runs"])).runs;
    const attempt = (id: string, ordinal: number) => ({
      id: TurnItemId.make(id), threadId, runId: run!.id, ordinal, nodeId: run!.rootNodeId,
      providerThreadId: run!.providerThreadId, providerTurnId: null,
      nativeItemRef: { driver: ProviderDriverKind.make("codex"), nativeId: "private-native-reference", strength: "strong" },
      parentItemId: null, title: "secret input", startedAt: now, completedAt: now, updatedAt: now,
    } as const);
    const toolFailure = {
      ...attempt("one", 10), type: "dynamic_tool", status: "failed", toolName: "secret-input-tool",
      attemptFailureSource: "codex-completion", input: { token: "secret input" }, output: "secret output",
    } as const;
    const rows = [
      toolFailure,
      { ...toolFailure, toolName: "Read" }, // duplicate cannot replace the first receipt
      { ...toolFailure, status: "completed", attemptFailureSource: undefined },
      { ...attempt("two", 11), type: "command_execution", status: "completed", exitCode: 2,
        attemptFailureSource: "codex-completion", input: "secret command", output: "secret output" },
      { ...attempt("unobserved", 12), type: "dynamic_tool", status: "failed", toolName: "Read",
        input: {}, output: "timeout-shaped text" },
      { ...toolFailure, ...attempt("weak-ref", 13),
        nativeItemRef: { ...toolFailure.nativeItemRef, strength: "weak" } },
    ] as const;
    yield* sink.write({ events: rows.map((payload, index) => ({
      id: EventId.make(`attempt-evidence:${index}`), type: "turn-item.updated" as const,
      threadId, runId: run!.id, occurredAt: now, payload,
    })) });
    const read = orchestrator.getNativeAttemptObservations(threadId, run!.id);
    const result = yield* read;
    assert.deepEqual(result, { total: 2, items: [
      { itemId: TurnItemId.make("one"), action: "tool", outcome: "failed", source: "codex-completion", observedAt: DateTime.formatIso(now) },
      { itemId: TurnItemId.make("two"), action: "command", outcome: "failed", source: "codex-completion", observedAt: DateTime.formatIso(now), exitCode: 2 },
    ] });
    assert.notInclude(JSON.stringify(result), "secret");
    assert.notInclude(JSON.stringify(result), "private-native-reference");
    assert.deepEqual(yield* orchestrator.getNativeAttemptObservations(threadId, RunId.make("other-run")), { total: 0, items: [] });
    assert.includeDeepMembers(
      [...((yield* projection.getNativeFailureEvidence(threadId, run!.id))?.items ?? [])],
      [{ itemId: TurnItemId.make("one"), kind: "tool" }, { itemId: TurnItemId.make("two"), kind: "command", exitCode: 2 }],
    );

    assert.lengthOf((yield* orchestrator.getThreadRecords(threadId, ["messages"])).messages, 1);
    const rebuild = Effect.flatMap(ProjectionMaintenance.ProjectionMaintenanceV2, (service) => service.rebuild);
    yield* rebuild.pipe(Effect.provide(ProjectionMaintenance.layer.pipe(Layer.provide(EventStore.layer))));
    assert.deepEqual(yield* read, result);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("wakes the parent once when its delegated task asks a question", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const reactor = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor;
    const parentThreadId = ThreadId.make("thread:question-parent");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-question-parent"),
      threadId: parentThreadId,
      projectId: ProjectId.make("project:question"),
      title: "Parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("start-question-parent"),
      threadId: parentThreadId,
      messageId: MessageId.make("message:question-parent"),
      text: "Delegate the research",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parentRun = (yield* projections.getThreadProjection(parentThreadId)).runs[0]!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("delegate-question-task"),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task: "Research the sources",
      completionWake: "settled_only",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const task = (yield* projections.getThreadProjection(parentThreadId)).subagents[0]!;
    const childRun = (yield* projections.getThreadRecords(task.childThreadId!, ["runs"])).runs[0]!;
    const now = yield* DateTime.now;
    const requestEvent = (
      eventId: string,
      requestId: string,
      responseCapability: "live" | "message" = "message",
      kind: "user_input" | "command" = "user_input",
      run = childRun,
    ) =>
      ({
        id: EventId.make(eventId),
        type: "runtime-request.updated",
        threadId: task.childThreadId!,
        runId: run.id,
        occurredAt: now,
        payload: {
          id: RuntimeRequestId.make(requestId),
          nodeId: run.rootNodeId!,
          providerTurnId: null,
          nativeRequestRef: null,
          kind,
          status: "pending",
          responseCapability:
            responseCapability === "live"
              ? { type: "live", providerSessionId: ProviderSessionId.make("session:question") }
              : { type: "message" },
          createdAt: now,
          resolvedAt: null,
        },
      }) satisfies OrchestrationV2DomainEvent;
    const question = requestEvent("event:question", "request:question", "live");
    const asyncQuestion = requestEvent("event:async-question", "request:async-question");
    const answered = requestEvent("event:answered", "request:answered", "live");
    const approval = requestEvent("event:approval", "request:approval", "message", "command");
    const eventSink = yield* EventSink.EventSinkV2;
    yield* eventSink.write({
      events: [question, asyncQuestion, answered, approval],
    });

    yield* reactor.handle(question);
    assert.isFalse(
      (yield* projections.getThreadProjection(parentThreadId)).messages.some(
        (message) => message.notification !== undefined,
      ),
    );
    yield* reactor.handle(asyncQuestion);
    assert.equal(
      (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
        (message) => message.notification !== undefined,
      ).length,
      1,
    );
    yield* reactor.handle(asyncQuestion);
    yield* reactor.handle(answered);
    yield* eventSink.write({
      events: [
        {
          ...answered,
          id: EventId.make("event:answered-resolved"),
          payload: { ...answered.payload, status: "resolved", resolvedAt: now },
        },
      ],
    });
    yield* reactor.handle(answered);
    yield* reactor.handle(approval);

    const wakes = (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
      (message) => message.notification !== undefined,
    );
    assert.include(wakes[0]?.text, "asked a question and is still working");
    assert.deepEqual(
      wakes.map((message) => message.notification),
      [
        {
          source: {
            kind: "delegated_task",
            taskIds: [task.id],
            childThreadId: task.childThreadId!,
          },
          outcome: "updated",
          summary: 'Delegated task "Research the sources" has a question',
        },
      ],
    );

    const wakeRun = (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.find(
      (run) => run.userMessageId === wakes[0]!.id,
    )!;
    assert.equal(wakeRun.status, "queued");
    const resolved = {
      ...asyncQuestion,
      id: EventId.make("event:question-resolved"),
      payload: { ...asyncQuestion.payload, status: "resolved" as const, resolvedAt: now },
    };
    yield* eventSink.write({ events: [resolved] });
    yield* reactor.handle(resolved);
    assert.equal(
      (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.find(
        (run) => run.id === wakeRun.id,
      )?.status,
      "cancelled",
    );
    const parentCompleted = {
      id: EventId.make("event:question-parent-completed"),
      type: "run.updated",
      threadId: parentThreadId,
      runId: parentRun.id,
      occurredAt: now,
      payload: { ...parentRun, status: "completed", completedAt: now },
    } satisfies OrchestrationV2DomainEvent;
    for (const status of [
      "preparing",
      "starting",
      "running",
      "queued",
      "cancelled",
      "rolled_back",
      "interrupted",
    ] as const) {
      yield* reactor.handle({ ...parentCompleted, payload: { ...parentRun, status } });
    }
    assert.equal(
      (yield* projections.getThreadRecords(parentThreadId, ["messages"])).messages.length,
      2,
    );
    yield* eventSink.write({ events: [parentCompleted] });
    for (const state of ["disposed", "pending"] as const) {
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`event:question-task-${state}`),
            type: "subagent.updated",
            threadId: parentThreadId,
            occurredAt: now,
            payload: { ...task, completionDelivery: { state, observedByRunId: null } },
          },
        ],
      });
      yield* reactor.handle(parentCompleted);
      if (state === "disposed") {
        assert.equal(
          (yield* projections.getThreadRecords(parentThreadId, ["messages"])).messages.length,
          2,
        );
      }
    }
    yield* reactor.handle(parentCompleted);
    const caughtUp = (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
      (message) => message.notification !== undefined,
    );
    assert.equal(caughtUp.length, 2);
    assert.equal(
      caughtUp.filter((message) => message.text.includes(`requestId ${question.payload.id}.`))
        .length,
      1,
    );
    assert.include(caughtUp[1]?.text, "is blocked on a question");
    assert.isFalse(
      caughtUp.some((message) => message.text.includes(`requestId ${answered.payload.id}.`)),
    );
    yield* reactor.handle(question);
    assert.equal(
      (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
        (message) => message.notification !== undefined,
      ).length,
      2,
    );
    const terminalQuestion = requestEvent(
      "event:terminal-question",
      "request:terminal-question",
      "live",
    );
    yield* eventSink.write({ events: [terminalQuestion] });
    yield* reactor.handle(terminalQuestion);
    assert.equal(
      (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
        (message) => message.notification !== undefined,
      ).length,
      3,
    );
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("event:question-parent-running-again"),
          type: "run.updated",
          threadId: parentThreadId,
          runId: parentRun.id,
          occurredAt: now,
          payload: { ...parentRun, status: "running", completedAt: null },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "delegated_task.wake-policy",
      commandId: CommandId.make("terminal-question-wait-ended"),
      parentThreadId,
      taskId: task.id,
      completionWake: "always",
    });
    const upgradedQuestion = requestEvent(
      "event:upgraded-question",
      "request:upgraded-question",
      "live",
    );
    yield* eventSink.write({ events: [upgradedQuestion] });
    yield* reactor.handle(upgradedQuestion);
    assert.equal(
      (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
        (message) => message.notification !== undefined,
      ).length,
      4,
    );
    const waitDelivered = requestEvent("event:wait-delivered", "request:wait-delivered", "live");
    const waitDeliveredParentCompleted = {
      ...parentCompleted,
      id: EventId.make("event:wait-delivered-parent-completed"),
    };
    yield* eventSink.write({ events: [waitDelivered, waitDeliveredParentCompleted] });
    yield* reactor.handle(waitDeliveredParentCompleted);
    assert.isFalse(
      (yield* projections.getThreadProjection(parentThreadId)).messages.some((message) =>
        message.text.includes(`requestId ${waitDelivered.payload.id}.`),
      ),
    );
    yield* eventSink.write({
      commandId: CommandId.make("command:runtime-reconcile:question-followup"),
      events: [
        {
          id: EventId.make("event:question-child-completed"),
          type: "run.updated",
          threadId: task.childThreadId!,
          occurredAt: now,
          payload: { ...childRun, status: "completed", completedAt: now },
        },
        {
          id: EventId.make("event:question-task-completed"),
          type: "subagent.updated",
          threadId: parentThreadId,
          occurredAt: now,
          payload: {
            ...task,
            status: "completed",
            result: "Sources researched.",
            completedAt: now,
          },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("question-followup"),
      threadId: task.childThreadId!,
      messageId: MessageId.make("message:question-followup"),
      text: "Check the sources again",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const followup = (yield* projections.getThreadRecords(task.childThreadId!, ["runs"])).runs.find(
      (run) => run.userMessageId === "message:question-followup",
    )!;
    assert.isDefined(followup.delegatedTaskId);
    assert.notEqual(followup.delegatedTaskId, task.id);
    const followupQuestion = requestEvent(
      "event:followup-question",
      "request:followup-question",
      "live",
      "user_input",
      followup,
    );
    yield* eventSink.write({ events: [followupQuestion] });
    yield* reactor.handle(followupQuestion);
    const followupWake = (yield* projections.getThreadRecords(parentThreadId, [
      "messages",
    ])).messages.find((message) =>
      message.text.includes(`requestId ${followupQuestion.payload.id}`),
    )!;
    assert.deepEqual(followupWake.notification?.source, {
      kind: "delegated_task",
      taskIds: [followup.delegatedTaskId],
      childThreadId: task.childThreadId!,
    });
  }).pipe(Effect.provide(DelegatedTaskQuestionReactor.layer.pipe(Layer.provideMerge(layerTest)))),
);

it.effect("a receipt committed after the initial read belongs only to its original thread", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const receipts = yield* Receipts.CommandReceiptStoreV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const first = ThreadId.make("first-worker");
    const second = ThreadId.make("second-worker");
    for (const threadId of [first, second])
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-" + threadId),
        threadId,
        projectId: ProjectId.make("control-project"),
        title: threadId,
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
    const commands = [
      { type: "thread.auto-settle.set", enabled: false, commandId: CommandId.make("setting") },
      { type: "thread.stop", commandId: CommandId.make("idle-stop") },
    ] as const;
    for (const action of commands) {
      const accepted = yield* orchestrator.dispatch({ ...action, threadId: first });
      // Model the losing dispatch's initial read before the winner's SQLite commit.
      const lookup = vi.spyOn(receipts, "getByCommandId");
      try {
        lookup.mockReturnValueOnce(Effect.succeed(Option.none()));
        const error = yield* Effect.flip(orchestrator.dispatch({ ...action, threadId: second }));
        assert.equal(
          error._tag,
          "OrchestratorCommandIdConflictError",
          action.type + ": " + error.message,
        );
        assert.deepEqual(yield* orchestrator.dispatch({ ...action, threadId: first }), accepted);
      } finally {
        lookup.mockRestore();
      }
    }
    const wrongOperation = yield* Effect.flip(
      orchestrator.dispatch({
        type: "queue.resume",
        commandId: commands[0].commandId,
        threadId: first,
      }),
    );
    assert.equal(wrongOperation._tag, "OrchestratorCommandRejectedError");
    const shell = yield* projections.getThreadShell(second);
    assert.ok(shell);
    assert.isNull(shell.autoSettleDisabledAt);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("signed Main acknowledgment and voice cue facts commit once without reading history or starting runs", () =>
  Effect.scoped(Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const folder = yield* fs.makeTempDirectoryScoped();
    const keyPath = path.join(folder, "gateway.key");
    const key = "test-gateway-key";
    yield* fs.writeFileString(keyPath, key);
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const before = process.env.TOT_CHAT_GATEWAY_SECRET_FILE;
        process.env.TOT_CHAT_GATEWAY_SECRET_FILE = keyPath;
        return before;
      }),
      (before) => Effect.sync(() => {
        if (before === undefined) delete process.env.TOT_CHAT_GATEWAY_SECRET_FILE;
        else process.env.TOT_CHAT_GATEWAY_SECRET_FILE = before;
      }),
    );
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("tot-chat:voice-cue");
    const projectId = ProjectId.make("project:voice-cue");
    yield* orchestrator.dispatch({
      type: "thread.create", commandId: CommandId.make("voice-thread"), threadId,
      projectId, modelSelection, title: "Main", runtimeMode: "approval-required",
      interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web",
    });
    const claim = {
      threadId, messageId: MessageId.make("voice-fixture:caller"), text: "What's my name?",
      role: "user" as const,
      context: { version: 1 as const, records: [], totVoice: true as const, totVoiceCue: "You’re Pete." },
    };
    const command = {
      ...claim, type: "tot.fact.record" as const, commandId: CommandId.make("voice-fact"),
      proof: totFactProof(claim, key),
    };
    yield* orchestrator.dispatch({ ...command, commandId: CommandId.make("forged-voice-cue"),
      context: { ...claim.context, totVoiceCue: "Someone else." },
    }).pipe(Effect.flip);
    const acknowledgment = {
      threadId, messageId: MessageId.make("act-as-handoff:fixture"),
      text: "Sent to the Calendar project bot.",
    };
    const handoffCommand = {
      ...acknowledgment, type: "tot.fact.record" as const, commandId: CommandId.make("handoff-fact"),
      proof: totFactProof(acknowledgment, key),
    };
    const reads = vi.spyOn(projections, "getThreadRecords");
    const accepted = yield* Effect.gen(function* () {
      const voice = yield* orchestrator.dispatch(command);
      yield* orchestrator.dispatch(handoffCommand);
      return voice;
    }).pipe(
      Effect.ensuring(Effect.sync(() => {
        const selected = reads.mock.calls.filter(([id]) => id === threadId);
        reads.mockRestore();
        assert.isFalse(selected.some(([, fields, filter]) =>
          fields.some((field) => field !== "messages") || !filter?.messageIds?.length,
        ), "appending a public fact must not read unrelated history");
      })),
    );
    assert.deepEqual(accepted.storedEvents.map(({ event }) => event.type),
      ["message.updated", "turn-item.updated", "message.updated", "turn-item.updated"]);
    yield* orchestrator.dispatch(command);
    const replay = yield* orchestrator.dispatch({ ...command, commandId: CommandId.make("voice-fact-new-receipt") });
    assert.lengthOf(replay.storedEvents, 0);
    const handoffReplay = yield* orchestrator.dispatch({
      ...handoffCommand, commandId: CommandId.make("handoff-fact-new-receipt"),
    });
    assert.lengthOf(handoffReplay.storedEvents, 0);
    const projection = yield* orchestrator.getThreadProjection(threadId);
    assert.lengthOf(projection.runs, 0);
    assert.deepEqual(projection.turnItems.map((item) => item.type), ["user_message", "assistant_message", "assistant_message"]);
    assert.equal(projection.turnItems[1]!.ordinal, projection.turnItems[0]!.ordinal + 1);
    const { messages } = yield* readMainPublicFacts(sql, { threadId, after: null });
    assert.deepEqual(messages.map(({ text, role, runId }) => [role, runId, text]),
      [["assistant", null, acknowledgment.text], ["user", null, claim.text], ["assistant", null, claim.context.totVoiceCue]]);
    const caller = messages.find(({ id }) => id === claim.messageId);
    assert.isDefined(caller);
    assert.notNestedProperty(caller, "context.totVoiceCue");
  })).pipe(Effect.provide(layerTest.pipe(Layer.provideMerge(NodeServices.layer)))),
);
