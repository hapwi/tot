import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import { Engine } from "../src/engine.ts";
import { WorkQueue } from "../src/queue.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-queue-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("discovery", { projects: [{ id: "project", title: "Tot" }] });
  const engine = new Engine(store, new T3(store));
  engine.stopped = true;
  return { store, queue: new WorkQueue(store, engine) };
}
const first = {
  id: "prerequisite-11111111",
  projectId: "project",
  title: "First",
  request: "Complete the accepted prerequisite",
  finishCriteria: "Its result is assessed",
  dependsOn: [],
};
const next = { ...first, id: "dependent-task-22222", title: "Next", dependsOn: [first.id] };

test("queue updates retain accepted identities and reject missing, cyclic or reordered prerequisites without a partial write", (t) => {
  const { queue } = fixture(t);
  const original = queue.change({ action: "add", items: [first, next] });
  assert.deepEqual(queue.change({ action: "add", items: [first, next] }), original);
  assert.throws(
    () => queue.change({ action: "reorder", ids: [next.id, first.id] }),
    /dependencies before/,
  );
  assert.throws(() => queue.change({ action: "reorder", ids: [first.id] }), /without dropping/);
  assert.throws(
    () =>
      queue.change({
        action: "add",
        items: [{ ...first, id: "missing-dependency-33", dependsOn: ["unaccepted-missing-444"] }],
      }),
    /dependency is missing/,
  );
  assert.deepEqual(queue.list(), original);
  const cycle = fixture(t).queue;
  assert.throws(
    () => cycle.change({ action: "add", items: [{ ...first, dependsOn: [next.id] }, next] }),
    /cannot form a cycle/,
  );
  assert.deepEqual(cycle.list(), []);
});

test("explicit queue resume advances one blocked attempt while running outcomes cannot be cancelled", (t) => {
  const { queue, store } = fixture(t);
  const items = queue.change({ action: "add", items: [first] });
  items[0].status = "running";
  store.set("queue", items);
  assert.throws(() => queue.change({ action: "cancel", id: first.id }), /Stop the active work/);
  items[0].status = "blocked";
  store.set("queue", items);
  const resumed = queue.change({ action: "resume", id: first.id });
  assert.equal(resumed[0].attempt, 2);
  assert.equal(resumed[0].workId, `queue-${first.id}-2`);
  assert.equal(resumed[0].id, first.id);
  assert.throws(() => queue.change({ action: "resume", id: first.id }), /Only blocked or failed/);
});
