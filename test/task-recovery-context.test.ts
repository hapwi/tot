import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { seedTaskEvidence } from "./fixtures/task-evidence.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { taskRecoveryContext } from "../src/task-recovery-context.ts";
import { providerInstructions } from "../src/provider/instructions.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import { associateRequest } from "../src/request-owner.ts";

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
  const bytes = Buffer.byteLength(policy.text);
  for (let index = 0; index < 20; index++) {
    store.put("work", {
      id: `turn-${index}`, project_id: "__workspace__", coordinator_id: "tot", status: "blocked",
      prompt: "", request: "Changed task state", created_at: "2026-10-25", updated_at: "2026-10-25",
    });
  }
  store.set("stop:task", true);
  store.set("ordered-work", { version: 1, items: [] });
  await Promise.resolve();
  assert.equal(refresh.mock.callCount(), 0);
  assert.equal(providerInstructions(store).hash, policy.hash);
  t.diagnostic(`Application instructions: ${bytes} bytes, unchanged across 20 work updates and a stop`);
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

test("a verbose recovery entry cannot crowd out another task's identity and stop", (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  for (const [id, updated] of [["verbose", "2026-10-25"], ["held", "2026-10-24"]]) {
    store.put("work", {
      id, project_id: "__workspace__", coordinator_id: "tot", status: "blocked",
      prompt: "", request: id, created_at: updated, updated_at: updated,
    });
    const note = id === "verbose" ? "決".repeat(160) : "Short note";
    store.set(`goal:${id}`, {
      workId: id, title: note, summary: note, next: [note, note],
      decisions: [note, note], risks: [note, note],
    });
    store.set(`workers:${id}`, [
      { environmentId: "owned", projectId: "project", threadId: `thread-${id}`, runId: `run-${id}` },
    ]);
  }
  store.set("stop:held", true);
  const capsule = taskRecoveryContext(store);
  const json = capsule.slice(capsule.indexOf("{"));
  const { tasks, incomplete } = JSON.parse(json);
  assert.ok(Buffer.byteLength(json) <= 2400);
  assert.equal(incomplete, true);
  assert.deepEqual(tasks.map((task: { taskId: string; gate: string | null; owners: {runId: string}[] }) => [
    task.taskId, task.gate, task.owners?.[0]?.runId,
  ]), [["verbose", null, "run-verbose"], ["held", "stopped", "run-held"]]);
});

test("recent continuations cannot crowd out an older stopped request in recovery", (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  const seed = (id: string, updated: string) => {
    store.put("work", {
      id, project_id: "__workspace__", coordinator_id: "tot", status: "blocked",
      prompt: "", request: id, created_at: updated, updated_at: updated,
    });
    store.set(`workers:${id}`, [{ environmentId: "owned", threadId: `thread-${id}`, runId: `run-${id}` }]);
    if (id !== "held") associateRequest(store, id, "active");
  };
  seed("held", "2026-11-01");
  for (let i = 0; i < 13; i++) seed(`followup-${i}`, "2026-11-02");
  store.set("stop:held", true);
  const capsule = taskRecoveryContext(store);
  const json = capsule.slice(capsule.indexOf("{"));
  const { tasks } = JSON.parse(json);
  assert.deepEqual(tasks.map((task: { taskId: string; gate: string; requestId: string }) => [
    task.taskId, task.requestId, task.gate,
  ]), [["active", "followup-12", null], ["held", "held", "stopped"]]);
  assert.ok(Buffer.byteLength(json) <= 2400);

  for (let i = 13; i < 48; i++) seed(`followup-${i}`, "2026-11-02");
  const bounded = taskRecoveryContext(store);
  const limited = JSON.parse(bounded.slice(bounded.indexOf("{")));
  assert.equal(limited.incomplete, true);
  assert.deepEqual(limited.tasks.map(({ taskId }: { taskId: string }) => taskId), ["active"]);
});

test("switching a native session's model or effort leaves the application policy byte-identical", (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  store.set("coordinator-backend", "tot-t3");
  const identities = [
    { providerId: "codex", modelId: "fixture-codex", effort: "high" },
    { providerId: "claudeAgent", modelId: "fixture-claude", effort: "low" },
    { providerId: "codex", modelId: "fixture-codex", effort: "medium" },
  ];
  const policies = identities.map((selection) => {
    store.set("chat-selection", selection);
    return providerInstructions(store).text;
  });
  assert.deepEqual(policies, [policies[0], policies[0], policies[0]]);
  assert.match(policies[0], /Preserve provider base policy/);
  t.diagnostic(`Native application policy: ${Buffer.byteLength(policies[0])} identical bytes across three selections`);
});
