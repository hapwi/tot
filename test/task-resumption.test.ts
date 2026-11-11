import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import { updateOrderedWork } from "../src/ordered-work.ts";
import { verifyFreshTaskResume } from "../src/task-resumption.ts";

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

test("overlapping resume checks do not both launch", async (t) => {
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
  const owner = {
    threadId: "old",
    runId: "old-run",
    projectId: "tot",
    environmentId: "regular",
    status: "completed",
  };
  store.set("workers:task", [owner]);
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
  updateOrderedWork(store, store.all("work", "id=?", "source")[0], {
    version: 1,
    evidence: "Resume the held task",
    items: [{ ...item, gate: "continue" }],
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  let hold = true;
  let mutate = false;
  const settled = {
    threadId: "old",
    projectId: "tot",
    settled: true,
    status: "completed",
    activeRunId: null,
    pendingRequestCount: 0,
  };
  t.mock.method(t3, "call", async (name: string) => {
    if (name === "t3_thread_read") {
      if (mutate)
        store.set("workers:task", [
          ...store.get("workers:task")!,
          { ...owner, threadId: "other", runId: "other-run" },
        ]);
      else if (hold) {
        reads += 1;
        if (reads === 1) await gate;
        else release();
      }
    }
    return name === "t3_thread_read"
      ? { thread: settled }
      : name === "t3_queue_list"
        ? { items: [], nextCursor: null }
        : { requestIds: [] };
  });
  const overlapped = await Promise.allSettled([
    verifyFreshTaskResume(store, t3, "source", "task"),
    verifyFreshTaskResume(store, t3, "source", "task"),
  ]);
  assert.equal(
    overlapped.filter((result) => result.status === "fulfilled" && result.value === true).length,
    1,
  );
  const refused = overlapped.find((result) => result.status === "rejected");
  assert.equal(refused?.status, "rejected");
  assert.match(
    refused?.status === "rejected" && refused.reason instanceof Error ? refused.reason.message : "",
    /prior workers changed/,
  );
  assert.deepEqual(store.get("workers:task"), [owner]);
  hold = false;
  assert.equal(await verifyFreshTaskResume(store, t3, "source", "task"), true);
  mutate = true;
  await assert.rejects(verifyFreshTaskResume(store, t3, "source", "task"), /prior workers changed/);
});
