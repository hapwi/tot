import test from "node:test";
import assert from "node:assert/strict";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { seedTaskEvidence } from "./fixtures/task-evidence.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { TaskLifecycle } from "../src/task-lifecycle.ts";
import { retainTaskIdentity } from "../src/task-identity.ts";
import { workSummary } from "../src/work-summary.ts";
import { taskListStatus } from "../web/src/lib/task-presentation.ts";
import { changeTopics } from "../src/state-feed.ts";

function fixture(t: test.TestContext) {
  const f = coordinatorFixture(t, T3ChatCoordinator);
  const { store, worker } = f;
  const chat = new T3ChatCoordinator(store, worker, f.directory, "http://127.0.0.1:4317", () => {});
  t.after(() => {
    chat.taskLifecycle?.close();
    chat.close();
  });
  const selection = {
    providerId: "codex",
    providerTitle: "Codex",
    modelId: "model",
    modelTitle: "Model",
  };
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", "main");
  // Tot's own conversation is running a server-created unfinished-request check.
  store.set("chat-session:main", {
    backend: "tot-t3",
    id: "main",
    epoch: "epoch",
    environmentId: "env",
    threadId: "main",
    state: "running",
    activeInputId: "worker:notification",
    activeRunId: "private-run",
    selection,
    createdAt: "2026-10-26",
    updatedAt: "2026-10-26",
  });
  const row = {
    project_id: "project",
    coordinator_id: "tot",
    prompt: "",
    request: "Fix booking",
    status: "blocked",
    run_id: "old-run",
    created_at: "2026-10-26",
    updated_at: "2026-10-26",
  };
  for (const id of ["task", "followup", "other"]) store.put("work", { ...row, id });
  store.put("work", { ...row, id: "control", status: "running", run_id: "private-run" });
  store.set("work-goal:followup", "task");
  store.set("work-source:task", {
    backend: "tot-t3",
    sessionId: "main",
    epoch: "epoch",
    environmentId: "env",
    threadId: "main",
    runId: "old-run",
  });
  store.set("provider-input:task", {
    id: "task",
    workId: "task",
    sessionId: "main",
    phase: "terminal",
    kind: "user",
    status: "completed",
    nativeClient: true,
    runId: "old-run",
    createdAt: "2026-10-26",
  });
  store.set("work-source:control", {
    backend: "tot-t3",
    sessionId: "main",
    epoch: "epoch",
    environmentId: "env",
    threadId: "main",
    runId: "private-run",
    messageId: "notification",
  });
  store.set("provider-input:worker:notification", {
    id: "worker:notification",
    workId: "control",
    sessionId: "main",
    phase: "accepted",
    kind: "tool-result",
    runId: "private-run",
    createdAt: "2026-10-26",
  });
  store.set("work-kind:control", "request-control");
  // The check concerns only the follow-up request, which is still pending.
  store.set("chat-request-control:control", "review-run");
  store.set(
    "chat-request-review:main:review-run" as never,
    { sessionId: "main", epoch: "epoch", runId: "review-run", workIds: ["followup"] } as never,
  );
  store.set(
    "chat-retained-request:followup" as never,
    {
      workId: "followup",
      sessionId: "main",
      epoch: "epoch",
      threadId: "main",
      runId: "old-run",
      retained: true,
      status: "pending",
      reason: null,
      revision: 1,
    } as never,
  );
  store.set("work-source:followup", {
    backend: "tot-t3",
    sessionId: "main",
    epoch: "epoch",
    environmentId: "env",
    threadId: "main",
    runId: "old-run",
  });
  const accepted = {
    environmentId: "env",
    projectId: "project",
    threadId: "worker",
    runId: "worker-run",
    status: "completed",
  };
  store.set("workers:task", [accepted]);
  store.set("work-worker-environment:task", "env");
  store.set("connection", { environmentId: "env" });
  store.set("discovery", { projects: [{ id: "project", workspaceRoot: "/project" }] });
  seedTaskEvidence(store, "task", accepted);
  retainTaskIdentity(store, "task");
  chat.synchronized = true;
  chat.taskLifecycle = new TaskLifecycle(store, worker);
  t.mock.method(chat.rpc, "request", async (method: any) => {
    assert.equal(method, "orchestration.getThreadProjection");
    return {
      thread: { id: "main" },
      runs: [{ id: "private-run", userMessageId: "notification", status: "running" }],
    };
  });
  let afterRead = () => {};
  const calls: string[] = [];
  t.mock.method(worker, "call", async (name: any) => {
    calls.push(name);
    if (name === "t3_pending_request_list") return { requestIds: [] };
    if (name === "t3_queue_list") return { items: [], nextCursor: null };
    assert.equal(
      name,
      "t3_thread_read",
      "task bookkeeping must never launch or send work to a project thread",
    );
    afterRead();
    return {
      thread: {
        threadId: "worker",
        projectId: "project",
        latestRunId: "worker-run",
        activeRunId: null,
        pendingRequestCount: 0,
      },
      recentRuns: [{ runId: "worker-run", status: "completed" }],
      items: [
        {
          itemId: "result",
          runId: "worker-run",
          sourceThreadId: "worker",
          type: "assistant_message",
          createdBy: "agent",
          visibility: "local",
          status: "completed",
          text: "Booking fixes are pushed",
          textTruncated: false,
          nextTextOffset: null,
        },
      ],
    };
  });
  const args = {
    workId: "task",
    status: "completed",
    evidence: "Inspected the accepted booking fixes",
    results: [{ threadId: "worker", runId: "worker-run", itemId: "result" }],
    review: { kind: "user-test", needs: "Review the updated booking flow" },
  };
  const execution = { workId: "task", sourceWorkId: "control", coordinatorRunId: "private-run" };
  return {
    ...f,
    chat,
    args,
    execution,
    calls,
    afterRead: (fn: () => void) => {
      afterRead = fn;
    },
  };
}

test("Tot privately moves its retained task to review without acquiring project execution", async (t) => {
  const f = fixture(t);
  const original = f.store.get("work-source:task");
  const accepted = f.store.get("workers:task");
  assert.throws(() => f.chat.source(f.execution), /ownership transfer/);
  await f.chat.tool("main", "tot_outcome", f.args);
  assert.deepEqual(f.store.get("provider-outcome:task")?.review, f.args.review);
  assert.ok(f.store.get("provider-outcome:task")?.results?.[0].textHash);
  assert.equal(f.chat.work("task").status, "completed");
  assert.equal(f.chat.work("control").status, "running");
  assert.deepEqual(f.store.get("workers:task"), accepted);
  assert.deepEqual(f.store.get("work-source:task"), original);
  assert.throws(() => f.chat.source(f.execution), /ownership transfer/);
  assert.ok(f.calls.length > 0);
});

test("a completed read-only inspection leaves Checking after private assessment with a real background input ID", async (t) => {
  const f = fixture(t);
  f.store.db.prepare("UPDATE work SET status='waiting_for_workers' WHERE id='task'").run();
  const { review: _review, ...args } = f.args;
  await f.chat.tool("main", "tot_outcome", args);
  assert.equal(f.chat.work("task").status, "completed");
  assert.equal(
    workSummary(f.store, [], Date.now(), true).items.find((item) => item.id === "task")?.state,
    "done",
  );
  assert.equal(f.chat.work("control").status, "running");
  assert.throws(() => f.chat.source(f.execution), /ownership transfer/);
});

for (const invalid of [
  "scope",
  "epoch",
  "hold",
  "stop",
  "results",
  "changed-scope",
  "changed-worker",
  "release",
  "input-owner",
  "input-session",
  "input-run",
])
  test(`private task assessment preserves ${invalid} boundaries`, async (t) => {
    const f = fixture(t);
    if (invalid === "scope")
      f.store.set(
        "chat-request-review:main:review-run" as never,
        { sessionId: "main", epoch: "epoch", runId: "review-run", workIds: ["other"] } as never,
      );
    if (invalid === "epoch")
      f.store.set("chat-session:main", { ...f.store.get("chat-session:main")!, epoch: "new" });
    if (invalid === "hold")
      f.store.set("ordered-work", { items: [{ workId: "task", gate: "deferred" }] });
    if (invalid === "stop") f.store.set("stop:task", true);
    if (invalid === "results") f.args.results = [];
    if (invalid === "changed-scope")
      f.afterRead(() =>
        f.store.set(
          "chat-request-review:main:review-run" as never,
          { sessionId: "main", epoch: "epoch", runId: "review-run", workIds: ["other"] } as never,
        ),
      );
    if (invalid === "changed-worker")
      f.afterRead(() =>
        f.store.set("workers:task", [{ ...f.store.get("workers:task")![0], runId: "another-run" }]),
      );
    if (invalid === "release") f.store.set("release-required:task", true);
    if (invalid.startsWith("input-")) {
      const key = "provider-input:worker:notification";
      const field =
        invalid === "input-owner" ? "workId" : invalid === "input-session" ? "sessionId" : "runId";
      f.store.set(key, { ...f.store.get(key)!, [field]: "unrelated" });
    }
    await assert.rejects(f.chat.tool("main", "tot_outcome", f.args));
    assert.equal(f.store.get("provider-outcome:task"), null);
    assert.equal(f.chat.work("task").status, "blocked");
  });

function overrideRequest(f: ReturnType<typeof fixture>) {
  const evidence = "Override the task status as requested";
  f.store.db.prepare("UPDATE work SET request=? WHERE id='followup'").run(evidence);
  f.store.set("work-source:followup", {
    backend: "tot-t3",
    sessionId: "main",
    epoch: "epoch",
    environmentId: "env",
    threadId: "main",
    runId: "user-run",
  });
  f.store.set("provider-input:followup", {
    id: "followup",
    workId: "followup",
    sessionId: "main",
    nativeClient: true,
    kind: "user",
    phase: "terminal",
    status: "completed",
    runId: "user-run",
    createdAt: "2026-10-26",
  });
  return {
    taskId: "task",
    action: "override-status",
    userWorkId: "followup",
    evidence,
    reason: "The user chose this task status",
    revision: 0,
    requestId: "status-override",
    status: "ready-to-test",
  };
}

test("an explicit user override can choose every displayed status despite stops and missing worker evidence", async (t) => {
  const f = fixture(t);
  assert.ok(changeTopics("settings", "task-status:task").includes("workSummary"));
  const input = overrideRequest(f);
  f.store.set("stop:task", true);
  f.store.set("release-required:task", true);
  f.store.set("ordered-work", { items: [{ workId: "task", gate: "deferred" }] });
  const workers = f.store.get("workers:task");
  let revision = 0;
  for (const status of [
    "needs-input",
    "working",
    "checking",
    "queued",
    "ready-to-test",
    "blocked",
    "failed",
    "partial",
    "held",
    "done",
    "shipped",
    "budget-wait",
  ]) {
    const read = (await f.chat.tool("main", "tot_task_activity", {
      taskId: "task",
      action: "read",
    })) as { revision: number; statusRevision: number };
    assert.equal(read.revision, 0);
    assert.equal(read.statusRevision, revision);
    const command = {
      ...input,
      status,
      revision: read.statusRevision,
      requestId: `override-${status}`,
    };
    await f.chat.tool("main", "tot_task_activity", command);
    await f.chat.tool("main", "tot_task_activity", command);
    const item = workSummary(f.store, [], Date.now(), true).items.find(
      (item) => item.id === "task",
    )!;
    assert.equal(item.state, status);
    assert.ok(item.statusOverride);
    assert.equal(taskListStatus(item).label, status === "ready-to-test" ? "In review" : item.label);
    assert.equal(item.observedStatus?.state, "held");
    assert.equal(f.store.get("task-status:task")?.revision, ++revision);
  }
  await f.chat.tool("main", "tot_task_activity", {
    ...input,
    action: "clear-status",
    revision,
    requestId: "clear-status",
  });
  const item = workSummary(f.store, [], Date.now(), true).items.find((item) => item.id === "task")!;
  assert.equal(item.state, "held");
  assert.equal(item.statusOverride, undefined);
  assert.deepEqual(f.store.get("workers:task"), workers);
  assert.equal(f.chat.work("task").status, "blocked");
  assert.equal(f.store.get("stop:task"), true);
  assert.equal(f.store.get("ordered-work")?.items[0].gate, "deferred");
  assert.equal(f.store.get("provider-outcome:task"), null);
  assert.equal(f.store.get("task-user-acceptance:task"), null);
  assert.deepEqual(f.store.get("release-events", []), []);
  assert.deepEqual(f.calls, [], "a display override never asks a project worker to act or verify");
});

for (const invalid of ["user", "quote", "scope", "revision", "changed-scope"])
  test(`a task status override rejects ${invalid} without genuine current user authority`, async (t) => {
    const f = fixture(t);
    const input = overrideRequest(f);
    if (invalid === "user") input.userWorkId = "control";
    if (invalid === "quote") input.evidence = "Invented user instruction";
    if (invalid === "scope")
      f.store.set(
        "chat-request-review:main:review-run" as never,
        { sessionId: "main", epoch: "epoch", runId: "review-run", workIds: ["other"] } as never,
      );
    if (invalid === "revision") input.revision = 99;
    if (invalid === "changed-scope")
      t.mock.method(f.chat.rpc, "request", async () => {
        f.store.set(
          "chat-request-review:main:review-run" as never,
          { sessionId: "main", epoch: "epoch", runId: "review-run", workIds: ["other"] } as never,
        );
        return {
          thread: { id: "main" },
          runs: [{ id: "private-run", userMessageId: "notification", status: "running" }],
        };
      });
    await assert.rejects(f.chat.tool("main", "tot_task_activity", input));
    assert.equal(f.store.get("task-status:task"), null);
  });

test("Tot's own conversation can override a stopped task without acquiring its execution", async (t) => {
  const f = fixture(t);
  const input = overrideRequest(f);
  const main = f.coordinator;
  main.synchronized = true;
  f.store.set("stop:task", true);
  const session = f.store.get("chat-session:main")!;
  f.store.set("chat-session:main", {
    ...session,
    state: "running",
    activeInputId: "followup",
    activeRunId: "user-run",
  });
  f.store.db
    .prepare("UPDATE work SET status='running',run_id='user-run' WHERE id='followup'")
    .run();
  f.store.set("provider-input:followup", {
    ...f.store.get("provider-input:followup")!,
    phase: "accepted",
  });
  f.store.set("work-source:followup", {
    ...f.store.get("work-source:followup")!,
    messageId: "user-message",
  });
  t.mock.method(main.rpc, "request", async () => ({
    thread: { id: "main" },
    runs: [{ id: "user-run", userMessageId: "user-message", status: "running" }],
  }));
  await main.tool("main", "tot_task_activity", input);
  assert.equal(f.store.get("task-status:task")?.state, "ready-to-test");
  assert.equal(f.store.get("stop:task"), true);
  assert.equal(f.store.get("provider-outcome:task"), null);
});

test("task status controls do not need a completed assignment's execution ownership", async (t) => {
  const f = fixture(t);
  const input = overrideRequest(f);
  f.store.set("provider-input:worker:notification", {
    ...f.store.get("provider-input:worker:notification")!,
    assignmentWorkId: "task",
  });
  f.store.db.prepare("UPDATE work SET status='completed' WHERE id='task'").run();
  assert.throws(() => f.chat.source(f.execution), /ownership transfer/);
  await f.chat.tool("main", "tot_tasks", {});
  const read = await f.chat.tool("main", "tot_task_activity", { taskId: "task" });
  assert.ok(read);
  await f.chat.tool("main", "tot_task_activity", input);
  assert.equal(f.store.get("task-status:task")?.state, "ready-to-test");
  assert.throws(() => f.chat.source(f.execution), /ownership transfer/);
});

test("a displayed Done override does not hide a real running worker", async (t) => {
  const f = fixture(t);
  const input = overrideRequest(f);
  f.store.set("workers:task", [{ ...f.store.get("workers:task")![0], status: "running" }]);
  await f.chat.tool("main", "tot_task_activity", { ...input, status: "done" });
  const item = workSummary(f.store, [], Date.now(), true).items.find((item) => item.id === "task")!;
  assert.equal(item.state, "done");
  assert.equal(item.isWorking, true);
  assert.equal(item.threads[0]?.status, "running");
  assert.deepEqual(f.calls, []);
});

test("a set status lapses once the user asks for more work on the task", async (t) => {
  const f = fixture(t);
  const input = overrideRequest(f);
  await f.chat.tool("main", "tot_task_activity", { ...input, status: "ready-to-test" });
  const before = workSummary(f.store, [], Date.now(), true).items.find(
    (item) => item.id === "task",
  )!;
  assert.equal(before.state, "ready-to-test");
  const [work] = f.store.all("work", "id=?", "task");
  f.store.put("work", {
    ...work!,
    id: "follow-up",
    request: "Also fix the footer",
    created_at: new Date(Date.now() + 1000).toISOString(),
  });
  f.store.set("work-goal:follow-up", "task");
  const after = workSummary(f.store, [], Date.now(), true).items.find(
    (item) => item.id === "task",
  )!;
  assert.equal(after.statusOverride ?? null, null);
});
