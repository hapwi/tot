import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { seedTaskEvidence } from "./fixtures/task-evidence.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { reportWorker } from "../src/worker-reporting.ts";
import { taskRecoveryContext } from "../src/task-recovery-context.ts";
import { providerInstructions } from "../src/provider/instructions.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";

test("unfinished contract, owner, risks and next step survive a fresh provider context without any tool calls", (t) => {
  const { store, directory, worker: t3 } = coordinatorFixture(t, T3ChatCoordinator);
  let calls = 0;
  t.mock.method(t3, "call", async () => {
    calls++;
    throw new Error("No context fetch should occur");
  });
  store.set("coordinator-backend", "tot-t3");
  assert.equal(taskRecoveryContext(store), "", "ordinary chat has no extra recovery capsule");
  store.put("work", {
    id: "task",
    project_id: "__workspace__",
    coordinator_id: "tot",
    request: "Fix the booking flow",
    prompt: "",
    status: "blocked",
    created_at: "2026-10-25",
    updated_at: "2026-10-25",
  });
  const worker = {
    environmentId: "regular",
    projectId: "project",
    threadId: "accepted-owner",
    runId: "accepted-run",
    status: "completed",
  };
  store.set("workers:task", [worker]);
  seedTaskEvidence(store, "task", worker);
  store.set("goal:task", {
    workId: "task",
    projectId: "project",
    title: "Booking fix",
    summary: "Waiting on a device check",
    next: ["Check the Mac login"],
    decisions: ["Keep the existing login flow"],
    risks: ["Physical Mac remains unverified"],
    done: [],
    revisions: [],
    version: 1,
    createdAt: "2026-10-25",
  });
  store.set("stop:task", true);
  const capsule = taskRecoveryContext(store);
  assert.match(capsule, /accepted-owner/);
  assert.match(capsule, /Keep the existing login flow/);
  assert.match(capsule, /Physical Mac remains unverified/);
  assert.match(capsule, /"gate":"stopped"/);
  const reopened = new Store(directory);
  t.after(() => reopened.close());
  assert.equal(taskRecoveryContext(reopened), capsule);
  const policy = providerInstructions(reopened);
  assert.doesNotMatch(policy.text, /accepted-owner|Physical Mac remains unverified/);
  assert.match(policy.text, /kind=recovery/);
  assert.ok(Buffer.byteLength(policy.text) <= 12000);
  assert.equal(calls, 0);
});

test("unfinished native research restores its accepted child IDs without importing the result", (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  store.put("work", {
    id: "research",
    project_id: "__workspace__",
    coordinator_id: "tot",
    request: "Research the question",
    prompt: "",
    status: "waiting_for_workers",
    created_at: "2026-10-25",
    updated_at: "2026-10-25",
  });
  store.set("chat-child-receipt:child", {
    taskId: "child",
    sourceWorkId: "research",
    childThreadId: "accepted-child-thread",
    environmentId: "native",
    accepted: true,
    result: { summary: "PRIVATE RESULT" },
  });
  const capsule = taskRecoveryContext(store);
  assert.match(capsule, /accepted-child-thread/);
  assert.match(capsule, /"taskId":"child"/);
  assert.doesNotMatch(capsule, /PRIVATE RESULT/);
});

test("task changes never refresh application instructions; real preferences refresh only when idle", async (t) => {
  const { store, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  let state = "idle",
    pending = false;
  t.mock.method(chat, "active", () => true);
  t.mock.method(chat, "session", () => ({ state }) as ChatProviderSession);
  t.mock.method(chat, "blockingPending", () => (pending ? [null!] : []));
  const refresh = t.mock.method(chat, "refreshInstructions", async () => {});
  const policy = providerInstructions(store);
  store.set("stop:task", true);
  store.set("ordered-work", { version: 1, items: [] });
  await Promise.resolve();
  assert.equal(refresh.mock.callCount(), 0);
  assert.equal(providerInstructions(store).hash, policy.hash);
  store.set("preferences", { detailedReplies: true });
  await Promise.resolve();
  assert.equal(refresh.mock.callCount(), 1);
  pending = true;
  store.set("preferences", { detailedReplies: false });
  await Promise.resolve();
  assert.equal(refresh.mock.callCount(), 1);
  pending = false;
  state = "running";
  store.set("preferences", { detailedReplies: true });
  await Promise.resolve();
  assert.equal(refresh.mock.callCount(), 1);
});

test("completed multi-worker results remain available for follow-ups and fresh provider recovery", (t) => {
  const { store, directory, worker: t3 } = coordinatorFixture(t, T3ChatCoordinator);
  const call = t.mock.method(t3, "call", async () => {
    throw new Error("No repeated worker read");
  });
  store.put("work", {
    id: "finished",
    project_id: "__workspace__",
    coordinator_id: "tot",
    request: "Investigate both issues",
    prompt: "",
    status: "completed",
    created_at: "2026-11-01",
    updated_at: "2026-11-01",
  });
  const workers = ["one", "two"].map((id) => ({
    environmentId: "regular",
    projectId: "project",
    threadId: id,
    runId: `run-${id}`,
    status: "completed",
  }));
  store.set("workers:finished", workers);
  for (const worker of workers) {
    seedTaskEvidence(store, "finished", worker);
    reportWorker(
      store,
      {
        workId: "finished",
        rowId: "finished",
        environmentId: "regular",
        threadId: worker.threadId,
        runId: worker.runId,
      },
      {
        kind: "handoff-ready",
        summary: `Finding from ${worker.threadId}`,
        changedFiles: [`${worker.threadId}.ts`],
        checks: [{ command: `check ${worker.threadId}`, result: "passed" }],
        unfinished: [],
        proof: [],
        decisions: [`Decision ${worker.threadId}`],
        risks: [],
      },
    );
  }
  const capsule = taskRecoveryContext(store);
  assert.match(capsule, /Finding from one/);
  assert.match(capsule, /Finding from two/);
  assert.match(capsule, /run-one/);
  assert.match(capsule, /run-two/);
  assert.match(
    capsule,
    /unverified/,
    "a replacement report must not inherit older check verification",
  );
  assert.match(capsule, /Decision two/);
  const restored = JSON.parse(capsule.slice(capsule.indexOf("{"))).tasks[0].results;
  assert.deepEqual(
    restored.map((result: { threadId: string; runId: string; summary: string }) => [
      result.threadId,
      result.runId,
      result.summary,
    ]),
    [
      ["one", "run-one", "Finding from one"],
      ["two", "run-two", "Finding from two"],
    ],
  );
  assert.equal(
    taskRecoveryContext(store),
    capsule,
    "immediate follow-up retains identical evidence",
  );
  const reopened = new Store(directory);
  t.after(() => reopened.close());
  assert.equal(
    taskRecoveryContext(reopened),
    capsule,
    "restart and empty provider context restore persisted results",
  );
  assert.equal(call.mock.callCount(), 0);
});

test("recovery bounds long results and never substitutes an earlier run's finding", (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  store.put("work", {
    id: "large",
    project_id: "__workspace__",
    coordinator_id: "tot",
    request: "Large investigation",
    prompt: "",
    status: "blocked",
    created_at: "2026-11-01",
    updated_at: "2026-11-01",
  });
  const workers = ["a", "b", "c", "d"].map((id) => ({
    environmentId: "regular",
    projectId: "project",
    threadId: id,
    runId: `run-${id}`,
    status: "completed",
  }));
  store.set("workers:large", workers);
  for (const worker of workers)
    reportWorker(
      store,
      {
        workId: "large",
        rowId: "large",
        environmentId: "regular",
        threadId: worker.threadId,
        runId: worker.runId,
      },
      {
        kind: "handoff-ready",
        summary: `${worker.threadId}: ${"finding ".repeat(240)}`,
        changedFiles: Array.from({ length: 10 }, (_, i) => `${i}${"x".repeat(200)}`),
        checks: [],
        unfinished: [],
        proof: [],
      },
    );
  const capsule = taskRecoveryContext(store);
  assert.ok(Buffer.byteLength(capsule.slice(capsule.indexOf("{"))) <= 6000);
  assert.match(capsule, /"incomplete":true/);
  assert.match(capsule, /a: finding/);
  assert.match(capsule, /…/);
  store.set("workers:large", [{ ...workers[0], runId: "new-run", status: "running" }]);
  const fresh = taskRecoveryContext(store);
  assert.match(fresh, /new-run/);
  assert.doesNotMatch(fresh, /a: finding/);
  assert.match(fresh, /"results":\[\]/);
});
