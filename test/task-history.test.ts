import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { clearTaskHistory } from "../src/task-history.ts";
import { taskHasLiveWorker, userTaskDismissal } from "../src/task-acceptance.ts";
import type { WorkSummaryItem } from "../native-viewers/src/lib/api.ts";

const now = Date.parse("2026-11-14T12:00:00Z");
const item = (id: string, state: WorkSummaryItem["state"] = "done"): WorkSummaryItem => ({
  id,
  state,
  title: id,
  project: "Tot",
  projectId: "tot",
  label: "Done",
  reason: null,
  next: null,
  progress: null,
  asked: id,
  updatedAt: new Date(now).toISOString(),
  threadId: null,
  workIds: [id],
  followUps: 0,
  threads: [],
  pullRequests: [],
  shipments: [],
  remaining: [],
  isWorking: false,
});
function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-history-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return store;
}

test("clear all reaches history beyond a page and preserves active, queued and review work", (t) => {
  const store = fixture(t);
  const history = Array.from({ length: 65 }, (_, i) => item(`old-${i}`));
  const active = { ...item("working", "working"), isWorking: true };
  const queued = item("queued", "queued");
  const review = item("review", "ready-to-test");
  const all = [...history, active, queued, review];
  const result = clearTaskHistory(store, all, new Set(all.map((task) => task.id)), now);
  assert.equal(result.cleared.length, 65);
  assert.ok(userTaskDismissal(store, "old-64"));
  for (const id of ["working", "queued", "review"])
    assert.equal(store.get(`task-dismissal:${id}`), null);
  assert.equal(store.get("task-user-acceptance:old-0"), null);
  assert.equal(
    clearTaskHistory(
      store,
      [{ ...history[0]!, dismissedAt: new Date(now).toISOString() }],
      new Set(),
      now,
    ).cleared.length,
    0,
  );
});

test("individual clearing rejects changed live work and hides only the selected task", (t) => {
  const store = fixture(t);
  const all = [item("one"), item("two")];
  assert.deepEqual(clearTaskHistory(store, all, new Set(), now, "one").cleared, ["one"]);
  assert.equal(store.get("task-dismissal:two"), null);
  assert.throws(
    () => clearTaskHistory(store, [{ ...all[1]!, isWorking: true }], new Set(), now, "two"),
    /no longer in History/,
  );
});

test("running private research cannot be hidden even under a retained hold", (t) => {
  const store = fixture(t);
  store.put("work", {
    id: "research",
    project_id: "tot",
    coordinator_id: "tot",
    request: "Research",
    prompt: "",
    status: "completed",
    activity: "[]",
    created_at: new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
  });
  store.set("chat-session:session", { environmentId: "native", threadId: "main" } as never);
  const receipt = {
    accepted: true,
    taskId: "child",
    sourceWorkId: "research",
    sessionId: "session",
    environmentId: "native",
    threadId: "main",
    childThreadId: "child-thread",
    projectionResult: "Findings",
  };
  store.set("chat-child-receipt:child", receipt);
  clearTaskHistory(store, [item("research", "held")], new Set(), now, "research");
  assert.ok(userTaskDismissal(store, "research"));
  store.set("chat-native-child:session:child", {
    id: "child",
    environmentId: "native",
    threadId: "main",
    status: "running",
  });
  assert.equal(taskHasLiveWorker(store, "research"), true);
  assert.equal(userTaskDismissal(store, "research"), null);
  assert.throws(
    () => clearTaskHistory(store, [item("research", "held")], new Set(), now, "research"),
    /no longer in History/,
  );
});
