import test from "node:test";
import assert from "node:assert/strict";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { lifecycleSnapshot, taskRows } from "../src/task-lifecycle.ts";
import { orderedWorkSummary } from "../src/ordered-work.ts";
import { reconcileTaskReports } from "../src/task-reports.ts";
import { changeTopics } from "../src/state-feed.ts";
import { continuationGate } from "../src/autonomous-coordination.ts";
import { ProviderCoordinator } from "../src/provider/coordinator.ts";

test("task snapshots share one history read and refresh task membership on the next pass", (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  for (const id of ["first", "followup", "other"])
    store.put("work", {
      id,
      project_id: "project",
      coordinator_id: "chat",
      request: id,
      prompt: "",
      status: "running",
      run_id: "run",
      created_at: "2026-10-21",
      updated_at: "2026-10-21",
    });
  store.set("work-goal:followup", "first");
  const reads = t.mock.method(store, "all");
  const snapshot = lifecycleSnapshot(store);
  for (let i = 0; i < 20; i++) {
    assert.deepEqual(
      taskRows(snapshot, "first").map((row) => row.id),
      ["first", "followup"],
    );
    assert.equal(snapshot.all("work", "id=?", "other")[0].id, "other");
    assert.equal(snapshot.all("work", "run_id=?", "run").length, 3);
    assert.equal(continuationGate(snapshot, "first"), null);
  }
  assert.equal(reads.mock.callCount(), 1);
  store.set("work-goal:followup", "other");
  assert.equal(taskRows(snapshot, "first").length, 2);
  assert.equal(taskRows(lifecycleSnapshot(store), "first").length, 1);
});

test("pending decision checks use the existing settings key index instead of scanning unrelated history", (t) => {
  const { store, worker, directory, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  const native = new ProviderCoordinator(
    store,
    worker,
    directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  t.after(() => native.close());
  store.set("chat-current-session", "chat");
  store.set("chat-session:chat", {
    id: "chat",
    backend: "tot-t3",
    state: "idle",
    threadId: "thread",
    updatedAt: "2026-10-21",
  } as never);
  const reads = t.mock.method(store.db, "prepare");
  assert.deepEqual(chat.pending(), []);
  assert.deepEqual(native.pending(), []);
  const queries = reads.mock.calls
    .map((call) => call.arguments[0])
    .filter((sql) => sql.startsWith("SELECT value FROM settings WHERE key"));
  assert.equal(queries.length, 2);
  for (const sql of queries) {
    const plan = store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
    assert.ok(
      plan.some((row) => String(row.detail).includes("SEARCH settings USING INDEX")),
      JSON.stringify(plan),
    );
  }
});

test("idle lifecycle reads are reused and transaction writes and rollback invalidate them", (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  store.set("ordered-work", { version: 1, items: [] });
  const initial = lifecycleSnapshot(store);
  assert.equal(initial.get("ordered-work")?.version, 1);
  assert.equal(lifecycleSnapshot(store), initial);
  const generalRevision = store.readRevision;
  store.set("chat-cursor:session", 10);
  store.set("worker-stream-cursor:worker", 20);
  store.set("push-run:fixture", { status: "running", checkedAt: Date.now() });
  store.set("push-task-seen:fixture", true);
  assert.ok(
    store.readRevision > generalRevision,
    "transport cursors remain visible to general readers",
  );
  assert.equal(
    lifecycleSnapshot(store),
    initial,
    "transport progress does not reload task history",
  );
  let during: ReturnType<typeof lifecycleSnapshot> | undefined;
  assert.throws(
    () =>
      store.transaction(() => {
        store.set("ordered-work", { version: 2, items: [] });
        during = lifecycleSnapshot(store);
        assert.notEqual(during, initial);
        assert.equal(during.get("ordered-work")?.version, 2);
        throw new Error("rollback fixture");
      }),
    /rollback fixture/,
  );
  const after = lifecycleSnapshot(store);
  assert.notEqual(after, during);
  assert.equal(after.get("ordered-work")?.version, 1);
});

test("instruction summaries stop after the first two unfinished scopes", (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  store.set("ordered-work", {
    version: 1,
    items: ["first", "second", "later"].map((id) => ({
      id,
      title: id,
      gate: "continue",
      completion: "outcome",
      workId: id,
    })),
  } as never);
  const get = store.get.bind(store);
  t.mock.method(store, "get", ((key: string, fallback?: unknown) => {
    assert.notEqual(key, "stop:later", "later scopes do not need lifecycle evaluation");
    return get(key, fallback);
  }) as typeof store.get);
  const summary = orderedWorkSummary(store);
  assert.match(summary, /first/);
  assert.match(summary, /second/);
  assert.doesNotMatch(summary, /later/);
});

test("stream cursors and unchanged sessions stay quiet while actual session changes invalidate views", (t) => {
  const { store, coordinator } = coordinatorFixture(t, T3ChatCoordinator);
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", "chat");
  store.set("chat-session:chat", {
    id: "chat",
    backend: "tot-t3",
    state: "idle",
    threadId: "thread",
    updatedAt: "2026-10-20",
  } as never);
  const topics: string[] = [];
  store.subscribe((table, key) => topics.push(...changeTopics(table, key)));
  const notifications = t.mock.method(coordinator, "notify");
  const session = coordinator.requireSession();
  coordinator.saveSession({ ...session, updatedAt: "2026-10-21" });
  coordinator.receive({
    kind: "event",
    sequence: 1,
    event: { type: "checkpoint.updated" },
  } as never);
  assert.equal(topics.length, 0);
  assert.equal(notifications.mock.callCount(), 0);
  assert.equal(store.get("chat-cursor:chat"), 1);
  assert.equal(coordinator.requireSession().updatedAt, session.updatedAt);
  coordinator.saveSession({ ...session, state: "waiting" });
  assert.ok(topics.includes("connection"));
  assert.ok(topics.includes("workSummary"));
  assert.equal(coordinator.requireSession().state, "waiting");
});

test("status shows applied instructions without evaluating unfinished task history", (t) => {
  const { store, coordinator } = coordinatorFixture(t, T3ChatCoordinator);
  store.set("chat-current-session", "chat");
  store.set("chat-session:chat", {
    id: "chat",
    instructionHash: "applied-hash",
    instructionVersion: 18,
  } as never);
  store.set("ordered-work", {
    version: 1,
    items: [{ id: "unfinished", gate: "continue", workId: "task" }],
  } as never);
  t.mock.method(store, "all", () => {
    throw new Error("Displaying status must not scan task history");
  });
  const status = coordinator.view();
  assert.equal(status.policy.hash, "applied-hash");
  assert.equal(status.policy.version, 18);
});

test("unchanged report recovery skips historical reads and a persisted message invalidates it", (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  const reads = t.mock.method(store.db, "prepare");
  reconcileTaskReports(store);
  const initial = reads.mock.callCount();
  assert.ok(initial > 0);
  reconcileTaskReports(store);
  assert.equal(reads.mock.callCount(), initial);
  store.set("chat-cursor:session", 10);
  store.set("worker-stream-cursor:worker", 20);
  store.set("push-run:fixture", { status: "running", checkedAt: Date.now() });
  store.set("push-task-seen:fixture", true);
  const cursorReads = reads.mock.callCount();
  reconcileTaskReports(store);
  assert.equal(
    reads.mock.callCount(),
    cursorReads,
    "cursor traffic cannot rearm a report history scan",
  );
  store.put("messages", {
    id: "new",
    project_id: "project",
    role: "assistant",
    text: "Result",
    created_at: "2026-10-21",
  });
  const before = reads.mock.callCount();
  reconcileTaskReports(store);
  assert.ok(reads.mock.callCount() > before);
});
