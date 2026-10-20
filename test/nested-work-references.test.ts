import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { T3 } from "../src/t3.ts";
import type { T3ToolName, T3ToolOutput } from "../src/shared/t3-contracts.ts";
import { Store } from "../src/store.ts";
import { registerWorkerReference } from "../src/work-references.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-nested-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const work = {
    id: "request",
    project_id: "project",
    coordinator_id: "coordinator",
    request: "Workbench",
    prompt: "",
    status: "waiting_for_workers",
    thread_id: "coordinator-thread",
    run_id: "coordinator-run",
    created_at: "2026-01-01",
    updated_at: "2026-01-01",
  };
  store.put("work", work);
  store.put("coordinators", {
    id: "coordinator",
    project_id: "scratch",
    thread_id: "coordinator-thread",
    title: "Tot",
    selection: "{}",
  });
  store.set("work-environment:request", "env");
  store.set("discovery", { projects: [{ id: "project", title: "Tot" }] });
  store.set("workers:request", [
    {
      threadId: "owner",
      runId: "owner-run",
      environmentId: "env",
      projectId: "project",
      originRunId: "coordinator-run",
      status: "running",
    },
  ]);
  const input = {
    workId: "request",
    sourceThreadId: "owner",
    coordinatorRunId: "owner-run",
    itemId: "accepted-tool",
    threadId: "child",
    runId: "child-run",
    taskId: "task",
  };
  const text = JSON.stringify({
    toolName: "mcp__t3_code__delegate_task",
    output: {
      structuredContent: {
        taskId: "task",
        childThreadId: "child",
        childRunId: "child-run",
        status: "running",
      },
    },
  });
  type Item = T3ToolOutput<"t3_thread_read">["items"][number];
  const item: Pick<Item, "itemId" | "type" | "runId" | "status" | "text"> &
    Partial<Pick<Item, "nextTextOffset">> = {
    itemId: "accepted-tool",
    type: "dynamic_tool",
    runId: "owner-run",
    status: "completed",
    text,
  };
  const sourceThread = {
    threadId: "owner",
    projectId: "project",
    runtimeMode: "auto-accept-edits",
  };
  const childThread = {
    threadId: "child",
    projectId: "project",
    parentThreadId: "owner",
    relationshipToParent: "subagent",
    title: "Files UI",
    runtimeMode: "auto-accept-edits",
    providerInstanceId: "claudeAgent",
  };
  const calls: { name: T3ToolName; args: Record<string, unknown> }[] = [];
  const t3 = new T3(store);
  store.set("connection", { environmentId: "env" });
  type Call = (name: T3ToolName, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  let handler: Call = async (name, args) => {
    calls.push({ name, args });
    assert.equal(name, "t3_thread_read");
    if (args.threadId === "owner") return { thread: sourceThread, items: [item] };
    if (args.threadId === "child")
      return {
        thread: childThread,
        recentRuns: [{ runId: "child-run", status: "running" }],
        items: [],
      };
    throw new Error("Unregistered source read");
  };
  t.mock.method(t3, "call", (name: T3ToolName, args: Record<string, unknown>) =>
    handler(name, args),
  );
  return {
    store,
    t3,
    work,
    input,
    item,
    sourceThread,
    childThread,
    calls,
    text,
    get call() {
      return handler;
    },
    setCall(next: Call) {
      handler = next;
    },
  };
}

test("registered exact owner can register accepted nested child with provenance and replay idempotently", async (t) => {
  const f = fixture(t);
  const worker = await registerWorkerReference(f.store, f.t3, f.input);
  assert.equal(worker.taskId, "task");
  assert.equal(worker.sourceThreadId, "owner");
  assert.equal(worker.sourceRunId, "owner-run");
  assert.equal(worker.originRunId, "coordinator-run");
  assert.deepEqual(worker.delegatedFrom, { threadId: "owner", runId: "owner-run" });
  await registerWorkerReference(f.store, f.t3, f.input);
  assert.equal(f.store.get("workers:request", []).length, 2);
  assert.equal(f.store.get("work-runs:request"), null);
  assert.equal(f.store.all("work")[0].run_id, "coordinator-run");
});

test("nested receipt rejects forged source/run/child/task and changed binding, permissions, scope or stop", async (t) => {
  const f = fixture(t);
  for (const change of [
    { sourceThreadId: "unregistered" },
    { coordinatorRunId: "other-run" },
    { threadId: "wrong-child" },
    { runId: "other-child-run" },
    { taskId: "other-task" },
    { threadId: "owner" },
    { threadId: "coordinator-thread" },
  ])
    await assert.rejects(registerWorkerReference(f.store, f.t3, { ...f.input, ...change }));
  assert.equal(
    f.calls.some((call) => call.args.threadId === "unregistered"),
    false,
  );
  f.item.type = "subagent";
  await assert.rejects(registerWorkerReference(f.store, f.t3, f.input));
  f.item.type = "dynamic_tool";
  f.childThread.parentThreadId = "unrelated";
  await assert.rejects(registerWorkerReference(f.store, f.t3, f.input));
  f.childThread.parentThreadId = "owner";
  f.childThread.runtimeMode = "full-access";
  await assert.rejects(registerWorkerReference(f.store, f.t3, f.input));
  f.childThread.runtimeMode = "auto-accept-edits";
  f.sourceThread.projectId = "different";
  await assert.rejects(registerWorkerReference(f.store, f.t3, f.input));
  f.sourceThread.projectId = "project";
  f.store.set("workers:other-request", [{ threadId: "child", runId: "child-run" }]);
  f.store.put("work", { ...f.work, id: "other-request" });
  await assert.rejects(registerWorkerReference(f.store, f.t3, f.input), /another request/);
  f.store.set("workers:other-request", []);
  f.store.set("work-environment:request", "other");
  await assert.rejects(registerWorkerReference(f.store, f.t3, f.input));
  f.store.set("work-environment:request", "env");
  f.store.set("stop:request", { completed: true });
  await assert.rejects(registerWorkerReference(f.store, f.t3, f.input));
  f.store.set("stop:request", null);
  f.store.put("work", { ...f.work, status: "interrupted" });
  await assert.rejects(registerWorkerReference(f.store, f.t3, f.input));
  assert.equal(f.store.get("workers:request", []).length, 1);
});

test("long receipt pagination remains on the verified source thread and exact item/run", async (t) => {
  const f = fixture(t);
  f.item.text = f.text.slice(0, 50);
  f.item.nextTextOffset = 50;
  const call = f.call;
  f.setCall(async (name, args) =>
    args.textOffset
      ? {
          thread: f.sourceThread,
          items: [{ ...f.item, text: f.text.slice(50), nextTextOffset: null }],
        }
      : call(name, args),
  );
  assert.equal((await registerWorkerReference(f.store, f.t3, f.input)).threadId, "child");
  assert.ok(
    f.calls.filter((call) => call.args.itemId).every((call) => call.args.threadId === "owner"),
  );
});

test("verification cannot commit stale ownership after an awaited environment change or competing receipt", async (t) => {
  const f = fixture(t);
  let environment = "env";
  const original = f.call;
  t.mock.method(f.t3, "connection", () => ({ environmentId: environment }));
  f.setCall(async (name, args) => {
    const data = await original(name, args);
    if (args.threadId === "child") {
      environment = "changed";
      f.store.set("work-environment:request", "changed");
    }
    return data;
  });
  await assert.rejects(registerWorkerReference(f.store, f.t3, f.input), /changed environment/);
  assert.equal(f.store.get("workers:request", []).length, 1);
  const g = fixture(t);
  const read = g.call;
  g.setCall(async (name, args) => {
    if (name === "t3_thread_wait") {
      g.store.put("work", { ...g.work, id: "other" });
      g.store.set("workers:other", [{ threadId: "child", runId: "child-run" }]);
      return { status: "running" };
    }
    const data = await read(name, args);
    return args.threadId === "child" ? { ...data, recentRuns: [] } : data;
  });
  await assert.rejects(registerWorkerReference(g.store, g.t3, g.input), /another request/);
  assert.equal(g.store.get("workers:request", []).length, 1);
});
