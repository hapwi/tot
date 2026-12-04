import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { taskWakes } from "../src/autonomous-coordination.ts";
import { Store } from "../src/store.ts";
import { workSummary } from "../src/work-summary.ts";

const at = "2026-11-24T12:00:00.000Z";
const earlier = "2026-11-24T11:00:00.000Z";
const later = "2026-11-24T13:00:00.000Z";
const now = Date.parse(at);
const accepted = {
  environmentId: "env",
  threadId: "thread",
  runId: "run",
  projectId: "project",
  status: "failed",
};

function withStore(fn: (store: Store) => void) {
  const directory = mkdtempSync(join(tmpdir(), "tot-work-invariants-"));
  const first = new Store(directory);
  try {
    fn(first);
  } finally {
    first.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

function addWork(store: Store, id: string) {
  store.put("work", {
    id,
    coordinator_id: "coordinator",
    project_id: "project",
    request: id,
    prompt: "",
    status: "completed",
    created_at: at,
    updated_at: at,
  });
}

test("wake lookups preserve exact task membership, stable ties and rollback visibility", () => {
  withStore((store) => {
    for (const id of ["task", "follow-up", "control", "foreign"]) addWork(store, id);
    store.set("workers:task", [accepted]);
    store.set("work-goal:follow-up", "task");
    store.set("work-goal:control", "task");
    store.set("work-kind:control", "provider-control");
    const wakes = [
      ["z", "task", at, "waiting"],
      ["b", "task", at, "held"],
      ["a", "follow-up", at, "waiting"],
      ["c", "follow-up", at, "accepted"],
      ["d", "task", earlier, "obsolete"],
      ["e", "control", earlier, "waiting"],
      ["f", "foreign", earlier, "waiting"],
      ["g", "task", later, "waiting"],
    ] as const;
    const first = () =>
      workSummary(store, [], now, true).items.find((item) => item.id === "task")?.nextWake;
    for (const ordered of [wakes, [...wakes].reverse()]) {
      for (const [id, workId, at, phase] of ordered)
        store.set(`task-wake:${id}`, { workId, at, phase, reason: id, timeZone: "UTC" });
      assert.deepEqual(
        taskWakes(store, ["task", "follow-up", "task"]).map((wake) => wake.reason),
        ["a", "b", "z", "g"],
      );
      assert.equal(first()?.reason, "a");
      assert.throws(
        () =>
          store.transaction(() => {
            store.delete("task-wake:a");
            assert.equal(first()?.reason, "b");
            throw Error("rollback");
          }),
        /rollback/,
      );
      assert.equal(first()?.reason, "a");
      store.delete("task-wake:a");
      assert.equal(first()?.reason, "b");
    }
    assert.deepEqual(taskWakes(store, []), []);
  });
});
