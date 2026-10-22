import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import { updateTaskActivity } from "../src/task-activity.ts";
import { workSummary } from "../src/work-summary.ts";
import { retainTaskIdentity } from "../src/task-identity.ts";
import { providerInstructions } from "../src/provider/instructions.ts";
import { StateFeed, type StateProjector } from "../src/state-feed.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-task-activity-"));
  const store = new Store(directory),
    t3 = new T3(store);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const at = new Date().toISOString();
  store.put("work", {
    id: "source",
    project_id: "__workspace__",
    coordinator_id: "chat",
    request: "Reconcile task and thread status",
    prompt: "",
    status: "running",
    thread_id: "chat",
    run_id: "run",
    activity: "[]",
    created_at: at,
    updated_at: at,
  });
  store.set("work-source:source", {
    backend: "tot-t3",
    sessionId: "session",
    epoch: "epoch",
    environmentId: "native",
    threadId: "chat",
    runId: "run",
  });
  store.set("provider-input:source", {
    id: "source",
    workId: "source",
    sessionId: "session",
    kind: "user",
    phase: "accepted",
    runId: "run",
    createdAt: at,
  });
  store.set("chat-current-session", "session");
  store.set("chat-session:session", {
    id: "session",
    state: "running",
    activeRunId: "run",
    epoch: "epoch",
    environmentId: "native",
    threadId: "chat",
  });
  const items = ["reconcile", "release", "held"].map((id) => ({
    id,
    title: id,
    request: id,
    finishCriteria: id,
    gate: id === "held" ? "deferred" : "continue",
    completion: "outcome",
    workId: null,
    revision: 1,
    delivery: null,
  }));
  store.set("ordered-work", { version: 1, items });
  t3.roles = {
    provider: { source: () => ({ assertCurrent() {}, async verify() {} }) },
  } as unknown as NonNullable<T3["roles"]>;
  const binding = { workId: "source", coordinatorRunId: "run" };
  const input = {
    taskId: "ordered:reconcile",
    action: "working",
    requestId: "start",
    revision: 0,
    evidence: "Reconcile task and thread status",
    reason: "Inspecting completed threads",
  } as const;
  const rows = (s = store) => workSummary(s).items;
  return { store, directory, t3, binding, input, rows };
}
test("explicit direct activity affects only its task without manufacturing work or workers", async (t) => {
  const f = fixture(t);
  assert.equal(f.rows().find((row) => row.id === f.input.taskId)?.state, "queued");
  const receipt = await updateTaskActivity(f.store, f.t3, f.binding, f.input);
  const task = f.rows().find((row) => row.id === f.input.taskId)!;
  assert.deepEqual(
    [task.state, task.isWorking, task.threadId, task.workIds, task.threads],
    ["working", true, null, [], []],
  );
  assert.equal(f.rows().find((row) => row.id === "ordered:release")?.state, "queued");
  assert.equal(f.rows().find((row) => row.id === "ordered:held")?.state, "held");
  assert.equal(f.store.all("work").length, 1);
  assert.deepEqual(await updateTaskActivity(f.store, f.t3, f.binding, f.input), receipt);
  await assert.rejects(
    updateTaskActivity(f.store, f.t3, f.binding, { ...f.input, reason: "changed" }),
    /different content/,
  );
  const reopened = new Store(f.directory);
  t.after(() => reopened.close());
  assert.equal(f.rows(reopened).find((row) => row.id === f.input.taskId)?.state, "working");
  reopened.set("provider-input:source", {
    ...reopened.get("provider-input:source"),
    phase: "terminal",
  });
  assert.equal(f.rows(reopened).find((row) => row.id === f.input.taskId)?.state, "queued");
});
test("activity loses authority on source, run, epoch, target revision and manual gates", async (t) => {
  const f = fixture(t);
  await updateTaskActivity(f.store, f.t3, f.binding, f.input);
  const source = f.store.get("work-source:source")!;
  f.store.set("work-source:source", { ...source, runId: "other" });
  assert.equal(f.rows().find((row) => row.id === f.input.taskId)?.state, "queued");
  f.store.set("work-source:source", source);
  const session = f.store.get("chat-session:session")!;
  f.store.set("chat-session:session", { ...session, state: "unverified" });
  assert.equal(f.rows().find((row) => row.id === f.input.taskId)?.state, "queued");
  f.store.set("chat-session:session", session);
  f.store.set("stop:source", { reason: "stop" });
  assert.equal(f.rows().find((row) => row.id === f.input.taskId)?.state, "queued");
  f.store.set("stop:source", null);
  const plan = f.store.get("ordered-work")!;
  plan.items[0].gate = "stopped";
  f.store.set("ordered-work", plan);
  assert.equal(f.rows().find((row) => row.id === f.input.taskId)?.state, "held");
  await assert.rejects(
    updateTaskActivity(f.store, f.t3, f.binding, { ...f.input, requestId: "held", revision: 1 }),
    /Holds/,
  );
});
test("guarded rename preserves task history and stale revisions cannot overwrite it", async (t) => {
  const f = fixture(t);
  const plan = f.store.get("ordered-work");
  await updateTaskActivity(f.store, f.t3, f.binding, {
    ...f.input,
    action: "rename",
    title: "Reconcile task status",
  });
  assert.equal(f.rows().find((row) => row.id === f.input.taskId)?.title, "Reconcile task status");
  assert.deepEqual(f.store.get("ordered-work"), plan);
  await assert.rejects(
    updateTaskActivity(f.store, f.t3, f.binding, { ...f.input, requestId: "stale" }),
    /revision/,
  );
  await assert.rejects(
    updateTaskActivity(f.store, f.t3, f.binding, {
      ...f.input,
      requestId: "foreign",
      evidence: "unrelated request",
    }),
    /evidence/,
  );
});

test("one live worker advancing two tasks shows both Working while unrelated tasks stay idle and ownership stays unique", async (t) => {
  const f = fixture(t);
  const at = new Date().toISOString();
  f.store.set("connection", { environmentId: "regular", endpoint: "http://127.0.0.1:3773" });
  f.store.set("discovery", {
    projects: [
      { id: "tot", title: "Tot" },
      { id: "app", title: "App" },
    ],
  });
  for (const id of ["taskA"])
    f.store.put("work", {
      id,
      project_id: "tot",
      coordinator_id: "chat",
      request: `Do ${id}`,
      prompt: "",
      status: "waiting_for_workers",
      thread_id: "chat",
      run_id: `run-${id}`,
      activity: "[]",
      created_at: at,
      updated_at: at,
    });
  f.store.set("workers:taskA", [
    {
      environmentId: "regular",
      threadId: "shared-thread",
      runId: "r1",
      projectId: "tot",
      status: "running",
    },
  ]);
  retainTaskIdentity(f.store, "taskA");
  const row = (id: string) => f.rows().find((item) => item.id === id)!;
  assert.deepEqual([row("taskA").state, row("ordered:reconcile").state], ["working", "queued"]);
  const input = {
    ...f.input,
    taskId: "ordered:reconcile",
    requestId: "second-task",
    workerThreadId: "shared-thread",
  };
  await assert.rejects(
    updateTaskActivity(f.store, f.t3, f.binding, { ...input, workerThreadId: "not-a-worker" }),
    /live accepted worker thread/,
  );
  await updateTaskActivity(f.store, f.t3, f.binding, input);
  assert.deepEqual(
    [
      row("taskA").state,
      row("taskA").isWorking,
      row("ordered:reconcile").state,
      row("ordered:reconcile").isWorking,
    ],
    ["working", true, "working", true],
    "both tasks are advanced by the one worker",
  );
  assert.equal(row("ordered:release").state, "queued", "an unrelated queued task stays idle");
  assert.equal(row("ordered:held").state, "held", "a held task stays held");
  assert.equal(f.store.all("work").length, 2, "no work row was created for the second task");
  assert.deepEqual(
    f.store.get("workers:taskA", []).map((worker) => worker.threadId),
    ["shared-thread"],
  );
  // The coordinator going idle does not end it; only the worker stopping does.
  f.store.set("chat-session:session", { ...f.store.get("chat-session:session")!, state: "idle" });
  assert.equal(row("ordered:reconcile").state, "working");
  f.store.set("workers:taskA", [{ ...f.store.get("workers:taskA", [])[0], status: "completed" }]);
  assert.equal(row("ordered:reconcile").isWorking, false);
  f.store.set("workers:taskA", [{ ...f.store.get("workers:taskA", [])[0], status: "running" }]);
  f.store.set("stop:taskA", { requestedAt: at, completed: true });
  assert.equal(
    row("ordered:reconcile").state === "working",
    false,
    "a stopped worker never shows activity",
  );
});

test("a worker shows a task Working only in that task's own authorized project and only as a verified continuation", async (t) => {
  const f = fixture(t);
  const at = new Date().toISOString();
  f.store.set("connection", { environmentId: "regular", endpoint: "http://127.0.0.1:3773" });
  f.store.set("discovery", { projects: [{ id: "tot", title: "Tot" }] });
  f.store.put("work", {
    id: "taskA",
    project_id: "tot",
    coordinator_id: "chat",
    request: "Do taskA",
    prompt: "",
    status: "waiting_for_workers",
    thread_id: "chat",
    run_id: "run-taskA",
    activity: "[]",
    created_at: at,
    updated_at: at,
  });
  const worker = {
    environmentId: "regular",
    threadId: "shared-thread",
    runId: "r2",
    projectId: "tot",
    status: "running",
  };
  f.store.set("workers:taskA", [worker]);
  retainTaskIdentity(f.store, "taskA");
  const ask = (workerThreadId: string, requestId: string) =>
    updateTaskActivity(f.store, f.t3, f.binding, {
      ...f.input,
      taskId: "ordered:reconcile",
      requestId,
      workerThreadId,
    });
  f.store.set("ordered-work", {
    version: 1,
    items: f.store
      .get("ordered-work")!
      .items.map((item) => (item.id === "reconcile" ? { ...item, projectIds: ["app"] } : item)),
  });
  await assert.rejects(
    ask("shared-thread", "wrong-project"),
    /accepted continuation in this task's project/,
  );
  f.store.set("ordered-work", {
    version: 1,
    items: f.store
      .get("ordered-work")!
      .items.map((item) => (item.id === "reconcile" ? { ...item, projectIds: ["tot"] } : item)),
  });
  f.store.set("workers:taskA", [{ ...worker, previousRunId: "r1" }]);
  await assert.rejects(ask("shared-thread", "unverified"), /accepted continuation/);
  f.store.set("workers:taskA", [
    {
      ...worker,
      previousRunId: "r1",
      continuations: [{ from: "r1", to: "r2", itemId: "item", messageId: "m" }],
    },
  ]);
  await ask("shared-thread", "verified");
  assert.equal(f.rows().find((row) => row.id === "ordered:reconcile")?.state, "working");
  // The receipt is bound to its project: the same thread under another project is not it.
  f.store.set("workers:taskA", [{ ...f.store.get("workers:taskA", [])[0], projectId: "app" }]);
  assert.equal(f.rows().find((row) => row.id === "ordered:reconcile")?.state, "queued");
});

test("finished direct work is recorded done for its exact revision and never from a worker or shipment", async (t) => {
  const f = fixture(t);
  const row = (id = "ordered:reconcile") => f.rows().find((item) => item.id === id)!;
  const done = {
    ...f.input,
    action: "done",
    requestId: "finish",
    reason: "Read both threads and confirmed their statuses",
  } as const;
  await updateTaskActivity(f.store, f.t3, f.binding, done);
  assert.deepEqual([row().state, row().isWorking, row().result], ["done", false, done.reason]);
  assert.equal(row("ordered:release").state, "queued");
  assert.doesNotMatch(providerInstructions(f.store).text, /"id":"reconcile"/);
  await assert.rejects(
    updateTaskActivity(f.store, f.t3, f.binding, {
      ...f.input,
      requestId: "again",
      revision: 1,
    }),
    /completed scope/,
  );
  await updateTaskActivity(f.store, f.t3, f.binding, {
    ...f.input,
    action: "rename",
    requestId: "rename",
    revision: 1,
    title: "Task status reconciled",
  });
  assert.equal(row().state, "done");
  const plan = f.store.get("ordered-work")!;
  plan.items[0].revision++;
  f.store.set("ordered-work", plan);
  assert.equal(row().state, "queued");
  await assert.rejects(
    updateTaskActivity(f.store, f.t3, f.binding, {
      ...done,
      taskId: "ordered:held",
      requestId: "held",
      revision: 0,
      evidence: "Reconcile task and thread status",
    }),
    /unheld direct/,
  );
  plan.items[1].completion = "shipment";
  f.store.set("ordered-work", plan);
  await assert.rejects(
    updateTaskActivity(f.store, f.t3, f.binding, {
      ...done,
      taskId: "ordered:release",
      requestId: "ship",
      revision: 0,
    }),
    /unheld direct/,
  );
});

test("resuming a held task retains its identity and associates a replacement without old terminal proof", async (t) => {
  const f = fixture(t);
  const source = f.store.all("work", "id=?", "source")[0];
  f.store.put("work", { ...source, request: "Resume the README task" });
  f.store.put("work", { ...source, id: "readme", request: "Improve README", status: "blocked" });
  f.store.put("work", { ...source, id: "replacement", request: "Continue README" });
  f.store.set("workers:readme", [
    {
      threadId: "old",
      runId: "old-run",
      environmentId: "regular",
      projectId: "tot",
      status: "failed",
    },
  ]);
  f.store.set("workers:replacement", [
    {
      threadId: "new",
      runId: "new-run",
      environmentId: "regular",
      projectId: "tot",
      status: "running",
    },
  ]);
  f.store.set("connection", { environmentId: "regular" });
  f.store.set("discovery", { projects: [{ id: "tot", title: "Tot" }] });
  retainTaskIdentity(f.store, "readme");
  const identity = f.store.get("task-identity:readme");
  const workers = f.store.get("workers:readme");
  const plan = f.store.get("ordered-work")!;
  plan.items[2].workId = "readme";
  plan.items.push({ ...plan.items[2], id: "other", workId: null });
  f.store.set("ordered-work", plan);
  t.mock.method(f.t3, "call", async () => {
    throw new Error("Old terminal history unavailable");
  });
  const input = {
    ...f.input,
    taskId: "readme",
    action: "resume",
    requestId: "resume-readme",
    evidence: "Resume the README task",
  } as const;
  f.store.set("stop:readme", { reason: "Explicit stop" });
  await assert.rejects(updateTaskActivity(f.store, f.t3, f.binding, input), /Resume only/);
  assert.deepEqual(f.store.get("stop:readme"), { reason: "Explicit stop" });
  f.store.set("stop:readme", null);
  const receipt = await updateTaskActivity(f.store, f.t3, f.binding, input);
  assert.equal(receipt.state, "idle");
  assert.deepEqual(await updateTaskActivity(f.store, f.t3, f.binding, input), receipt);
  assert.equal(f.store.get("ordered-work")?.items[2].gate, "continue");
  assert.equal(f.store.get("ordered-work")?.items[3].gate, "deferred");
  assert.equal(f.store.get("task-resumption:readme")?.sourceWorkId, "source");
  assert.deepEqual(f.store.get("task-identity:readme"), identity);
  assert.deepEqual(f.store.get("workers:readme"), workers);
  assert.equal(f.store.get("task-lifecycle:readme"), null);
  await updateTaskActivity(f.store, f.t3, f.binding, {
    ...input,
    action: "working",
    requestId: "work-readme",
    revision: 1,
    workerThreadId: "new",
  });
  assert.equal(f.rows().find((row) => row.id === "readme")?.state, "working");
  f.store.set("workers:replacement", [
    { ...f.store.get("workers:replacement", [])[0], status: "completed" },
  ]);
  assert.notEqual(f.rows().find((row) => row.id === "readme")?.state, "working");
  assert.equal(f.store.get("task-lifecycle:readme"), null);
  assert.deepEqual(f.store.get("workers:readme"), workers);
});

test("task resume requires explicit current user authority and preserves stop and decision gates", async (t) => {
  const f = fixture(t);
  const source = f.store.all("work", "id=?", "source")[0];
  f.store.put("work", { ...source, request: "Resume the held task" });
  const input = {
    ...f.input,
    taskId: "ordered:held",
    action: "resume",
    requestId: "resume",
    evidence: "Resume the held task",
  } as const;
  for (const gate of ["stopped", "check", "cancelled"]) {
    const plan = f.store.get("ordered-work")!;
    plan.items[2].gate = gate;
    f.store.set("ordered-work", plan);
    await assert.rejects(updateTaskActivity(f.store, f.t3, f.binding, input), /Resume only/);
    assert.equal(f.store.get("ordered-work")?.items[2].gate, gate);
  }
  const plan = f.store.get("ordered-work")!;
  plan.items[2].gate = "deferred";
  f.store.set("ordered-work", plan);
  await assert.rejects(
    updateTaskActivity(f.store, f.t3, f.binding, { ...input, evidence: "foreign request" }),
    /current user evidence/,
  );
  await assert.rejects(
    updateTaskActivity(f.store, f.t3, f.binding, { ...input, revision: 2 }),
    /current revision/,
  );
  f.store.put("work", { ...source, request: "Inspect the held task" });
  await assert.rejects(
    updateTaskActivity(f.store, f.t3, f.binding, { ...input, evidence: "Inspect the held task" }),
    /Resume only/,
  );
  f.store.put("work", { ...source, request: "Resume the held task" });
  await updateTaskActivity(f.store, f.t3, f.binding, input);
  assert.equal(f.store.get("ordered-work")?.items[2].gate, "continue");
  assert.equal(f.rows().find((row) => row.id === "ordered:held")?.state, "queued");
});

function pausedReadme(t: test.TestContext) {
  const f = fixture(t);
  const source = f.store.all("work", "id=?", "source")[0];
  const evidence = "Change the README logo but keep the rest on the back burner";
  f.store.put("work", { ...source, request: evidence });
  f.store.put("work", { ...source, id: "readme", request: "Improve README", status: "blocked" });
  f.store.set("workers:readme", [
    {
      threadId: "old-readme",
      runId: "old-run",
      environmentId: "regular",
      projectId: "tot",
      status: "completed",
    },
  ]);
  f.store.set("connection", { environmentId: "regular" });
  f.store.set("discovery", { projects: [{ id: "tot", title: "Tot" }] });
  retainTaskIdentity(f.store, "readme");
  const plan = f.store.get("ordered-work")!;
  plan.items[2].workId = "readme";
  f.store.set("ordered-work", plan);
  const amend = {
    ...f.input,
    taskId: "readme",
    action: "amend",
    requestId: "amend-readme",
    evidence,
    reason:
      "Apply only the requested logo correction, then ask whether to continue or remain paused.",
    changeScope: "Replace the obsolete logo in README only.",
  } as const;
  return { ...f, amend };
}

test("a bounded README correction reuses its paused task without releasing the broader pause", async (t) => {
  const { continuationGate } = await import("../src/autonomous-coordination.ts");
  const f = pausedReadme(t),
    before = f.store.get("ordered-work"),
    identity = f.store.get("task-identity:readme");
  await updateTaskActivity(f.store, f.t3, f.binding, f.amend);
  assert.deepEqual(f.store.get("ordered-work"), before);
  assert.deepEqual(f.store.get("task-identity:readme"), identity);
  assert.equal(f.store.get("work-goal:source"), "readme");
  assert.match(continuationGate(f.store, "readme")!, /manual hold/);
  assert.equal(continuationGate(f.store, "source"), null);
  assert.equal(f.rows().find((row) => row.id === "readme")?.label, "Applying change");
  assert.equal(f.rows().filter((row) => row.id === "readme").length, 1);
  await updateTaskActivity(f.store, f.t3, f.binding, {
    ...f.amend,
    action: "idle",
    requestId: "finish-readme-change",
    revision: 1,
  });
  assert.equal(f.rows().find((row) => row.id === "readme")?.state, "held");
  assert.equal(f.store.get("ordered-work")?.items[2].gate, "deferred");
  assert.equal(f.store.get("task-lifecycle:readme"), null);
});

test("a scoped worker can finish its change while the parent task returns to paused", async (t) => {
  const { taskChangeCurrent } = await import("../src/task-change.ts");
  const { continuationGate } = await import("../src/autonomous-coordination.ts");
  const f = pausedReadme(t);
  await updateTaskActivity(f.store, f.t3, f.binding, f.amend);
  f.store.set("workers:source", [
    {
      threadId: "change-only",
      runId: "change-run",
      environmentId: "regular",
      projectId: "tot",
      status: "running",
    },
  ]);
  f.store.set("provider-input:source", {
    ...f.store.get("provider-input:source"),
    phase: "terminal",
  });
  f.store.set("chat-session:session", {
    ...f.store.get("chat-session:session"),
    state: "idle",
    activeRunId: null,
  });
  assert.ok(taskChangeCurrent(f.store, "source"));
  assert.equal(f.rows().find((row) => row.id === "readme")?.isWorking, true);
  f.store.set("workers:source", [{ ...f.store.get("workers:source")![0], status: "completed" }]);
  assert.equal(f.rows().find((row) => row.id === "readme")?.state, "held");
  f.store.set("provider-outcome:source", {
    status: "completed",
    evidence: "Verified the requested logo change only.",
  });
  assert.equal(taskChangeCurrent(f.store, "source"), null);
  assert.match(continuationGate(f.store, "source")!, /bounded change ended/);
  assert.equal(f.store.get("ordered-work")?.items[2].gate, "deferred");
  assert.equal(f.store.get("task-lifecycle:readme"), null);
});

test("the task-bar feed publishes a scoped change ending without an unrelated work update", async (t) => {
  const f = pausedReadme(t);
  await updateTaskActivity(f.store, f.t3, f.binding, f.amend);
  const feed = new StateFeed(
    {
      store: f.store,
      read: () => ({ workSummary: workSummary(f.store) }),
    } as StateProjector,
    () => {},
  );
  t.after(() => feed.close());
  const before = feed.snapshot();
  assert.equal(before.workSummary?.items.find((item) => item.id === "readme")?.state, "working");
  f.store.set("task-change:source", null);
  const delta = feed.delta(before.rev);
  assert.ok(delta.topics?.includes("workSummary"));
  assert.equal(delta.workSummary?.items.find((item) => item.id === "readme")?.state, "held");
  assert.equal(f.store.get("ordered-work")?.items[2].gate, "deferred");
});

for (const gate of ["stopped", "check", "cancelled"])
  test(`paused-task amendment cannot bypass ${gate}`, async (t) => {
    const f = pausedReadme(t),
      plan = f.store.get("ordered-work")!;
    plan.items[2].gate = gate;
    f.store.set("ordered-work", plan);
    await assert.rejects(updateTaskActivity(f.store, f.t3, f.binding, f.amend), /Amend only/);
    assert.equal(f.store.get("task-change:source"), null);
  });

test("amendment expires when its pause changes or its worker is stopped", async (t) => {
  const { taskChangeCurrent } = await import("../src/task-change.ts");
  const f = pausedReadme(t);
  await updateTaskActivity(f.store, f.t3, f.binding, f.amend);
  const plan = f.store.get("ordered-work")!;
  plan.items[2].revision++;
  f.store.set("ordered-work", plan);
  assert.equal(taskChangeCurrent(f.store, "source"), null);
  plan.items[2].revision--;
  f.store.set("ordered-work", plan);
  f.store.set("stopped-run:run", true);
  assert.equal(taskChangeCurrent(f.store, "source"), null);
  assert.equal(f.rows().find((row) => row.id === "readme")?.state, "held");
});

test("cancelling the parent pause invalidates an in-flight change and cannot turn into normal continuation", async (t) => {
  const { continuationGate } = await import("../src/autonomous-coordination.ts");
  const { TaskLifecycle } = await import("../src/task-lifecycle.ts");
  const f = pausedReadme(t);
  await updateTaskActivity(f.store, f.t3, f.binding, f.amend);
  const plan = f.store.get("ordered-work")!;
  plan.items[2].gate = "cancelled";
  plan.items[2].revision++;
  f.store.set("ordered-work", plan);
  assert.match(continuationGate(f.store, "source")!, /bounded change ended/);
  const lifecycle = new TaskLifecycle(f.store, f.t3);
  try {
    await assert.rejects(
      lifecycle.verify("source", [], true),
      /no longer has current authorization/,
    );
  } finally {
    lifecycle.close();
  }
});
