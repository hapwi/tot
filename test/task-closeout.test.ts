import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import { TaskLifecycle } from "../src/task-lifecycle.ts";
import { taskReference } from "../src/autonomous-coordination.ts";
import { workSummary } from "../src/work-summary.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-closeout-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("chat-t3-runtime", { environmentId: "native" } as never);
  const calls: string[] = [];
  const deleted = new Set<string>();
  const state = { running: false, pending: false };
  t.mock.method(
    T3ChatClient.prototype,
    "request",
    async (method: string, args: { threadId: string }) => {
      calls.push(`${method}:${args.threadId}`);
      if (method === "orchestration.dispatchCommand") {
        deleted.add(args.threadId);
        return {};
      }
      return {
        thread: {
          id: args.threadId,
          projectId: "project",
          deletedAt: deleted.has(args.threadId) ? "now" : null,
        },
        runs: [{ status: state.running ? "running" : "failed" }],
        runtimeRequests: state.pending ? [{ status: "pending" }] : [],
        subagents: [],
      };
    },
  );
  for (const id of ["selected", "follow-up", "unrelated"]) {
    store.put("work", {
      id,
      project_id: "workspace",
      coordinator_id: "chat",
      request: id,
      prompt: "",
      status: "failed",
      created_at: "2026-11-02",
      updated_at: "2026-11-02",
    });
    store.set(`workers:${id}`, [
      {
        threadId: id,
        runId: `run-${id}`,
        projectId: "project",
        environmentId: "native",
        status: "failed",
      },
    ]);
    store.set(`task-identity:${id}`, { id, title: id, request: id, createdAt: "2026-11-02" });
  }
  store.set("work-goal:follow-up", "selected");
  store.put("messages", {
    id: "shared-chat",
    project_id: "workspace",
    work_id: "selected",
    role: "user",
    text: "Keep our conversation",
    created_at: "now",
  });
  store.set("worker-report:owned", { event: { workId: "selected" }, text: "Own history" });
  store.set("worker-report:other", { event: { workId: "unrelated" }, text: "Other history" });
  const service = new TaskLifecycle(store, new T3(store));
  t.after(() => service.close());
  const input = {
    action: "close-out",
    workId: "selected",
    requestId: "close-selected",
    reason: "User closed this task",
    evidence: "close it out",
  } as const;
  return { store, service, calls, deleted, state, input };
}

test("explicit close-out deletes only selected task records and native threads, never records delivery, and retries safely", async (t) => {
  const f = fixture(t);
  f.store.set("queued-launch:own", {
    requestWorkId: "selected",
    blockingWorkId: "unrelated",
    recordedAt: "now",
  });
  f.store.set("queued-launch:other", {
    requestWorkId: "unrelated",
    blockingWorkId: "selected",
    recordedAt: "now",
  });
  for (const [key, workId] of [["own", "selected"], ["other", "unrelated"]]) {
    f.store.set(`focused-scope:${key}`, {
      workId,
      receiptKey: `native-mcp:${workId}:launch`,
      projectId: "tot",
      environmentId: "native",
      workspace: { type: "root" },
      scope: { key: workId, files: ["*"], dependsOn: [], integrationOwnerWorkId: workId },
      recordedAt: "now",
    });
  }
  const result = await f.service.command(f.input);
  assert.equal(result.status, "closed-out");
  assert.equal(f.store.get("queued-launch:own"), null);
  assert.ok(f.store.get("queued-launch:other"));
  assert.equal(f.store.get("focused-scope:own"), null);
  assert.ok(f.store.get("focused-scope:other"));
  assert.deepEqual([...f.deleted].sort(), ["follow-up", "selected"]);
  assert.deepEqual(
    f.store.all("work").map((row) => row.id),
    ["unrelated"],
  );
  assert.equal(f.store.get("task-identity:selected"), null);
  assert.equal(f.store.get("worker-report:owned"), null);
  assert.ok(f.store.get("worker-report:other"));
  assert.equal(f.store.all("messages")[0].text, "Keep our conversation");
  assert.equal(f.store.get("task-user-acceptance:selected"), null);
  assert.equal(f.store.get("task-lifecycle:selected"), null);
  assert.equal(f.store.get("closed-worker:native:selected")?.taskId, "selected");
  const count = f.calls.length;
  assert.deepEqual(await f.service.command(f.input), result);
  assert.equal(f.calls.length, count);
  assert.ok(!workSummary(f.store).items.some((item) => item.id === "selected"));
});

for (const guard of ["active", "pending", "stop", "shared", "external"]) {
  test(`close-out preserves all history when ${guard} prevents deletion`, async (t) => {
    const f = fixture(t);
    if (guard === "active") f.state.running = true;
    if (guard === "pending") f.state.pending = true;
    if (guard === "stop") f.store.set("stop:selected", { requestedAt: "now" });
    if (guard === "shared") f.store.set("workers:unrelated", f.store.get("workers:selected"));
    if (guard === "external")
      f.store.set("workers:selected", [
        { ...f.store.get("workers:selected")![0], environmentId: "external" },
      ]);
    await assert.rejects(f.service.command(f.input));
    assert.equal(f.deleted.size, 0);
    assert.equal(f.store.all("work").length, 3);
    assert.ok(f.store.get("worker-report:owned"));
    if (guard === "stop") assert.ok(f.store.get("stop:selected"));
  });
}

import { idleThreadDeletionRejection } from "../backend/packages/shared/src/idleThreadDeletion.ts";

test("native close-out guard rejects new or active runs and pending decisions at deletion time", () => {
  const idle = { runs: [{ id: "r1", status: "failed" }], runtimeRequests: [], subagents: [] };
  assert.equal(idleThreadDeletionRejection(["r1"], idle), undefined);
  assert.equal(
    idleThreadDeletionRejection(["r1"], {
      ...idle,
      runs: [...idle.runs, { id: "r2", status: "completed" }],
    }),
    "The worker changed since it was inspected. Review its current work before deleting.",
  );
  assert.equal(
    idleThreadDeletionRejection(["r1"], { ...idle, runs: [{ id: "r1", status: "running" }] }),
    "This worker is still active. Let it finish or stop it separately before deleting.",
  );
  assert.equal(
    idleThreadDeletionRejection(["r1"], { ...idle, runtimeRequests: [{ status: "pending" }] }),
    "This worker has a pending decision. Resolve it before deleting.",
  );
  assert.equal(
    idleThreadDeletionRejection(["r1"], { ...idle, subagents: [{ status: "running" }] }),
    "This worker still has unfinished child work. Review it before deleting.",
  );
});

test("closing from a selected task follow-up preserves the live main conversation and detaches its task association", async (t) => {
  const f = fixture(t);
  f.store.put("work", { ...f.store.all("work", "id=?", "follow-up")[0], status: "running" });
  const result = await f.service.command(f.input, {
    workId: "follow-up",
    evidence: "close it out",
  });
  assert.equal(result.status, "closed-out");
  assert.ok(f.store.all("work", "id=?", "follow-up")[0]);
  assert.equal(f.store.get("work-goal:follow-up"), null);
  assert.equal(f.store.get("workers:follow-up"), null);
  assert.equal(
    taskReference(f.store, 'Again\n<tot-task-reference>{"taskId":"follow-up"}</tot-task-reference>')
      .taskId,
    null,
  );
  assert.ok(
    !workSummary(f.store).items.some((item) => item.id === "selected" || item.id === "follow-up"),
  );
});
