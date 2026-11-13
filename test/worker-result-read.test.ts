import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { workerResultRead } from "../src/worker-result-read.ts";

function scopeTo(store: Store, workIds: string[]) {
  store.set(
    "chat-request-review:main:review-run" as never,
    { sessionId: "main", epoch: "epoch", runId: "review-run", workIds } as never,
  );
  for (const workId of workIds)
    store.set(
      `chat-retained-request:${workId}` as never,
      {
        workId,
        sessionId: "main",
        epoch: "epoch",
        threadId: "main",
        runId: "old-conversation-run",
        retained: true,
        status: "pending",
        reason: null,
        revision: 1,
      } as never,
    );
}

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-result-read-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const row = {
    project_id: "project",
    coordinator_id: "tot",
    request: "Fix the project",
    prompt: "",
    status: "completed",
    run_id: "old-conversation-run",
    created_at: "2026-10-26",
    updated_at: "2026-10-26",
  };
  for (const id of ["task", "followup", "control", "unrelated"]) store.put("work", { ...row, id });
  const worker = {
    environmentId: "env",
    projectId: "project",
    threadId: "worker",
    runId: "run-10",
    status: "completed",
  };
  store.set("workers:task", [worker]);
  store.set("workers:followup", [worker]);
  store.set("work-worker-environment:task", "env");
  store.set("work-worker-environment:followup", "env");
  // An unfinished-request check running in Tot's conversation, about the follow-up only.
  store.set("work-source:control", {
    backend: "tot-t3",
    sessionId: "main",
    epoch: "epoch",
    environmentId: "env",
    threadId: "main",
    runId: "live-control-run",
  });
  store.set("chat-session:main", {
    id: "main",
    epoch: "epoch",
    environmentId: "env",
    threadId: "main",
  });
  store.set("work-kind:control", "request-control");
  store.set("chat-request-control:control", "review-run");
  scopeTo(store, ["followup"]);
  const binding = {
    sourceWorkId: "control",
    workId: "control",
    coordinatorRunId: "live-control-run",
  };
  const reference = {
    workId: "task",
    environmentId: "env",
    threadId: worker.threadId,
    runId: worker.runId,
  };
  return { store, worker, binding, reference, directory };
}

test("a private follow-up can inspect the same accepted worker result without acquiring the old task", (t) => {
  const f = fixture(t);
  const before = f.store.db.prepare("SELECT key,value FROM settings ORDER BY key").all();
  const access = workerResultRead(f.store, f.binding, f.reference);
  assert.equal(access.worker.runId, "run-10");
  access.assertCurrent();
  assert.deepEqual(f.store.db.prepare("SELECT key,value FROM settings ORDER BY key").all(), before);
  assert.equal(f.store.get("chat-request-focus:control"), null);
  assert.equal(f.store.get("work-source:control")?.assignmentWorkId, undefined);
});

test("stopped and completed history remains readable; this grants no resumption", (t) => {
  const f = fixture(t);
  f.store.set("stop:task", { requestedAt: "2026-10-26", completed: true });
  f.store.set("stopped-run:run-10", { requestedAt: "2026-10-26" });
  const access = workerResultRead(f.store, f.binding, f.reference);
  access.assertCurrent();
  assert.equal(f.store.get("stop:task")?.completed, true);
  assert.equal(f.store.all("work", "id=?", "task")[0].status, "completed");
});

test("only recorded historical runs are accepted, never a guessed run from the same thread", (t) => {
  const f = fixture(t);
  const old = { ...f.worker, runId: "run-9" };
  f.store.set("accepted-runs:task", [old]);
  f.store.set("accepted-runs:followup", [old]);
  assert.equal(
    workerResultRead(f.store, f.binding, { ...f.reference, runId: old.runId }).worker.runId,
    old.runId,
  );
  assert.throws(
    () => workerResultRead(f.store, f.binding, { ...f.reference, runId: "invented" }),
    /not an accepted result/,
  );
});

for (const mismatch of ["scope", "parent", "environment", "thread", "run"] as const) {
  test(`worker result reads reject an unverified ${mismatch}`, (t) => {
    const f = fixture(t);
    if (mismatch === "scope") scopeTo(f.store, ["unrelated"]);
    if (mismatch === "parent")
      f.store.set("chat-session:main", {
        ...f.store.get("chat-session:main")!,
        epoch: "new-epoch",
      });
    const ref = {
      ...f.reference,
      ...(mismatch === "environment" ? { environmentId: "foreign" } : {}),
      ...(mismatch === "thread" ? { threadId: "foreign" } : {}),
      ...(mismatch === "run" ? { runId: "foreign" } : {}),
    };
    assert.throws(() => workerResultRead(f.store, f.binding, ref));
  });
}

test("native input may read accepted history, but an unscoped notification may not", (t) => {
  const f = fixture(t);
  const binding = {
    sourceWorkId: "followup",
    workId: "followup",
    coordinatorRunId: "new-user-run",
  };
  const input = {
    id: "followup",
    workId: "followup",
    sessionId: "main",
    phase: "accepted",
    kind: "user",
    createdAt: "2026-10-26",
  } as const;
  assert.doesNotThrow(() => workerResultRead(f.store, binding, f.reference, input));
  f.store.set("work-kind:followup", "request-control");
  assert.throws(
    () => workerResultRead(f.store, binding, f.reference, input),
    /live user request or a scoped/,
  );
});

test("an async read rechecks scopes, accepted identity and the project", (t) => {
  const f = fixture(t);
  const access = workerResultRead(f.store, f.binding, f.reference);
  f.store.set("workers:task", [{ ...f.worker, projectId: "changed-project" }]);
  assert.throws(() => access.assertCurrent(), /identity changed/);
  f.store.set("workers:task", [f.worker]);
  scopeTo(f.store, ["unrelated"]);
  assert.throws(() => access.assertCurrent(), /outside the tasks this notification concerns/);
});

test("a result check in Tot's conversation reads completed task results without granting execution ownership", async (t) => {
  const { T3 } = await import("../src/t3.ts");
  const { T3ChatCoordinator } = await import("../src/chat/coordinator.ts");
  const f = fixture(t);
  const client = new T3(f.store);
  const chat = new T3ChatCoordinator(
    f.store,
    client,
    f.directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  t.after(() => chat.close());
  const selection = {
    providerId: "codex",
    providerTitle: "Codex",
    modelId: "model",
    modelTitle: "Model",
  };
  f.store.set("coordinator-backend", "tot-t3");
  f.store.set("chat-current-session", "main");
  f.store.set("chat-session:main", {
    backend: "tot-t3",
    id: "main",
    epoch: "epoch",
    environmentId: "env",
    threadId: "main",
    state: "running",
    activeInputId: "control",
    activeRunId: "live-control-run",
    createdAt: "2026-10-26",
    updatedAt: "2026-10-26",
    selection,
  });
  f.store.set("work-source:task", {
    backend: "tot-t3",
    sessionId: "main",
    epoch: "epoch",
    environmentId: "env",
    threadId: "main",
    runId: "old-conversation-run",
  });
  f.store.set("provider-input:control", {
    id: "control",
    workId: "control",
    backend: "tot-t3",
    sessionId: "main",
    phase: "accepted",
    kind: "tool-result",
    runId: "live-control-run",
    createdAt: "2026-10-26",
  });
  f.store.set("work-kind:control", "request-control");
  f.store.db
    .prepare("UPDATE work SET run_id=?,status='running' WHERE id='control'")
    .run("live-control-run");
  chat.synchronized = true;
  t.mock.method(client, "connection", () => ({ environmentId: "env" }));
  t.mock.method(client, "call", async (name: any) => {
    assert.equal(name, "t3_thread_read");
    return {
      thread: { threadId: "worker", projectId: "project", itemCount: 1 },
      items: [
        {
          itemId: "result",
          position: 0,
          runId: "run-10",
          type: "assistant_message",
          status: "completed",
          text: "Completed worker result",
        },
      ],
      nextPosition: 0,
      hasMore: false,
    };
  });
  const execution = { ...f.binding, workId: "task" };
  assert.throws(() => chat.source(execution), /ownership transfer/);
  const result = await chat.tool("main", "tot_worker_activity", f.reference);
  assert.ok(
    result && typeof result === "object" && "items" in result && Array.isArray(result.items),
  );
  assert.equal(result.items[0].text, "Completed worker result");
  assert.throws(() => chat.source(execution), /ownership transfer/);
  assert.equal(f.store.get("work-source:control")?.assignmentWorkId, undefined);
});
