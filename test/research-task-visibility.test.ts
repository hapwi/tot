import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { workSummary } from "../src/work-summary.ts";
import { taskInList } from "../src/shared/task-presentation.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-research-tasks-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.put("work", {
    id: "request",
    project_id: "__workspace__",
    coordinator_id: "tot-t3:chat",
    request: "Research X's algorithm and comparable posts",
    prompt: "",
    status: "completed",
    thread_id: "main",
    run_id: "parent-run",
    activity: "[]",
    created_at: "2026-11-13T00:00:00Z",
    updated_at: "2026-11-13T00:01:00Z",
  });
  store.set("chat-session:session", {
    id: "session",
    environmentId: "native",
    threadId: "main",
  } as never);
  store.set("chat-retained-request:request", {
    workId: "request",
    sessionId: "session",
    epoch: "epoch",
    threadId: "main",
    runId: "parent-run",
    retained: true,
    retention: "delegated",
    status: "pending",
    revision: 1,
    reason: "Awaiting research",
  });
  const receipt = {
    taskId: "research",
    childThreadId: "grok-child",
    sourceWorkId: "request",
    sessionId: "session",
    environmentId: "native",
    threadId: "main",
    accepted: true,
  };
  const child = (status: string) =>
    store.set("chat-native-child:session:research", {
      id: "research",
      environmentId: "native",
      threadId: "main",
      status,
    });
  const items = () => workSummary(store, [], Date.parse("2026-11-14T00:00:00Z")).items;
  return { store, receipt, child, items };
}

test("accepted research appears in Tasks after its parent reply ends, without fake project workers", (t) => {
  const f = fixture(t);
  assert.equal(f.items().length, 0, "ordinary chat stays out of Tasks");
  f.store.set("chat-child-receipt:research", { ...f.receipt, accepted: false });
  assert.equal(f.items().length, 0, "an unaccepted dispatch is not a task");
  f.store.set("chat-child-receipt:research", f.receipt);
  f.child("running");
  const task = f.items()[0]!;
  assert.equal(task.state, "working");
  assert.equal(task.isWorking, true);
  assert.equal(task.projectId, null);
  assert.equal(task.threadId, "grok-child");
  assert.equal(task.threads[0]?.environmentId, "native");
  assert.equal(f.store.get("workers:request"), null);
});

test("a finished research child stays open until Tot delivers the original request's result", (t) => {
  const f = fixture(t);
  f.store.set("chat-child-receipt:research", f.receipt);
  f.child("completed");
  assert.equal(f.items()[0]?.state, "checking");
  assert.equal(f.items()[0]?.isWorking, false);
  f.store.set("chat-retained-request:request", {
    ...f.store.get("chat-retained-request:request")!,
    status: "addressed",
    reason: "Reported findings",
  });
  const all = workSummary(f.store, [], Date.parse("2026-11-14T00:00:00Z"), true).items;
  assert.equal(all[0]?.state, "done");
  assert.equal(
    all.filter(taskInList).length,
    0,
    "finished work is retained as evidence, not in Tasks",
  );
});

test("research tasks retain real stops and reject mismatched saved child identities", (t) => {
  const f = fixture(t);
  f.store.set("chat-child-receipt:research", f.receipt);
  f.child("running");
  f.store.set("stop:request", { requestedAt: "2026-11-13T00:02:00Z" } as never);
  assert.equal(f.items()[0]?.state, "held");
  assert.equal(f.items()[0]?.isWorking, false);
  f.store.set("chat-native-child:session:research", {
    id: "other-child",
    threadId: "other-parent",
    environmentId: "native",
    status: "running",
  });
  assert.equal(f.items().length, 0);
});

test("a retained next step appears in Tasks before any worker is launched", (t) => {
  const f = fixture(t);
  f.store.set("chat-session:session", {
    id: "session",
    epoch: "epoch",
    environmentId: "native",
    threadId: "main",
  } as never);
  f.store.set("chat-retained-request:request", {
    ...f.store.get("chat-retained-request:request")!,
    retention: "explicit",
    reason: "After research, create the requested image",
  });
  assert.equal(f.items()[0]?.state, "partial");
  assert.equal(f.items()[0]?.next, "After research, create the requested image");
  assert.equal(f.items().filter(taskInList).length, 1);
  assert.equal(f.items()[0]?.threads.length, 0);
  assert.equal(f.store.get("workers:request"), null);
});

test("a completed research child does not hide an explicitly unfinished image step", (t) => {
  const f = fixture(t);
  f.store.set("chat-child-receipt:research", f.receipt);
  f.child("completed");
  f.store.set("chat-retained-request:request", {
    ...f.store.get("chat-retained-request:request")!,
    retention: "explicit",
    reason: "Create the requested image from the findings",
  });
  const task = f.items()[0]!;
  assert.equal(task.state, "partial");
  assert.equal(task.isWorking, false);
  assert.equal(task.next, "Create the requested image from the findings");
  assert.equal(taskInList(task), true);
  assert.equal(f.store.get("chat-retained-request:request")?.status, "pending");
});

test("blocked research shows its retained reason instead of inventing a missing worker summary", (t) => {
  const f = fixture(t);
  f.store.set("chat-child-receipt:research", f.receipt);
  f.child("completed");
  f.store.set("chat-retained-request:request", {
    ...f.store.get("chat-retained-request:request")!,
    status: "blocked",
    reason: "Waiting for access to the requested messages",
  });
  assert.equal(f.items()[0]?.reason, "Waiting for access to the requested messages");
});

test("saved research results load in task details without claiming delivery", (t) => {
  const f = fixture(t);
  f.store.set("chat-child-receipt:research", {
    ...f.receipt,
    projectionResult: "## Findings\nThree useful examples.",
  });
  f.child("completed");
  const detail = workSummary(f.store, [], Date.parse("2026-11-14T00:00:00Z"), true, true).items[0]!;
  assert.equal(detail.result, "## Findings\nThree useful examples.");
  assert.equal(detail.state, "checking");
  assert.equal(detail.isWorking, false);
});
