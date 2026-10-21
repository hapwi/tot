import test from "node:test";
import assert from "node:assert/strict";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { lifecycleSnapshot, taskRows } from "../src/task-lifecycle.ts";
import { orderedWorkSummary } from "../src/ordered-work.ts";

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
  }
  assert.equal(reads.mock.callCount(), 1);
  store.set("work-goal:followup", "other");
  assert.equal(taskRows(snapshot, "first").length, 2);
  assert.equal(taskRows(lifecycleSnapshot(store), "first").length, 1);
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
