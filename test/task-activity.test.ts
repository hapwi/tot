import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import { updateTaskActivity } from "../src/task-activity.ts";
import { workSummary } from "../src/work-summary.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-task-activity-"));
  const store = new Store(directory),
    t3 = new T3(store);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const at = new Date().toISOString();
  store.put("work", {
    id: "source",
    project_id: "__workspace__",
    coordinator_id: "chat",
    request: "Reconcile task and thread status",
    prompt: "",
    status: "running",
    thread_id: "chat",
    run_id: "run",
    activity: "[]",
    created_at: at,
    updated_at: at,
  });
  store.set("work-source:source", {
    backend: "tot-t3",
    sessionId: "session",
    epoch: "epoch",
    environmentId: "native",
    threadId: "chat",
    runId: "run",
  });
  store.set("provider-input:source", {
    id: "source",
    workId: "source",
    sessionId: "session",
    kind: "user",
    phase: "accepted",
    runId: "run",
    createdAt: at,
  });
  store.set("chat-current-session", "session");
  store.set("chat-session:session", {
    id: "session",
    state: "running",
    activeRunId: "run",
    epoch: "epoch",
    environmentId: "native",
    threadId: "chat",
  });
  const items = ["reconcile", "release", "held"].map((id) => ({
    id,
    title: id,
    request: id,
    finishCriteria: id,
    gate: id === "held" ? "deferred" : "continue",
    completion: "outcome",
    workId: null,
    revision: 1,
    delivery: null,
  }));
  store.set("ordered-work", { version: 1, items });
  t3.roles = {
    provider: { source: () => ({ assertCurrent() {}, async verify() {} }) },
  } as unknown as NonNullable<T3["roles"]>;
  const binding = { workId: "source", coordinatorRunId: "run" };
  const input = {
    taskId: "ordered:reconcile",
    action: "working",
    requestId: "start",
    revision: 0,
    evidence: "Reconcile task and thread status",
    reason: "Inspecting completed threads",
  } as const;
  const rows = (s = store) => workSummary(s).items;
  return { store, directory, t3, binding, input, rows };
}
test("explicit direct activity affects only its task without manufacturing work or workers", async (t) => {
  const f = fixture(t);
  assert.equal(f.rows().find((row) => row.id === f.input.taskId)?.state, "queued");
  const receipt = await updateTaskActivity(f.store, f.t3, f.binding, f.input);
  const task = f.rows().find((row) => row.id === f.input.taskId)!;
  assert.deepEqual(
    [task.state, task.isWorking, task.threadId, task.workIds, task.threads],
    ["working", true, null, [], []],
  );
  assert.equal(f.rows().find((row) => row.id === "ordered:release")?.state, "queued");
  assert.equal(f.rows().find((row) => row.id === "ordered:held")?.state, "held");
  assert.equal(f.store.all("work").length, 1);
  assert.deepEqual(await updateTaskActivity(f.store, f.t3, f.binding, f.input), receipt);
  await assert.rejects(
    updateTaskActivity(f.store, f.t3, f.binding, { ...f.input, reason: "changed" }),
    /different content/,
  );
  const reopened = new Store(f.directory);
  t.after(() => reopened.close());
  assert.equal(f.rows(reopened).find((row) => row.id === f.input.taskId)?.state, "working");
  reopened.set("provider-input:source", {
    ...reopened.get("provider-input:source"),
    phase: "terminal",
  });
  assert.equal(f.rows(reopened).find((row) => row.id === f.input.taskId)?.state, "queued");
});
test("activity loses authority on source, run, epoch, target revision and manual gates", async (t) => {
  const f = fixture(t);
  await updateTaskActivity(f.store, f.t3, f.binding, f.input);
  const source = f.store.get("work-source:source")!;
  f.store.set("work-source:source", { ...source, runId: "other" });
  assert.equal(f.rows().find((row) => row.id === f.input.taskId)?.state, "queued");
  f.store.set("work-source:source", source);
  const session = f.store.get("chat-session:session")!;
  f.store.set("chat-session:session", { ...session, state: "unverified" });
  assert.equal(f.rows().find((row) => row.id === f.input.taskId)?.state, "queued");
  f.store.set("chat-session:session", session);
  f.store.set("stop:source", { reason: "stop" });
  assert.equal(f.rows().find((row) => row.id === f.input.taskId)?.state, "queued");
  f.store.set("stop:source", null);
  const plan = f.store.get("ordered-work")!;
  plan.items[0].gate = "stopped";
  f.store.set("ordered-work", plan);
  assert.equal(f.rows().find((row) => row.id === f.input.taskId)?.state, "held");
  await assert.rejects(
    updateTaskActivity(f.store, f.t3, f.binding, { ...f.input, requestId: "held", revision: 1 }),
    /Holds/,
  );
});
test("guarded rename preserves task history and stale revisions cannot overwrite it", async (t) => {
  const f = fixture(t);
  const plan = f.store.get("ordered-work");
  await updateTaskActivity(f.store, f.t3, f.binding, {
    ...f.input,
    action: "rename",
    title: "Reconcile task status",
  });
  assert.equal(f.rows().find((row) => row.id === f.input.taskId)?.title, "Reconcile task status");
  assert.deepEqual(f.store.get("ordered-work"), plan);
  await assert.rejects(
    updateTaskActivity(f.store, f.t3, f.binding, { ...f.input, requestId: "stale" }),
    /revision/,
  );
  await assert.rejects(
    updateTaskActivity(f.store, f.t3, f.binding, {
      ...f.input,
      requestId: "foreign",
      evidence: "unrelated request",
    }),
    /evidence/,
  );
});
