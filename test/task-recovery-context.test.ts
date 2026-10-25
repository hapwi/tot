import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { seedTaskEvidence } from "./fixtures/task-evidence.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { taskRecoveryContext, affectsTaskRecovery } from "../src/task-recovery-context.ts";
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
  assert.match(policy.text, /never authorization/);
  assert.ok(Buffer.byteLength(policy.text) <= 12000);
  assert.equal(calls, 0);
});

test("only durable task changes refresh recovery instructions; cursor and usage events do not", () => {
  for (const key of [
    "workers:task",
    "goal:task",
    "stop:task",
    "chat-child-receipt:child",
    "ordered-work",
  ])
    assert.equal(affectsTaskRecovery(key), true);
  for (const key of [
    "chat-cursor:session",
    "run-usage:id",
    "provider-tool:delta",
    "chat-message-work:message",
  ])
    assert.equal(affectsTaskRecovery(key), false);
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

test("saved task changes refresh only at an idle boundary with no pending decision", async (t) => {
  const { store, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  let state = "idle",
    pending = false;
  t.mock.method(chat, "active", () => true);
  t.mock.method(chat, "session", () => ({ state }) as ChatProviderSession);
  t.mock.method(chat, "blockingPending", () => (pending ? [null!] : []));
  const refresh = t.mock.method(chat, "refreshInstructions", async () => {});
  store.set("stop:task", true);
  await Promise.resolve();
  assert.equal(refresh.mock.callCount(), 1);
  store.set("chat-cursor:session", 10);
  await Promise.resolve();
  assert.equal(refresh.mock.callCount(), 1);
  pending = true;
  store.set("stop:task", false);
  await Promise.resolve();
  assert.equal(refresh.mock.callCount(), 1);
  pending = false;
  state = "running";
  store.set("stop:task", true);
  await Promise.resolve();
  assert.equal(refresh.mock.callCount(), 1);
});
