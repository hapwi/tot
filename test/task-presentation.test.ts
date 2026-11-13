import assert from "node:assert/strict";
import test from "node:test";
import {
  taskBlocked,
  taskFinished,
  taskReference,
  taskVisible,
  taskWorking,
  taskStatus,
  taskListStatus,
} from "../web/src/lib/task-presentation.ts";
import type { WorkSummaryItem } from "../web/src/lib/api.ts";

const now = Date.parse("2026-10-20T09:00:00Z");
const task: WorkSummaryItem = {
  id: "task",
  title: "Restore task UI",
  project: "Tot",
  projectId: "tot",
  state: "blocked",
  label: "Blocked",
  reason: "Waiting for integration",
  next: null,
  progress: null,
  asked: "Fix task UI",
  updatedAt: new Date(now).toISOString(),
  threadId: null,
  workIds: ["work"],
  followUps: 0,
  threads: [],
  pullRequests: [],
  shipments: [],
  remaining: [],
};

test("blocked work keeps its independent working indicator and exact reference", () => {
  const item = { ...task, isWorking: true, blocked: true };
  assert.equal(taskWorking(item), true);
  assert.equal(taskBlocked(item), true);
  assert.equal(taskFinished(item), false);
  assert.equal(taskVisible(item, now + 600_000), true);
  assert.deepEqual(taskReference(item), {
    taskId: "task",
    workIds: ["work"],
    projectId: "tot",
    project: "Tot",
    title: "Restore task UI",
    threadIds: [],
  });
});

test("only actual finished tasks disappear after two minutes", () => {
  const done = { ...task, state: "done" as const };
  assert.equal(taskVisible(done, now + 119_999), true);
  assert.equal(taskVisible(done, now + 120_000), false);
  assert.equal(taskVisible({ ...done, isWorking: true }, now + 600_000), true);
  assert.equal(taskVisible({ ...done, blocked: true }, now + 600_000), true);
  assert.equal(taskVisible({ ...task, state: "held" }, now + 600_000), true);
  assert.equal(taskBlocked({ ...task, state: "budget-wait", blocked: false }), true);
});

test("failure stays red while blocked work continues", () => {
  assert.equal(taskStatus({ ...task, state: "failed", blocked: true, isWorking: true }), "failed");
  assert.equal(taskStatus({ ...task, state: "working", blocked: true }), "blocked");
});

test("an active outcome label gives the compact reference a specific name", () => {
  assert.equal(
    taskReference({ ...task, current: "Redesign trainer app UI" }).title,
    "Redesign trainer app UI",
  );
  assert.equal(taskReference({ ...task, current: null }).title, task.title);
});

test("compact task labels distinguish actual review, input and provider gates", () => {
  assert.equal(
    taskListStatus({ ...task, review: { kind: "device-check", needs: "Check the Mac" } }).label,
    "Waiting for review",
  );
  assert.equal(taskListStatus({ ...task, state: "needs-input" }).label, "Waiting for you");
  assert.equal(taskListStatus({ ...task, state: "budget-wait" }).label, "Provider limit");
  assert.equal(
    taskListStatus(task).label,
    "Blocked",
    "an actual blocker must not become a review badge",
  );
  assert.equal(
    taskListStatus({
      ...task,
      state: "failed",
      label: "Failed",
      review: { kind: "review", needs: "Review" },
    }).label,
    "Failed",
  );
});

test("a task marked for review shows as working while new work runs on it", () => {
  const reviewed = {
    ...task,
    state: "ready-to-test",
    label: "In review",
    statusOverride: true,
    blocked: false,
  } as unknown as WorkSummaryItem;
  assert.deepEqual(taskListStatus({ ...reviewed, isWorking: true }), {
    state: "working",
    label: "Working",
  });
  assert.deepEqual(taskListStatus({ ...reviewed, isWorking: false }), {
    state: "ready-to-test",
    label: "In review",
  });
});
