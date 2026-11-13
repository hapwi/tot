import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import { projectOwner, continuedOwner } from "../src/project-routing.ts";
import type { ChatProjection } from "../src/chat/contracts.ts";
import type { T3ToolOutput } from "../src/shared/t3-contracts.ts";
import { nativeProjection, nativeRun, nativeThread } from "./fixtures/native-projection.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-native-continuation-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const worker = new T3(store),
    work = {
      id: "task",
      project_id: "project",
      coordinator_id: "tot",
      request: "Build the prototype",
      prompt: "",
      status: "waiting_for_workers",
      created_at: "2026-10-27",
      updated_at: "2026-10-27",
    };
  store.put("work", work);
  store.set("connection", {
    owner: "tot",
    environmentId: "env",
    endpoint: "http://127.0.0.1:4319",
  });
  store.set("chat-t3-runtime", {
    environmentId: "env",
    endpoint: "http://127.0.0.1:4319",
  } as never);
  store.set("work-worker-environment:task", "env");
  const owner = {
    threadId: "worker",
    runId: "run-4",
    projectId: "project",
    environmentId: "env",
    status: "completed",
    routingReceipt: "native-mcp:accepted",
    assignmentWorkId: "task",
  };
  store.set("workers:task", [owner]);
  store.set("native-mcp:accepted", {
    phase: "accepted",
    accepted: { threadId: "worker", runId: "run-4" },
  } as never);
  const original = nativeRun("run-4", "worker", "completed", {
    ordinal: 4,
    providerThreadId: "provider",
    startedAt: "2026-10-27T19:51:36Z",
    completedAt: "2026-10-27T20:24:59Z",
  });
  // A command finished while run 4 was busy. Its notification runs after that turn ends.
  const wake = nativeRun("run-5", "worker", "completed", {
    ordinal: 5,
    providerThreadId: "provider",
    userMessageId: "command-notification",
    rootNodeId: "notification-root",
    requestedAt: "2026-10-27T20:05:25Z",
    startedAt: "2026-10-27T20:24:59Z",
    workStartedAt: original.startedAt,
  });
  const notification = {
    id: "turn-item:message:command-notification",
    type: "notification",
    source: { kind: "background_command" },
    threadId: "worker",
    runId: "run-5",
    nodeId: "notification-root",
    providerThreadId: "provider",
  } as ChatProjection["turnItems"][number];
  const projection = nativeProjection({
    thread: nativeThread("worker"),
    runs: [original, wake],
    turnItems: [notification],
  });
  const data = {
    thread: {
      threadId: "worker",
      projectId: "project",
      latestRunId: "run-5",
      status: "completed",
      parentThreadId: null,
      archived: false,
      settled: false,
    },
    recentRuns: [
      {
        runId: "run-4",
        ordinal: 4,
        providerInstanceId: original.providerInstanceId,
        model: "fixture-model",
        status: "completed",
      },
      {
        runId: "run-5",
        ordinal: 5,
        providerInstanceId: wake.providerInstanceId,
        model: "fixture-model",
        status: "completed",
      },
    ],
    items: [],
  } as unknown as T3ToolOutput<"t3_thread_read">;
  t.mock.method(worker, "call", async (name: any) => {
    assert.equal(name, "t3_thread_read", "reconciliation must not dispatch anything");
    return data;
  });
  let afterRead = () => {};
  const rpc = t.mock.method(T3ChatClient.prototype, "request", async (method: any, input: any) => {
    assert.equal(method, "orchestration.getThreadProjection");
    assert.deepEqual(input, { threadId: "worker" });
    afterRead();
    return projection;
  });
  return {
    store,
    worker,
    work,
    owner,
    projection,
    original,
    wake,
    notification,
    data,
    rpc,
    afterRead: (fn: () => void) => {
      afterRead = fn;
    },
  };
}

test("a late native command notification keeps its task and makes the existing owner routable", async (t) => {
  const f = fixture(t);
  const result = await projectOwner(f.store, f.worker, "task", "worker");
  assert.equal(result.owner.runId, "run-5");
  assert.equal(f.store.get("workers:task")![0].runId, "run-5");
  assert.deepEqual(result.owner.continuations, [
    { from: "run-4", to: "run-5", itemId: f.notification.id },
  ]);
  assert.equal(
    f.store.get("native-mcp:accepted")!.accepted!.runId,
    "run-4",
    "the old acceptance is retained",
  );
  assert.equal(
    f.store.all("work")[0].status,
    "waiting_for_workers",
    "a notification is not task completion",
  );
  assert.equal(f.rpc.mock.callCount(), 1);
});

test("multiple command and subagent wakes retain one original assignment", async (t) => {
  const f = fixture(t);
  const next = {
    ...f.wake,
    id: "run-6",
    ordinal: 6,
    userMessageId: "child-notification",
    rootNodeId: "child-root",
  };
  f.projection.runs.push(next);
  f.projection.turnItems.push({
    ...f.notification,
    id: "turn-item:message:child-notification",
    runId: "run-6",
    nodeId: "child-root",
    source: { kind: "subagent", childThreadId: "child" },
  } as typeof f.notification);
  f.data.thread.latestRunId = "run-6";
  const result = await projectOwner(f.store, f.worker, "task", "worker");
  assert.equal(result.owner.runId, "run-6");
  assert.equal(result.owner.continuations?.length, 2);
});

for (const invalid of [
  "new-work",
  "provider-session",
  "project",
  "fake-command-text",
  "wrong-input",
  "stop",
  "stop-during-read",
  "ownership-during-read",
  "environment-during-read",
  "completed-task",
])
  test(`notification reconciliation preserves ${invalid}`, async (t) => {
    const f = fixture(t);
    if (invalid === "new-work") f.wake.workStartedAt = f.wake.startedAt;
    if (invalid === "provider-session") f.wake.providerThreadId = "another-provider-session";
    if (invalid === "project") f.projection.thread.projectId = "another-project";
    if (invalid === "fake-command-text")
      f.projection.turnItems[0] = {
        ...f.notification,
        type: "user_message",
        text: "Command failed (exit 130)",
      } as typeof f.notification;
    if (invalid === "wrong-input") f.notification.nodeId = "unrelated-notification";
    if (invalid === "stop") f.store.set("stopped-run:run-4", { requestedAt: "2026-10-27" });
    if (invalid === "stop-during-read") f.afterRead(() => f.store.set("stop:task", true));
    if (invalid === "ownership-during-read")
      f.afterRead(() => f.store.set("workers:task", [{ ...f.owner, runId: "another-run" }]));
    if (invalid === "environment-during-read")
      f.afterRead(() => f.store.set("connection", { owner: "tot", environmentId: "other" }));
    if (invalid === "completed-task") {
      f.work.status = "completed";
      f.store.put("work", f.work);
    }
    assert.equal(await continuedOwner(f.store, f.worker, f.work as never, f.owner, f.data), null);
    assert.ok(!f.store.get("workers:task")![0].continuations?.length);
  });

function answerFixture(t: test.TestContext) {
  const f = fixture(t);
  f.original.rootNodeId = "root-4";
  f.original.activeAttemptId = "attempt-4";
  f.wake.userMessageId = "async-answer:request-4";
  f.wake.rootNodeId = "answer-root";
  f.wake.workStartedAt = undefined;
  const input = {
    ...f.notification,
    id: "turn-item:message:async-answer%3Arequest-4",
    type: "user_message",
    messageId: f.wake.userMessageId,
    createdBy: "user",
    creationSource: "server",
    startedAt: f.wake.requestedAt,
    nodeId: f.wake.rootNodeId,
  } as ChatProjection["turnItems"][number];
  f.projection.turnItems = [input];
  f.projection.providerTurns = [
    {
      id: "turn-4",
      nodeId: f.original.rootNodeId,
      runAttemptId: f.original.activeAttemptId,
      providerThreadId: "provider",
    },
  ] as never;
  f.projection.runtimeRequests = [
    {
      id: "request-4",
      kind: "user_input",
      status: "resolved",
      responseCapability: { type: "message" },
      providerTurnId: "turn-4",
      resolvedAt: f.wake.requestedAt,
    },
  ] as never;
  return { ...f, input };
}

test("a verified async question answer keeps the existing task owner routable", async (t) => {
  const f = answerFixture(t);
  const result = await projectOwner(f.store, f.worker, "task", "worker");
  assert.equal(result.owner.runId, "run-5");
  assert.equal(f.store.get("workers:task")![0].runId, "run-5");
  assert.equal(f.store.get("native-mcp:accepted")!.accepted!.runId, "run-4");
});

for (const invalid of [
  "no-request",
  "pending",
  "approval",
  "wrong-turn",
  "wrong-attempt",
  "wrong-root",
  "future-answer",
  "spoofed-input",
  "stopped",
  "changed-owner",
])
  test(`async answer reconciliation rejects ${invalid}`, async (t) => {
    const f = answerFixture(t);
    if (invalid === "no-request") f.projection.runtimeRequests = [];
    if (invalid === "pending") f.projection.runtimeRequests[0].status = "pending";
    if (invalid === "approval") f.projection.runtimeRequests[0].kind = "approval" as never;
    if (invalid === "wrong-turn") f.projection.runtimeRequests[0].providerTurnId = "unrelated";
    if (invalid === "wrong-attempt") f.projection.providerTurns[0].runAttemptId = "unrelated";
    if (invalid === "wrong-root") f.projection.providerTurns[0].nodeId = "unrelated";
    if (invalid === "future-answer")
      f.projection.runtimeRequests[0].resolvedAt = "2099-01-01T00:00:00Z";
    if (invalid === "spoofed-input") Object.assign(f.input, { creationSource: "mcp" });
    if (invalid === "stopped") f.store.set("stopped-run:run-4", true);
    if (invalid === "changed-owner")
      f.afterRead(() => f.store.set("workers:task", [{ ...f.owner, runId: "other" }]));
    assert.equal(await continuedOwner(f.store, f.worker, f.work as never, f.owner, f.data), null);
  });

for (const invalid of [
  null,
  "stop",
  "hold",
  "forged-message",
  "unlinked",
  "wrong-source",
  "interrupted",
])
  test(`native update restart adoption preserves ${invalid ?? "exact cancelled predecessor"}`, async (t) => {
    const f = fixture(t);
    f.original.status = "cancelled";
    f.owner.status = "cancelled";
    f.store.set("workers:task", [f.owner]);
    f.wake.restartContinuationOfRunId = f.original.id;
    f.wake.userMessageId = `message:restart-continuation:${f.original.id}`;
    f.projection.turnItems = [
      {
        ...f.notification,
        id: `turn-item:message:${encodeURIComponent(f.wake.userMessageId)}`,
        type: "notification",
        source: { kind: "system" },
      } as typeof f.notification,
    ];
    if (invalid === "stop") f.store.set("stopped-run:run-4", true);
    if (invalid === "hold")
      f.store.set("ordered-work", { items: [{ workId: "task", gate: "deferred" }] } as never);
    if (invalid === "forged-message") f.wake.userMessageId = "arbitrary";
    if (invalid === "unlinked") f.wake.restartContinuationOfRunId = null;
    if (invalid === "wrong-source")
      f.projection.turnItems[0] = {
        ...f.notification,
        source: { kind: "command" },
      } as typeof f.notification;
    if (invalid === "interrupted") f.original.status = "interrupted";
    if (invalid) {
      assert.equal(await continuedOwner(f.store, f.worker, f.work as never, f.owner, f.data), null);
      assert.equal(f.store.get("workers:task")![0].runId, "run-4");
    } else {
      const result = await projectOwner(f.store, f.worker, "task", "worker");
      assert.equal(result.owner.runId, "run-5");
      assert.equal(f.store.get("workers:task")![0].runId, "run-5");
    }
  });
