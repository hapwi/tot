import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import { updateOrderedWork } from "../src/ordered-work.ts";
import { verifyFreshTaskResume, withTaskLaunch } from "../src/task-resumption.ts";

test("held task permits a fresh settled-worker handoff only after explicit current resumption", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-task-resume-")),
    store = new Store(directory),
    t3 = new T3(store);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const at = new Date().toISOString();
  for (const id of ["task", "source"])
    store.put("work", {
      id,
      project_id: "__workspace__",
      coordinator_id: "chat",
      request: id === "source" ? "Resume the held task" : "Original request",
      prompt: "",
      status: id === "task" ? "blocked" : "running",
      thread_id: "chat",
      run_id: "run",
      activity: "[]",
      created_at: at,
      updated_at: at,
    });
  store.set("connection", { environmentId: "regular" });
  store.set("discovery", { projects: [{ id: "tot", title: "Tot" }] });
  store.set("workers:task", [
    {
      threadId: "old",
      runId: "old-run",
      projectId: "tot",
      environmentId: "regular",
      status: "completed",
    },
  ]);
  store.set("work-worker-environment:task", "regular");
  const item = {
    id: "held",
    title: "Held task",
    request: "Original request",
    finishCriteria: "Delivered",
    gate: "deferred",
    completion: "outcome",
    workId: "task",
    revision: 1,
    delivery: null,
  } as const;
  store.set("ordered-work", { version: 1, items: [item] });
  let pending = false;
  t.mock.method(t3, "call", async (name: string) =>
    name === "t3_thread_read"
      ? {
          thread: {
            threadId: "old",
            projectId: "tot",
            settled: true,
            status: "completed",
            activeRunId: null,
            pendingRequestCount: 0,
          },
        }
      : name === "t3_queue_list"
        ? { items: [], nextCursor: null }
        : { requestIds: pending ? ["permission"] : [] },
  );
  assert.equal(await verifyFreshTaskResume(store, t3, "source", "task"), false);
  const before = store.get("workers:task");
  updateOrderedWork(store, store.all("work", "id=?", "source")[0], {
    version: 1,
    evidence: "Resume the held task",
    items: [{ ...item, gate: "continue" }],
  });
  assert.equal(await verifyFreshTaskResume(store, t3, "source", "task"), true);
  assert.deepEqual(store.get("workers:task"), before);
  assert.equal(await verifyFreshTaskResume(store, t3, "foreign", "task"), false);
  pending = true;
  await assert.rejects(verifyFreshTaskResume(store, t3, "source", "task"), /pending decisions/);
  const plan = store.get("ordered-work")!;
  plan.items[0].gate = "deferred";
  store.set("ordered-work", plan);
  assert.equal(await verifyFreshTaskResume(store, t3, "source", "task"), false);
});

test("resume launches for one task run one at a time, and other tasks are not held", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-task-launch-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const events: string[] = [];
  let finishFirst!: () => void;
  const first = withTaskLaunch(store, "task", async () => {
    events.push("first:start");
    await new Promise<void>((resolve) => (finishFirst = resolve));
    events.push("first:end");
    throw new Error("launch failed");
  });
  const second = withTaskLaunch(store, "task", async () => {
    events.push("second:start");
  });
  await withTaskLaunch(store, "other", async () => {
    events.push("other");
  });
  assert.deepEqual(events, ["first:start", "other"], "the same task waits; another task does not");
  finishFirst();
  await assert.rejects(first, /launch failed/);
  await second;
  assert.deepEqual(events, ["first:start", "other", "first:end", "second:start"]);
  await withTaskLaunch(store, "task", async () => events.push("third"));
  assert.equal(events.at(-1), "third", "a failed launch releases the task");
});
