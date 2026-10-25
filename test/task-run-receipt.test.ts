import test from "node:test";
import assert from "node:assert/strict";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { seedTaskEvidence } from "./fixtures/task-evidence.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { taskRunReceipt } from "../src/task-run-receipt.ts";

const work = (id: string) => ({
  id,
  project_id: "__workspace__",
  coordinator_id: "tot",
  request: "PRIVATE REQUEST",
  prompt: "PRIVATE PROMPT",
  result: "PRIVATE OUTPUT",
  error: "PRIVATE TOKEN",
  status: "blocked",
  created_at: "2026-10-25",
  updated_at: "2026-10-25",
});

test("a single receipt joins durable identity, routes, checks and recovery without content or network reads", (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  store.put("work", work("task"));
  store.put("work", work("revision"));
  store.put("work", work("unrelated"));
  store.set("work-goal:revision", "task");
  const worker = {
    environmentId: "regular",
    projectId: "project",
    threadId: "owner",
    runId: "run",
    status: "completed",
  };
  store.set("workers:task", [worker]);
  seedTaskEvidence(store, "task", worker, [
    { command: "PRIVATE COMMAND", result: "passed", note: "PRIVATE NOTE" },
  ]);
  store.set("worker-wake:retry", {
    key: "worker-wake:retry",
    workId: "task",
    phase: "retry-blocked",
    attempts: 10,
    error: "PRIVATE ERROR",
    failure: "exhausted",
  });
  const before = store.readRevision;
  const receipt = taskRunReceipt(store, "task")!;
  assert.equal(receipt.taskId, "task");
  assert.deepEqual([...receipt.requestIds].sort(), ["revision", "task"]);
  assert.equal(receipt.calls[0].tool, "t3_thread_launch");
  assert.deepEqual(receipt.checks[0].results, { passed: 1, failed: 0, notRun: 0 });
  assert.equal(receipt.retries[0].attempts, 10);
  assert.equal(receipt.usage.cost, null);
  assert.equal(receipt.rollbackPoint, null);
  assert.doesNotMatch(JSON.stringify(receipt), /PRIVATE|unrelated/);
  assert.equal(store.readRevision, before, "reading metadata writes nothing");
  assert.equal(taskRunReceipt(store, "task"), receipt, "unchanged reads reuse the projection");
  store.put("work", { ...work("revision"), status: "completed" });
  assert.notEqual(taskRunReceipt(store, "task"), receipt);
});

test("receipts bound long histories and explicitly disclose incomplete coverage", (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  store.put("work", work("task"));
  for (let n = 0; n < 40; n++) {
    const id = `revision-${n}`;
    store.put("work", work(id));
    store.set(`work-goal:${id}`, "task");
    const worker = {
      environmentId: "regular",
      projectId: "project",
      threadId: `owner-${n}`,
      runId: `run-${n}`,
      status: "completed",
    };
    store.set(`workers:${id}`, [worker]);
    seedTaskEvidence(store, id, worker);
  }
  const receipt = taskRunReceipt(store, "task")!;
  assert.equal(receipt.incomplete, true);
  assert.ok(Buffer.byteLength(JSON.stringify(receipt)) <= 6000);
  assert.equal(taskRunReceipt(store, "missing"), null);
});

test("native research child receipts retain exact identity without copying their output", (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  store.put("work", work("task"));
  store.set("chat-child-receipt:child", {
    taskId: "child",
    sourceWorkId: "task",
    childThreadId: "child-thread",
    environmentId: "native",
    accepted: true,
    result: { summary: "PRIVATE OUTPUT" },
  });
  store.set("chat-child-receipt:foreign", {
    taskId: "foreign",
    sourceWorkId: "other-task",
    accepted: true,
  });
  const receipt = taskRunReceipt(store, "task")!;
  assert.equal(receipt.children[0].taskId, "child");
  assert.equal(receipt.children[0].threadId, "child-thread");
  assert.equal(receipt.children[0].runId, null, "a child run ID is not invented");
  assert.equal(receipt.calls[0].tool, "delegate_task");
  assert.doesNotMatch(JSON.stringify(receipt), /PRIVATE|foreign/);
});

import { recordProviderTurnUsage } from "../src/run-usage.ts";
test("provider usage events are counted once with explicit main-agent and shared-run coverage", (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  store.put("work", { ...work("task"), thread_id: "thread", run_id: "run" });
  store.put("work", { ...work("another-task"), thread_id: "thread", run_id: "run" });
  store.set("work-source:task", { backend: "tot-t3", environmentId: "tot" } as never);
  const binding = { environmentId: "tot", threadId: "thread", runId: "run" };
  const turn = {
    id: "turn",
    tokenUsage: { inputTokens: 9000 },
    turnTokenUsage: {
      usageScope: "main_agent",
      usageStatus: "complete",
      inputTokens: 10,
      outputTokens: 4,
      hasSubagents: false,
    },
  };
  recordProviderTurnUsage(store, binding, turn);
  const revision = store.readRevision;
  recordProviderTurnUsage(store, binding, turn);
  assert.equal(store.readRevision, revision, "a repeated snapshot causes no write");
  const receipt = taskRunReceipt(store, "task")!;
  assert.equal(receipt.usage.turns, 1);
  assert.equal(receipt.usage.inputTokens, 10, "session-level totals are excluded");
  assert.equal(receipt.usage.outputTokens, 4);
  assert.equal(receipt.usage.sharedCoordinatorRuns, true);
  assert.equal(receipt.usage.cost, null);
});
