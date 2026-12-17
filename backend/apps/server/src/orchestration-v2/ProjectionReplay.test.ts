import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { assert, it } from "vitest";
import * as projection from "./ProjectionLogic.ts";

const threadId = ThreadId.make("thread:preview-replay");
const runId = RunId.make("run:preview-replay");
const nodeId = NodeId.make("node:preview-replay");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-5.4" };
const driver = ProviderDriverKind.make("codex");
const now = DateTime.makeUnsafe("2026-12-17T00:00:00Z");
const common = { threadId, occurredAt: now };
const created = {
  ...common,
  id: EventId.make("event:preview-replay:created"),
  type: "thread.created",
  payload: {
    id: threadId,
    createdBy: "user",
    creationSource: "web",
    projectId: ProjectId.make("project:preview-replay"),
    title: "Preview thread",
    providerInstanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
  },
} as const satisfies OrchestrationV2DomainEvent;

const run = (status: OrchestrationV2Run["status"], ordinal = 1) =>
  ({
    ...common,
    runId,
    nodeId,
    driver,
    id: EventId.make(`event:preview-replay:run:${status}:${ordinal}`),
    type: "run.updated" as const,
    payload: {
      id: runId,
      threadId,
      ordinal,
      providerInstanceId,
      modelSelection,
      status,
      providerThreadId: null,
      userMessageId: MessageId.make("message:preview-replay:queued"),
      rootNodeId: nodeId,
      activeAttemptId: null,
      requestedAt: now,
      startedAt: null,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    },
  }) satisfies OrchestrationV2DomainEvent;

const turnItem = (ordinal: number) => ({
  id: TurnItemId.make(`item:preview-replay:${ordinal}`),
  threadId,
  runId,
  nodeId,
  ordinal,
  title: null,
  status: "completed" as const,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
});

const updated = (payload: OrchestrationV2TurnItem): OrchestrationV2DomainEvent => ({
  ...common,
  runId: payload.runId ?? undefined,
  id: EventId.make(`event:${payload.id}:updated`),
  type: "turn-item.updated",
  payload,
});

const history = (count: number): OrchestrationV2TurnItem[] =>
  Array.from({ length: count }, (_, ordinal) => ({
    ...turnItem(ordinal + 1),
    runId: null,
    nodeId: null,
    type: "assistant_message",
    messageId: MessageId.make(`message:history:${ordinal}`),
    text: `Historical item ${ordinal}`,
    streaming: false,
  }));

it("matches eager replay across queue cancellation, paired interrupts, and rollback", () => {
  const initial = projection.emptyProjection(created);
  const events: OrchestrationV2DomainEvent[] = [
    run("queued"),
    updated({
      ...turnItem(1),
      type: "user_message",
      messageId: MessageId.make("message:preview-replay:queued"),
      text: "Queued input",
      createdBy: "user",
      creationSource: "web",
      inputIntent: "queued_turn",
      attachments: [],
    }),
    updated({ ...turnItem(2), type: "run_interrupt_result", message: "Stopped" }),
    {
      ...common,
      runId,
      nodeId,
      driver,
      id: EventId.make("event:preview-replay:attempt"),
      type: "run-attempt.updated",
      payload: {
        id: RunAttemptId.make("attempt:preview-replay"),
        runId,
        attemptOrdinal: 1,
        rootNodeId: nodeId,
        providerInstanceId,
        providerThreadId: ProviderThreadId.make("provider-thread:preview-replay"),
        providerTurnId: null,
        reason: "initial",
        status: "superseded",
        startedAt: now,
        completedAt: now,
      },
    },
    updated({ ...turnItem(3), type: "run_interrupt_request", message: "Stopping" }),
    run("cancelled"),
    run("rolled_back"),
    updated({
      ...turnItem(4),
      type: "assistant_message",
      runId: null,
      nodeId: null,
      messageId: MessageId.make("message:preview-replay:standalone"),
      text: "Unattached",
      streaming: false,
    }),
  ];
  for (let length = 0; length <= events.length; length++) {
    const prefix = events.slice(0, length);
    const expected = prefix.reduce(projection.applyToProjection, initial);
    assert.deepEqual(projection.applyProjectionEvents(initial, prefix), expected);
  }
  const ids = (length: number) =>
    projection
      .applyProjectionEvents(initial, events.slice(0, length))
      .visibleTurnItems.map((row) => row.sourceItemId);
  assert.deepEqual(ids(4), [turnItem(1).id]);
  assert.deepEqual(ids(5), [turnItem(1).id, turnItem(2).id, turnItem(3).id]);
  assert.deepEqual(ids(6), [turnItem(2).id, turnItem(3).id]);
  assert.deepEqual(ids(7), []);
  assert.deepEqual(ids(8), [turnItem(4).id]);

  const persisted = projection.applyProjectionEvents(initial, events);
  assert.strictEqual(
    projection.applyProjectionEvents(persisted, [created]).visibleTurnItems,
    persisted.visibleTurnItems,
  );
});

it("derives visibility once for the whole replay instead of once per run transition", () => {
  const items = history(100);
  let filters = 0;
  const turnItems = new Proxy(items, {
    get(target, property, receiver) {
      if (property === "filter") filters += 1;
      return Reflect.get(target, property, receiver);
    },
  });
  const initial = { ...projection.emptyProjection(created), turnItems };
  const events = [run("queued"), run("running"), run("completed")];
  const before = events.reduce(projection.applyToProjection, initial);
  const eagerFilters = filters;
  filters = 0;
  const after = projection.applyProjectionEvents(initial, events);
  assert.deepEqual(after, before);
  assert.equal(filters * events.length, eagerFilters);
});
