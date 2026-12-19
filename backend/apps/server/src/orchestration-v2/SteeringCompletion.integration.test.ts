import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  EventId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };
const startupCases = [
  { channel: "main", boundary: "ready" },
  { channel: "project", boundary: "ready" },
  { channel: "project", boundary: "stop" },
  { channel: "project", boundary: "slow" },
  { channel: "persona", boundary: "slow" },
  { channel: "worker", boundary: "slow" },
  { channel: "main", boundary: "negotiated" },
  { channel: "main", boundary: "unsupported" },
  { channel: "project", boundary: "interrupting" },
  { channel: "worker", boundary: "explicit queue" },
] as const;

it.effect.each(
  [false, true]
    .flatMap((mailbox) =>
      (
        [
          "before delivery",
          "during delivery",
          "unknown during delivery",
          "queued promotion",
          "during compaction",
          "before dispatch",
          "after delivery",
          "without native steering",
          "with interrupting native steering",
          "settled only",
        ] as const
      ).map((timing) => ({
        mailbox,
        timing,
        label: mailbox ? "mailbox notification" : "steering",
      })),
    )
    .filter(
      ({ mailbox, timing }) =>
        mailbox ? timing !== "during compaction" && timing !== "queued promotion" && timing !== "unknown during delivery" :
        (timing !== "without native steering" &&
          timing !== "with interrupting native steering" &&
          timing !== "settled only"),
    ).map((scenario) => ({ ...scenario, projectHandoff: false, startup: undefined as typeof startupCases[number] | undefined }))
    .concat((["after delivery", "during delivery"] as const).map((timing) => ({
      mailbox: false, timing, label: "direct project follow-up", projectHandoff: true, startup: undefined,
    })))
    .concat(startupCases.map((startup) => ({
      mailbox: false, timing: "after delivery" as const, label: `${startup.channel} input during startup at ${startup.boundary}`,
      projectHandoff: startup.channel === "project", startup,
    }))),
)("delivers $label when completion wins $timing", ({ mailbox, timing, projectHandoff, startup }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace(`steering-completion-${timing.replaceAll(" ", "-")}`);
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      const started: ProviderAdapter.ProviderAdapterV2TurnInput[] = [];
      const steerEntered = yield* Deferred.make<void>();
      const rejectSteer = yield* Deferred.make<void>();
      let steerCalls = 0;
      const capabilities = {
        ...CodexProviderCapabilitiesV2,
        turns: {
          ...CodexProviderCapabilitiesV2.turns,
          supportsActiveSteering: timing !== "without native steering" && startup?.boundary !== "unsupported",
          activeSteeringInterruptsTools: timing === "with interrupting native steering" || startup?.boundary === "interrupting",
        },
      };
      const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
        instanceId,
        driver,
        getCapabilities: () => Effect.succeed(startup?.boundary === "negotiated"
          ? { ...capabilities, turns: { ...capabilities.turns, supportsActiveSteering: false } }
          : capabilities),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: (input) =>
          Effect.gen(function* () {
            const now = yield* DateTime.now;
            return {
              instanceId,
              driver,
              providerSessionId: input.providerSessionId,
              providerSession: {
                id: input.providerSessionId,
                driver,
                providerInstanceId: instanceId,
                status: "ready",
                cwd,
                model: modelSelection.model,
                capabilities,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
              events: Stream.fromQueue(events),
              ensureThread: ({ threadId }) =>
                Effect.succeed({
                  id: ProviderThreadId.make(`provider-thread:${threadId}`),
                  driver,
                  providerInstanceId: instanceId,
                  providerSessionId: input.providerSessionId,
                  appThreadId: threadId,
                  ownerNodeId: null,
                  nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
                  nativeConversationHeadRef: null,
                  status: "idle",
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                  handoffIds: [],
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                }),
              resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
              startTurn: (turn) =>
                Effect.gen(function* () {
                  started.push(turn);
                  yield* Queue.offer(events, {
                    type: "provider_turn.updated",
                    driver,
                    providerTurn: {
                      id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                      providerThreadId: turn.providerThread.id,
                      nodeId: turn.rootNodeId,
                      runAttemptId: turn.attemptId,
                      nativeTurnRef: {
                        driver,
                        nativeId: `native:${turn.attemptId}`,
                        strength: "strong",
                      },
                      ordinal: turn.providerTurnOrdinal,
                      status: "running",
                      startedAt: now,
                      completedAt: null,
                    },
                  });
                }),
              steerTurn: (turn) =>
                Effect.gen(function* () {
                  steerCalls += 1;
                  if (timing === "after delivery" || timing === "queued promotion" || timing === "during compaction") return;
                  yield* Deferred.succeed(steerEntered, undefined);
                  yield* Deferred.await(rejectSteer);
                  if (timing === "unknown during delivery") {
                    return yield* new ProviderAdapter.ProviderAdapterSteerRunError({
                      driver, providerThreadId: turn.providerThread.id, providerTurnId: turn.providerTurnId,
                      cause: "Lost acknowledgement after write",
                    });
                  }
                  return yield* new ProviderAdapter.ProviderAdapterSteerRunUnsupportedError({
                    driver,
                    providerThreadId: turn.providerThread.id,
                  });
                }),
              interruptTurn: () => Effect.void,
              respondToRuntimeRequest: () => Effect.void,
              readThreadSnapshot: () => Effect.die("unused"),
              rollbackThread: () => Effect.die("unused"),
              forkThread: () => Effect.die("unused"),
            };
          }),
      };
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make(projectHandoff ? "tot-project-bot:steering" :
          startup?.channel === "persona" ? "tot-persona:steering" :
          startup?.channel === "main" ? "tot-chat:steering" : "thread:steering-completion");
        const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
          orchestrator.streamDomainEvents.pipe(
            Stream.filter(predicate),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId: ProjectId.make("project:steering-completion"),
          title: "Steering race",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("first"),
          threadId,
          messageId: MessageId.make("message:first"),
          text: "first",
          attachments: [],
          dispatchMode: { type: projectHandoff ? "queue_after_active" : "start_immediately" },
          createdBy: projectHandoff ? "agent" : "user",
          creationSource: projectHandoff ? "server" : "web",
          ...(projectHandoff ? { notification: {
            source: { kind: "delegated_task", taskIds: [NodeId.make("task:reporting-worker")] },
            outcome: "updated",
            summary: "Worker message",
          } } : {}),
        });
        const running = yield* watch(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        );
        if (startup) {
          const before = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(before.runs[0]?.status, "starting");
          const explicit = startup.boundary === "explicit queue";
          const fallback = explicit || startup.boundary === "unsupported" || startup.boundary === "interrupting";
          const ids = [MessageId.make("message:startup-follow-up")];
          if (startup.boundary === "slow") ids.push(MessageId.make("message:second-follow-up"));
          for (const id of ids) {
            yield* orchestrator.dispatch({
              type: "message.dispatch", commandId: CommandId.make("submit:" + id), threadId,
              messageId: id, text: "Keep the existing labels.", attachments: [],
              dispatchMode: { type: explicit ? "queue_after_active" : "start_immediately" },
              ...(explicit ? {} : { deliveryIntent: "auto", preserveActiveModel: true }),
              createdBy: startup.channel === "worker" ? "agent" : "user",
              creationSource: startup.channel === "worker" ? "mcp" : startup.channel === "main" ? "web" : "server",
            });
          }
          // The receipt and durable message must precede provider startup.
          const saved = yield* orchestrator.getThreadProjection(threadId);
          const pending = saved.runs.filter((run) => run.status === "queued");
          assert.deepEqual(pending.map((run) => run.userMessageId), ids);
          for (const run of pending) {
            assert.deepEqual(run.steerWhenReady, explicit || startup.boundary === "interrupting" ? undefined : {
              runId: before.runs[0]!.id, attemptId: before.runs[0]!.activeAttemptId,
            });
          }
          assert.equal(steerCalls, 0);
          if (startup.boundary === "slow") yield* TestClock.adjust("12 seconds");
          if (startup.boundary === "stop") {
            yield* orchestrator.dispatch({
              type: "thread.stop", commandId: CommandId.make("stop-before-native-start"), threadId,
            });
            const stopped = yield* orchestrator.getThreadProjection(threadId);
            const held = stopped.runs.find((run) => run.id === pending[0]!.id);
            assert.equal(held?.queueHeld, true);
            assert.equal(held?.steerWhenReady, undefined);
            assert.equal(steerCalls, 0);
            return;
          }
          if (fallback) {
            const queued = pending[0]!;
            yield* worker.drain();
            yield* Fiber.join(running);
            const queuedStarting = yield* watch((event) => event.type === "run.updated" &&
              event.payload.id === queued?.id && event.payload.status === "starting");
            const originalWaiting = yield* watch((event) => event.type === "run.updated" &&
              event.payload.id === started[0]?.runId && event.payload.status === "waiting");
            const active = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
            yield* Queue.offer(events, {
              type: "provider_turn.updated", driver,
              providerTurn: { ...active, status: "completed", completedAt: yield* DateTime.now },
            });
            yield* Queue.offer(events, {
              type: "turn.terminal", driver, providerThreadId: active.providerThreadId,
              providerTurnId: active.id, runOrdinal: started[0]!.runOrdinal,
              status: "completed", failure: null, threadDisposition: "reusable",
            });
            yield* Fiber.join(originalWaiting);
            yield* worker.drain();
            yield* Fiber.join(queuedStarting);
            yield* worker.drain();
            assert.deepEqual(started.map((turn) => turn.message.messageId), [
              "message:first", "message:startup-follow-up",
            ]);
            assert.equal(steerCalls, 0);
            return;
          }
          yield* worker.drain();
          yield* Fiber.join(running);
          for (let i = 0; i < 100 && steerCalls < ids.length; i++) {
            yield* Effect.yieldNow;
            yield* worker.drain();
          }
          const after = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(after.runs.filter((run) => !run.promotedToRunId).map((run) => run.status), ["running"]);
          assert.deepEqual(after.runs.filter((run) => run.promotedToRunId === started[0]!.runId)
            .map((run) => run.userMessageId), ids);
          assert.deepEqual(after.messages.filter((message) => ids.includes(message.id))
            .map((message) => message.runId), ids.map(() => started[0]!.runId));
          assert.equal(steerCalls, ids.length);
          assert.equal(started.length, 1);
          return;
        }
        yield* worker.drain();
        yield* Fiber.join(running);
        const first = started[0]!;
        if (projectHandoff && timing === "after delivery") {
          const current = yield* orchestrator.getThreadProjection(threadId);
          const active = current.runs.find((run) => run.id === first.runId)!;
          const root = current.nodes.find((node) => node.id === first.rootNodeId)!;
          const previousRun = RunId.make("run:old-project-question");
          const previousNode = NodeId.make("node:old-project-question");
          const past = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
          const now = yield* DateTime.now;
          const sink = yield* EventSink.EventSinkV2;
          yield* sink.write({
            events: [
              ...[previousRun, RunId.make("run:old-project-reply"), RunId.make("run:other-project-reply")].map((id, ordinal) => ({
                id: EventId.make(`history:${id}`), type: "run.updated" as const, threadId, runId: id,
                occurredAt: past,
                payload: { ...active, id, ordinal: ordinal + 2, status: "completed" as const,
                  requestedAt: past, completedAt: past, rootNodeId: null, activeAttemptId: null },
              })),
              {
                id: EventId.make("history:question-node"), type: "node.updated", threadId,
                runId: previousRun, occurredAt: past,
                payload: { ...root, id: previousNode, runId: previousRun, rootNodeId: previousNode,
                  kind: "tool_call", status: "completed", providerTurnId: null, startedAt: past, completedAt: past },
              },
              {
                id: EventId.make("history:pending-question"), type: "runtime-request.updated",
                threadId, runId: previousRun, occurredAt: past,
                payload: { id: RuntimeRequestId.make("request:prior-question"), nodeId: previousNode,
                  providerTurnId: null, nativeRequestRef: null, kind: "user_input",
                  status: "pending", responseCapability: { type: "message" },
                  createdAt: past, resolvedAt: null },
              },
              {
                id: EventId.make("live:pending-tool"), type: "runtime-request.updated",
                threadId, runId: first.runId, occurredAt: now,
                payload: { id: RuntimeRequestId.make("request:active-tool"), nodeId: first.rootNodeId,
                  providerTurnId: current.providerTurns.find((turn) => turn.nodeId === first.rootNodeId)!.id,
                  nativeRequestRef: null, kind: "dynamic_tool_call", status: "pending",
                  responseCapability: { type: "message" }, createdAt: now, resolvedAt: null },
              },
            ],
          });
        }
        const messageId = MessageId.make("message:steering");
        const taskId = NodeId.make("task:mailbox");
        if (mailbox) {
          const sink = yield* EventSink.EventSinkV2;
          const current = yield* orchestrator.getThreadProjection(threadId);
          const parentRun = current.runs.find((run) => run.id === first.runId)!;
          const now = yield* DateTime.now;
          yield* sink.write({
            events: [
              {
                id: EventId.make("mailbox:cohort"),
                type: "run.updated",
                threadId,
                runId: first.runId,
                occurredAt: now,
                payload: {
                  ...parentRun,
                  delegatedCompletion: {
                    disposition: "open",
                    nextGeneration: 2,
                    delivery: { generation: 1, messageId, taskIds: [taskId] },
                  },
                },
              },
              {
                id: EventId.make("mailbox:task"),
                type: "subagent.updated",
                threadId,
                runId: first.runId,
                nodeId: taskId,
                occurredAt: now,
                payload: {
                  id: taskId,
                  threadId,
                  runId: first.runId,
                  parentNodeId: first.rootNodeId,
                  origin: "app_owned",
                  createdBy: "agent",
                  driver,
                  providerInstanceId: instanceId,
                  providerThreadId: null,
                  childThreadId: null,
                  nativeTaskRef: null,
                  prompt: "Do background work",
                  title: "Background test",
                  model: null,
                  completionWake: timing === "settled only" ? "settled_only" : "always",
                  completionDelivery: { state: "claimed", observedByRunId: null },
                  status: "completed",
                  result: "done",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                },
              },
            ],
          });
        }
        const dispatchSteer = orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("steer"),
          threadId,
          messageId,
          text: "fix the popover",
          attachments: [
            {
              type: "image",
              id: "steering-screenshot",
              name: "image.png",
              mimeType: "image/png",
              sizeBytes: 10,
            },
          ],
          dispatchMode: projectHandoff
            ? { type: "start_immediately" }
            : mailbox
              ? { type: "queue_after_active" }
              : { type: "steer_active", targetRunId: first.runId },
          ...(projectHandoff ? { deliveryIntent: "auto", preserveActiveModel: true } : {}),
          createdBy: mailbox ? "agent" : "user",
          creationSource: mailbox ? "server" : "web",
          ...(mailbox
            ? {
                delegatedCompletion: {
                  parentRunId: first.runId,
                  generation: 1,
                  taskIds: [taskId],
                },
              }
            : {}),
        });
        if (timing === "during compaction") {
          const sink = yield* EventSink.EventSinkV2;
          const now = yield* DateTime.now;
          const compact = (status: "running" | "completed") => sink.write({ events: [{
            id: EventId.make("compact:" + status), type: "turn-item.updated",
            threadId, runId: first.runId, nodeId: first.rootNodeId, occurredAt: now,
            payload: {
              id: TurnItemId.make("compact"), type: "compaction", driver, threadId, runId: first.runId,
              nodeId: first.rootNodeId, providerThreadId: null, providerTurnId: null,
              nativeItemRef: null, parentItemId: null, ordinal: 3, status, title: null,
              startedAt: now, completedAt: status === "running" ? null : now, updatedAt: now,
            },
          }] });
          yield* compact("running");
          const ids = [messageId, MessageId.make("second")];
          for (const id of ids) {
            yield* orchestrator.dispatch({
              type: "message.dispatch", threadId, commandId: CommandId.make("follow-up:" + id),
              messageId: id, text: "follow-up", attachments: [], deliveryIntent: "auto", preserveActiveModel: true,
              dispatchMode: { type: "start_immediately" }, createdBy: "agent", creationSource: "mcp",
            });
          }
          const before = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(before.runs.filter((run) => run.status === "queued").map((run) => run.userMessageId), ids);
          assert.equal(steerCalls, 0);
          yield* compact("completed");
          for (let i = 0; i < 100 && steerCalls < ids.length; i++) {
            yield* Effect.yieldNow;
            yield* worker.drain();
          }
          const after = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(steerCalls, ids.length);
          assert.deepEqual(after.messages.filter((m) => ids.includes(m.id)).map((m) => m.runId), ids.map(() => first.runId));
          return;
        }
        if (timing === "queued promotion") {
          const send = (id: string, explicit: boolean) => orchestrator.dispatch({
            type: "message.dispatch", threadId, commandId: CommandId.make(id),
            messageId: MessageId.make(id), text: id, attachments: [],
            dispatchMode: explicit ? { type: "queue_after_active" } : { type: "start_immediately" },
            ...(explicit ? {} : { deliveryIntent: "auto", preserveActiveModel: true }),
            createdBy: "agent", creationSource: "mcp",
          });
          yield* send("ordered-first", true);
          yield* send("ordered-second", false);
          const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.filter((run) => run.status === "queued");
          assert.deepEqual(queued.map((run) => run.userMessageId), ["ordered-first", "ordered-second"]);
          const command = {
            type: "queued-message.promote-to-steer" as const, threadId,
            commandId: CommandId.make("promote"), queuedRunId: queued[1]!.id, targetRunId: first.runId,
            expectedMessageId: MessageId.make("ordered-second"),
          };
          yield* orchestrator.dispatch({ type: "queue.hold", commandId: CommandId.make("hold"), threadId });
          assert.equal((yield* orchestrator.dispatch({ ...command, commandId: CommandId.make("held-promote") }).pipe(Effect.exit))._tag,
            "Failure");
          yield* orchestrator.dispatch({ type: "queue.resume", commandId: CommandId.make("resume"), threadId });
          yield* orchestrator.dispatch(command);
          yield* orchestrator.dispatch(command);
          yield* worker.drain();
          const projected = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(steerCalls, 1);
          assert.deepEqual(projected.runs.filter((run) => run.status === "queued").map((run) => run.userMessageId),
            ["ordered-first"]);
          assert.deepEqual(projected.messages.filter((message) => message.id === "ordered-second")
            .map((message) => [message.runId, message.createdBy, message.creationSource]), [[first.runId, "agent", "mcp"]]);
          return;
        }
        if (timing !== "before dispatch") yield* dispatchSteer;
        let promotedUser: Effect.Success<ReturnType<typeof watch>> | undefined;
        if (timing === "after delivery") {
          if (projectHandoff) {
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("rapid-follow-up"),
              threadId,
              messageId: MessageId.make("message:rapid-follow-up"),
              text: "also keep the existing labels",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              deliveryIntent: "auto",
              preserveActiveModel: true,
              createdBy: "user",
              creationSource: "server",
            });
          }
          yield* worker.drain();
          if (projectHandoff) {
            assert.equal(steerCalls, 2);
            const current = yield* orchestrator.getThreadProjection(threadId);
            for (const id of [messageId, MessageId.make("message:rapid-follow-up")]) {
              assert.deepEqual(current.messages.filter((message) => message.id === id)
                .map((message) => message.runId), [first.runId]);
            }
            const turn = current.providerTurns.find((candidate) => candidate.nodeId === first.rootNodeId)!;
            const sink = yield* EventSink.EventSinkV2;
            const now = yield* DateTime.now;
            const decision = {
              id: RuntimeRequestId.make("request:active-decision"), nodeId: first.rootNodeId,
              providerTurnId: turn.id, nativeRequestRef: null, kind: "user_input",
              status: "pending", responseCapability: { type: "message" },
              createdAt: now, resolvedAt: null,
            } as const;
            const requestEvent = (resolve: boolean) => ({
              id: EventId.make(resolve ? "live:decision-answered" : "live:decision"),
              type: "runtime-request.updated" as const, threadId, runId: first.runId, occurredAt: now,
              payload: resolve ? { ...decision, status: "resolved" as const, resolvedAt: now } : decision,
            });
            yield* sink.write({ events: [requestEvent(false)] });
            yield* orchestrator.dispatch({
              type: "message.dispatch", commandId: CommandId.make("worker-report"), threadId,
              messageId: MessageId.make("message:worker-report"), text: "Background progress",
              attachments: [], dispatchMode: { type: "queue_after_active" },
              createdBy: "agent", creationSource: "server",
              notification: {
                source: { kind: "delegated_task", taskIds: [NodeId.make("task:reporting-worker")] },
                outcome: "updated", summary: "Worker message", projectUpdate: "report",
              },
            });
            const send = (key: string) => orchestrator.dispatch({
              type: "message.dispatch", commandId: CommandId.make(key), threadId,
              messageId: MessageId.make(`message:${key}`), text: key,
              attachments: [], dispatchMode: { type: "start_immediately" },
              deliveryIntent: "auto", preserveActiveModel: true,
              createdBy: "user", creationSource: "server",
            });
            yield* send("behind-decision");
            yield* sink.write({ events: [requestEvent(true)] });
            yield* send("after-decision");
            const pending = yield* orchestrator.getThreadProjection(threadId);
            const earlier = pending.runs.find((run) => run.userMessageId === "message:behind-decision")!;
            assert.equal(earlier.status, "queued", "a live decision still blocks steering");
            assert.equal(pending.runs.find((run) => run.userMessageId === "message:after-decision")?.status,
              "queued", "a later send cannot steer ahead of the older queued input");
            promotedUser = yield* watch((event) =>
              event.type === "run.updated" && event.payload.id === earlier.id &&
              event.payload.status === "starting");
          }
        }
        const delivery =
          timing === "during delivery" || timing === "unknown during delivery"
            ? yield* worker.runOnce.pipe(Effect.forkScoped) : null;
        if (delivery !== null) yield* Deferred.await(steerEntered);
        const completed = yield* watch(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === first.runId &&
            event.payload.status === "waiting",
        );
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const turn = projection.providerTurns[0]!;
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
        });
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: first.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(completed);
        if (promotedUser !== undefined) {
          yield* worker.drain();
          yield* Fiber.join(promotedUser);
          yield* worker.drain();
          assert.deepEqual(started.map((turn) => turn.message.messageId), [
            "message:first", "message:behind-decision",
          ]);
          const current = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(current.runs.filter((run) => run.status === "queued").map((run) =>
            run.userMessageId), ["message:worker-report", "message:after-decision"]);
          assert.equal(steerCalls, 2);
          return;
        }
        if (delivery !== null) {
          yield* Deferred.succeed(rejectSteer, undefined);
          yield* Fiber.join(delivery);
        }
        if (timing === "before dispatch") yield* dispatchSteer;
        yield* worker.drain();
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();
        if (timing === "unknown during delivery") {
          const current = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(steerCalls, 1);
          assert.equal(started.length, 1);
          assert.equal(current.messages.filter((message) => message.id === messageId).length, 1);
          assert.equal(current.turnItems.filter((item) => item.type === "system_notice" &&
            item.title === "Steering not confirmed").length, 1);
          return;
        }
        if (timing === "after delivery") {
          assert.equal(steerCalls, 1);
          assert.equal(started.length, 1);
          if (mailbox) {
            const delivered = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(delivered.subagents[0]?.completionDelivery?.state, "delivered");
            assert.equal(delivered.subagents[0]?.completionDelivery?.observedByRunId, null);
            assert.equal(delivered.runs[0]?.delegatedCompletion?.delivery, null);
            assert.equal(
              delivered.turnItems.filter((item) => item.type === "notification").length,
              1,
            );
            yield* orchestrator.dispatch({
              type: "notification.delivery.accept",
              commandId: CommandId.make("duplicate-acceptance"),
              threadId,
              messageId,
            });
            yield* worker.drain();
            assert.equal(steerCalls, 1);
            yield* orchestrator.dispatch({
              type: "delegated_task.completion-delivery.acknowledge",
              commandId: CommandId.make("read-result"),
              parentThreadId: threadId,
              taskId,
              observedByRunId: first.runId,
            });
            const acknowledged = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(acknowledged.subagents[0]?.completionDelivery?.state, "acknowledged");
          }
          return;
        }
        assert.equal(started.length, 2);
        assert.equal(started[1]?.message.messageId, messageId);
        if (mailbox) assert.include(started[1]?.message.text ?? "", String(taskId));
        else assert.equal(started[1]?.message.text, "fix the popover");
        assert.deepEqual(started[1]?.message.attachments, [
          {
            type: "image",
            id: "steering-screenshot",
            name: "image.png",
            mimeType: "image/png",
            sizeBytes: 10,
          },
        ]);
        assert.equal(steerCalls, timing === "during delivery" ? 1 : 0);
        const final = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(final.messages.filter((message) => message.id === messageId).length, 1);
        assert.equal(
          final.messages.find((message) => message.id === messageId)?.runId,
          started[1]?.runId,
        );
        assert.equal(
          final.turnItems.filter((item) =>
            mailbox
              ? item.type === "notification"
              : item.type === "user_message" && item.messageId === messageId,
          ).length,
          1,
        );
        yield* worker.drain();
        assert.equal(started.length, 2);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: `steering-completion-${timing}` },
            ProviderAdapterRegistry.layerSingle(adapter),
            { runEffectWorker: false },
          ),
        ),
      );
    }),
  ),
);

const runSelection = {
  instanceId,
  model: "test-model",
  options: [{ id: "effort", value: "xhigh" }],
};
const composerSelection = {
  ...runSelection,
  options: [...runSelection.options, { id: "fastMode", value: false }],
};

const nextTurnSelectionHarness = Effect.fn("nextTurnSelectionHarness")(function* (
  name: string,
  canRestart = false,
  projectBotThreadId?: ThreadId,
) {
  const cwd = yield* checkpointWorkspace(name);
  const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  const started: ProviderAdapter.ProviderAdapterV2TurnInput[] = [];
  const steered: string[] = [];
  const capabilities = {
    ...CodexProviderCapabilitiesV2,
    turns: {
      ...CodexProviderCapabilitiesV2.turns,
      supportsActiveSteering: true,
      supportsSteeringByInterruptRestart: canRestart,
    },
  };
  const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: runSelection.model,
            capabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(events),
          ensureThread: ({ threadId }) =>
            Effect.succeed({
              id: ProviderThreadId.make(`provider-thread:${threadId}`),
              driver,
              providerInstanceId: instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn: (turn) =>
            Effect.gen(function* () {
              started.push(turn);
              yield* Queue.offer(events, {
                type: "provider_turn.updated",
                driver,
                providerTurn: {
                  id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                  providerThreadId: turn.providerThread.id,
                  nodeId: turn.rootNodeId,
                  runAttemptId: turn.attemptId,
                  nativeTurnRef: {
                    driver,
                    nativeId: `native:${turn.attemptId}`,
                    strength: "strong",
                  },
                  ordinal: turn.providerTurnOrdinal,
                  status: "running",
                  startedAt: now,
                  completedAt: null,
                },
              });
            }),
          steerTurn: (turn) =>
            Effect.sync(() => {
              steered.push(turn.message.text);
            }),
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name },
    ProviderAdapterRegistry.layerSingle(adapter),
    { runEffectWorker: false, runContinuationWorker: projectBotThreadId !== undefined },
  );
  const startFirstTurn = Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const threadId = projectBotThreadId ?? ThreadId.make(`thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId: ProjectId.make(`project:${name}`),
      title: "Steer with changed options",
      modelSelection: runSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: cwd,
      createdBy: "user",
      creationSource: "web",
    });
    const running = yield* orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("first"),
      threadId,
      messageId: MessageId.make("message:first"),
      text: "first",
      attachments: [],
      modelSelection: runSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* worker.drain();
    yield* Fiber.join(running);
    return threadId;
  });
  return { events, started, steered, layer, startFirstTurn };
});

it.effect.each(["tot-chat", "tot-project-bot"])(
  "does not steer past earlier queued user input in %s",
  (scope) =>
    Effect.scoped(
      Effect.gen(function* () {
        const name = `ordered-user-input-${scope}`;
        const { layer, startFirstTurn, steered } = yield* nextTurnSelectionHarness(
          name, false, ThreadId.make(`${scope}:${name}`),
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const threadId = yield* startFirstTurn;
          const active = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
          const dispatch = (id: string, auto: boolean) => orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(id),
            threadId,
            messageId: MessageId.make(id),
            text: id,
            attachments: [],
            createdBy: "user",
            creationSource: scope === "tot-chat" ? "web" : "server",
            ...(auto ? { deliveryIntent: "auto" as const, preserveActiveModel: true } : {}),
            dispatchMode: auto && scope === "tot-chat"
              ? { type: "steer_active", targetRunId: active.id }
              : auto ? { type: "start_immediately" } : { type: "queue_after_active" },
          });
          yield* dispatch("earlier-user-input", false);
          yield* dispatch("later-user-input", true);
          yield* dispatch("later-user-input", true);
          yield* worker.drain();
          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(
            projection.runs.filter((run) => run.status === "queued")
              .map((run) => run.userMessageId),
            ["earlier-user-input", "later-user-input"],
          );
          assert.deepEqual(steered, []);
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect.each(["startup", "running"] as const)(
  "delivers a project follow-up steered into an unassigned worker run once (%s)", (phase) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { events, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
        "steered-worker-follow-up",
        false,
        ThreadId.make("tot-project-bot:steered-worker-follow-up"),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const parentThreadId = yield* startFirstTurn;
        const parent = yield* orchestrator.getThreadProjection(parentThreadId);
        const lead = parent.runs[0]!;
        const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
          orchestrator.streamDomainEvents.pipe(
            Stream.filter(predicate),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
        const startsRunning = () =>
          watch(
            (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
          );
        const finish = Effect.fnUntraced(function* (threadId: ThreadId, result: string) {
          const projection = yield* orchestrator.getThreadProjection(threadId);
          const run = projection.runs.find((row) => row.status === "running")!;
          const turn = projection.providerTurns.find(
            (row) => row.runAttemptId === run.activeAttemptId,
          )!;
          const now = yield* DateTime.now;
          const terminal = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === run.id &&
              event.payload.status === "waiting",
          );
          yield* Queue.offer(events, {
            type: "message.updated",
            driver,
            message: {
              id: MessageId.make(`reply:${run.id}`),
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              role: "assistant",
              text: result,
              attachments: [],
              streaming: false,
              createdBy: "agent",
              creationSource: "provider",
              createdAt: now,
              updatedAt: now,
            },
          });
          yield* Queue.offer(events, {
            type: "provider_turn.updated",
            driver,
            providerTurn: { ...turn, status: "completed", completedAt: now },
          });
          yield* Queue.offer(events, {
            type: "turn.terminal",
            driver,
            providerThreadId: turn.providerThreadId,
            providerTurnId: turn.id,
            runOrdinal: run.ordinal,
            status: "completed",
            failure: null,
            threadDisposition: "reusable",
          });
          yield* Fiber.join(terminal);
          yield* worker.drain();
          yield* orchestrator.recoverDelegatedTasks;
        });
        const childStarted = yield* startsRunning();
        yield* orchestrator.dispatch({
          type: "delegated_task.request",
          commandId: CommandId.make("delegate-original"),
          parentThreadId,
          parentRunId: lead.id,
          parentNodeId: lead.rootNodeId!,
          task: "Check the license.",
          modelSelection: runSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "agent",
          creationSource: "mcp",
        });
        if (phase === "running") {
          yield* worker.drain();
          yield* Fiber.join(childStarted);
        }
        const original = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
        const threadId = original.childThreadId!;
        const send = Effect.fnUntraced(function* (text: string, fromLead: boolean) {
          const messageId = MessageId.make(text);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            threadId,
            messageId,
            commandId: CommandId.make(text),
            text,
            attachments: [],
            deliveryIntent: "auto",
            preserveActiveModel: true,
            dispatchMode: { type: "start_immediately" },
            ...(fromLead
              ? { senderThreadId: parentThreadId, createdBy: "agent", creationSource: "mcp" }
              : { createdBy: "user", creationSource: "web" }),
          });
          const child = yield* orchestrator.getThreadProjection(threadId);
          const message = child.messages.find((row) => row.id === messageId);
          return child.runs.find((row) => row.id === message?.runId)!;
        });
        const accepted = yield* send("Check the notice too.", true);
        if (phase === "startup") {
          assert.isDefined(accepted.steerWhenReady);
          yield* worker.drain();
          yield* Fiber.join(childStarted);
        }
        for (let i = 0; i < 100 && steered.length === 0; i++) {
          yield* Effect.yieldNow;
          yield* worker.drain();
        }
        assert.deepEqual(steered, ["Check the notice too."]);
        yield* finish(threadId, "The license and notice match.");
        const before = yield* orchestrator.getThreadProjection(parentThreadId);
        assert.lengthOf(before.subagents, 1);
        assert.equal(before.subagents[0]?.result, "The license and notice match.");

        const monitorStarted = yield* startsRunning();
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("monitor"),
          threadId,
          messageId: MessageId.make("monitor"),
          text: "A monitor updated.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
          notification: {
            source: { kind: "monitor" },
            outcome: "updated",
            summary: "Monitor updated",
          },
        });
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();
        yield* Fiber.join(monitorStarted);
        const ordinary = yield* send("Keep going.", false);
        assert.equal(ordinary.userMessageId, "monitor");
        assert.isUndefined(ordinary.delegatedTaskId);
        const followup = yield* send("Verify the iPhone layout.", true);
        assert.equal(followup.id, ordinary.id);
        const clarification = yield* send("Include landscape.", true);
        assert.equal(clarification.id, ordinary.id);
        assert.equal(clarification.delegatedTaskId, followup.delegatedTaskId);
        yield* worker.drain();
        assert.deepEqual(steered, [
          "Check the notice too.",
          "Keep going.",
          "Verify the iPhone layout.",
          "Include landscape.",
        ]);
        const wakeQueued = yield* watch(
          (event) =>
            event.type === "run.created" &&
            event.threadId === parentThreadId &&
            event.payload.status === "queued",
        );
        yield* finish(threadId, "The iPhone layout works in landscape.");
        yield* orchestrator.recoverDelegatedTasks;
        const completed = yield* orchestrator.getThreadProjection(parentThreadId);
        assert.sameDeepMembers(
          completed.subagents.map((task) => task.result),
          ["The license and notice match.", "The iPhone layout works in landscape."],
        );
        const assignment = completed.subagents.find((task) => task.id !== original.id)!;
        assert.equal(followup.delegatedTaskId, assignment.id);
        assert.deepEqual(
          completed.contextTransfers
            .filter(
              (transfer) =>
                transfer.type === "subagent_result" && transfer.sourcePoint.runId === followup.id,
            )
            .map((transfer) => transfer.targetRunId),
          [lead.id],
        );
        yield* Fiber.join(wakeQueued);
        const after = yield* orchestrator.getThreadProjection(parentThreadId);
        assert.equal(after.runs.find((run) => run.id === lead.id)?.status, "running");
        const wakes = after.messages.filter((message) =>
          message.delegatedCompletion?.taskIds.includes(assignment.id),
        );
        assert.deepEqual(
          wakes.map((wake) => after.runs.find((run) => run.id === wake.runId)?.status),
          ["queued"],
        );
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect.each([{ canRestart: false }, { canRestart: true }])(
  "steers a changed turn-scoped selection into the running turn (canRestart=$canRestart)",
  ({ canRestart }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
          `steering-selection-change-${canRestart}`,
          canRestart,
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const threadId = yield* startFirstTurn;
          const steer = (id: string, selection: ModelSelection) =>
            orchestrator
              .dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(id),
                threadId,
                messageId: MessageId.make(`message:${id}`),
                text: id,
                attachments: [],
                modelSelection: selection,
                dispatchMode: { type: "steer_active", targetRunId: started[0]!.runId },
                createdBy: "user",
                creationSource: "web",
              })
              .pipe(Effect.andThen(worker.drain()));

          yield* steer("steer-changed", composerSelection);
          const changed = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(steered, ["steer-changed"]);
          assert.equal(started.length, 1);
          assert.lengthOf(changed.attempts, 1);
          assert.equal(changed.runs[0]?.status, "running");
          assert.deepEqual(changed.runs[0]?.modelSelection, runSelection);
          assert.deepEqual(changed.thread.modelSelection, composerSelection);

          yield* steer("steer-reverted", runSelection);
          const reverted = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(steered, ["steer-changed", "steer-reverted"]);
          assert.lengthOf(reverted.attempts, 1);
          assert.deepEqual(reverted.thread.modelSelection, runSelection);

          const otherSelection = {
            instanceId: ProviderInstanceId.make("codex-work"),
            model: "other",
          };
          const sink = yield* EventSink.EventSinkV2;
          yield* sink.write({
            events: [
              {
                id: EventId.make("switched-away"),
                type: "thread.provider-switched",
                threadId,
                providerInstanceId: otherSelection.instanceId,
                occurredAt: yield* DateTime.now,
                payload: {
                  ...reverted.thread,
                  providerInstanceId: otherSelection.instanceId,
                  modelSelection: otherSelection,
                },
              },
            ],
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("preserve-active-model"),
            threadId,
            messageId: MessageId.make("message:preserve-active-model"),
            text: "preserve the active model",
            attachments: [],
            modelSelection: otherSelection,
            preserveActiveModel: true,
            deliveryIntent: "auto",
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "server",
          });
          yield* worker.drain();
          const preserved = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(steered.at(-1), "preserve the active model");
          assert.lengthOf(preserved.attempts, 1);
          assert.deepEqual(preserved.runs[0]?.modelSelection, runSelection);
          assert.deepEqual(preserved.thread.modelSelection, otherSelection);

          yield* steer("steer-back", runSelection);
          const back = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(steered, [
            "steer-changed",
            "steer-reverted",
            "preserve the active model",
            "steer-back",
          ]);
          assert.equal(back.thread.providerInstanceId, instanceId);
          assert.deepEqual(back.thread.modelSelection, runSelection);
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect("starts a steer that missed the turn on the saved next-turn selection", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { events, started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
        "steering-selection-follow-up",
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const first = started[0]!;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("steer"),
          threadId,
          messageId: MessageId.make("message:steer"),
          text: "late steer",
          attachments: [],
          modelSelection: composerSelection,
          dispatchMode: { type: "steer_active", targetRunId: first.runId },
          createdBy: "user",
          creationSource: "web",
        });
        const settled = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === first.runId &&
              event.payload.status === "waiting",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
        });
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: first.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(settled);
        yield* worker.drain();
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();

        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, []);
        assert.equal(started.length, 2);
        assert.equal(started[1]?.message.messageId, MessageId.make("message:steer"));
        assert.deepEqual(started[1]?.modelSelection, composerSelection);
        assert.deepEqual(projection.thread.modelSelection, composerSelection);
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect("separates an automatic maintenance request from a running worker", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { layer, startFirstTurn, steered } =
        yield* nextTurnSelectionHarness("worker-maintenance");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = yield* startFirstTurn;
        const messageId = MessageId.make("compact-worker");
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("compact-working-thread"),
          threadId,
          messageId,
          text: "/compact",
          attachments: [],
          deliveryIntent: "auto",
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "server",
        });
        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(
          projection.runs.find((run) => run.userMessageId === messageId)?.status,
          "queued",
        );
        assert.equal(
          projection.runs.find((run) => run.userMessageId !== messageId)?.status,
          "running",
        );
        assert.deepEqual(steered, []);
      }).pipe(Effect.provide(layer));
    }),
  ),
);
