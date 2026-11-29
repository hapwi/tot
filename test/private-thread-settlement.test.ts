import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { PrivateThreadSettlement } from "../src/chat/thread-settlement.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import type { ChatCommand } from "../src/chat/contracts.ts";
import { nativeProjection, nativeRun, nativeThread } from "./fixtures/native-projection.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-private-settle-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  let projection = nativeProjection({
    thread: nativeThread("private"),
    runs: [nativeRun("done", "private", "completed")],
  });
  const calls: ChatCommand[] = [];
  let reads = 0;
  const chat = {
    store,
    active: () => true,
    session: () => ({
      id: "main-session",
      threadId: "main",
      environmentId: "tot-env",
      projectId: "project",
    }),
    rpc: {
      request: async () => {
        reads++;
        return structuredClone(projection);
      },
    },
    command: async (command: ChatCommand) => {
      calls.push(command);
      assert.equal(command.type, "thread.auto-settle");
      assert.equal(command.snapshotAt, projection.thread.updatedAt);
      projection.thread.settledAt = "2026-10-26T01:00:00Z";
    },
  };
  return {
    store,
    chat,
    service: new PrivateThreadSettlement(chat as unknown as T3ChatCoordinator),
    calls,
    get reads() {
      return reads;
    },
    get projection() {
      return projection;
    },
    set projection(value) {
      projection = value;
    },
  };
}
test("settlement uses the native snapshot guard, retains history, and never polls an acknowledged thread", async (t) => {
  const f = fixture(t);
  await f.service.settle("private", "result-1", () => true, "done", "project");
  assert.equal(f.calls.length, 1);
  assert.equal(f.store.get("chat-thread-settlement:private")?.phase, "settled");
  const reads = f.reads;
  await f.service.settle("private", "result-1", () => true, "done", "project");
  assert.equal(f.reads, reads);
  assert.equal(f.projection.runs.length, 1);
});
test("active work, native decisions, children, pins and changed scope prevent settlement", async (t) => {
  for (const block of [
    "active",
    "queued",
    "decision",
    "child",
    "pin",
    "keep-active",
    "disabled",
    "scope",
    "project",
    "main",
  ]) {
    const f = fixture(t);
    if (block === "active" || block === "queued")
      f.projection.runs[0].status = block === "active" ? "running" : "queued";
    if (block === "decision")
      f.projection.runtimeRequests = [{ status: "pending" }] as typeof f.projection.runtimeRequests;
    if (block === "child")
      f.projection.subagents = [{ status: "running" }] as typeof f.projection.subagents;
    if (block === "pin") f.projection.thread.pinnedAt = "now";
    if (block === "keep-active") f.projection.thread.settledOverride = "active";
    if (block === "disabled") f.projection.thread.autoSettleDisabledAt = "now";
    await f.service.settle(
      block === "main" ? "main" : "private",
      block,
      () => block !== "scope",
      "done",
      block === "project" ? "other" : "project",
    );
    assert.equal(f.calls.length, 0, block);
  }
});
test("private children settle only after their exact completed result is retained", async (t) => {
  const f = fixture(t);
  f.projection.thread.lineage.parentThreadId = "main";
  const key = "chat-child-receipt:child-job",
    receipt = {
      taskId: "child-job",
      sessionId: "main-session",
      environmentId: "tot-env",
      threadId: "main",
      childThreadId: "private",
      sourceWorkId: "source",
    };
  f.store.set(key, receipt);
  await f.service.subject(key);
  assert.equal(f.calls.length, 0);
  f.store.set(key, {
    ...receipt,
    resultRetainedAt: "2026-10-26T01:00:00Z",
    result: {
      structuredContent: {
        status: "completed",
        hasPendingChildRuns: false,
        hasPendingQuestion: false,
      },
    },
  });
  await f.service.subject(key);
  assert.equal(f.calls.length, 1);
});

test("background coordination waits for delivery and settles the recorded completed run", async (t) => {
  const f = fixture(t);
  f.store.set("chat-background-session", "background");
  f.store.set("chat-session:background", {
    id: "background",
    backend: "tot-t3",
    threadId: "private",
    projectId: "project",
    environmentId: "tot-env",
    epoch: "background",
    state: "idle",
    activeRunId: null,
    activeInputId: null,
    createdAt: "then",
    updatedAt: "now",
  });
  f.store.set("chat-run:background:done", { id: "done", status: "completed" });
  f.store.set("chat-background-result:result", {
    parentSessionId: "main-session",
    parentEpoch: "epoch",
    delivered: false,
  });
  f.chat.session = () => ({
    id: "main-session",
    threadId: "main",
    environmentId: "tot-env",
    projectId: "project",
    epoch: "epoch",
  });
  await f.service.subject("background");
  assert.equal(f.calls.length, 0);
  f.store.set("chat-background-result:result", {
    parentSessionId: "main-session",
    parentEpoch: "epoch",
    delivered: true,
  });
  await f.service.subject("background");
  assert.equal(f.calls.length, 1);
});

test("settlement never closes an accepted task's thread while another task still uses it", async (t) => {
  const f = fixture(t);
  const { retainTaskIdentity } = await import("../src/task-identity.ts");
  const { acceptTaskFromHost } = await import("../src/task-activity.ts");
  for (const id of ["first", "second"]) {
    f.store.put("work", {
      id,
      project_id: "project",
      coordinator_id: "main",
      request: `Do ${id}`,
      prompt: "",
      status: "blocked",
      thread_id: "main",
      run_id: id,
      activity: "[]",
      created_at: "2026-10-26",
      updated_at: "2026-10-26",
    });
    f.store.set(`workers:${id}`, [
      {
        threadId: "private",
        environmentId: "tot-env",
        runId: "done",
        projectId: "project",
        status: "completed",
      },
    ]);
    retainTaskIdentity(f.store, id);
  }
  const accept = (id: string) =>
    acceptTaskFromHost(f.store, {
      taskId: id,
      action: "accept",
      requestId: `accept-${id}`,
      reason: "User confirmed completion",
      evidence: "This task is finished",
    });
  accept("first");
  await f.service.subject("task-user-acceptance:first");
  assert.equal(f.calls.length, 0);
  accept("second");
  await f.service.subject("task-user-acceptance:second");
  assert.equal(f.calls.length, 1);
});

test("a later private run cannot settle from an older retained result", async (t) => {
  const f = fixture(t);
  f.projection.runs[0].completedAt = "2026-10-27T00:00:00Z";
  await f.service.settle(
    "private",
    "old-result",
    () => true,
    undefined,
    undefined,
    undefined,
    "2026-10-26T00:00:00Z",
  );
  assert.equal(f.calls.length, 0);
});

test("a reported project result keeps its worker available until the user accepts the task", async (t) => {
  const f = fixture(t);
  const workId = "assignment";
  f.store.put("work", {
    id: workId,
    project_id: "project",
    coordinator_id: "main",
    request: "Build the preview.",
    prompt: "",
    status: "completed",
    thread_id: "main",
    run_id: "source",
    activity: "[]",
    created_at: "2026-10-26",
    updated_at: "2026-10-26",
  });
  f.store.set(`workers:${workId}`, [
    {
      threadId: "private",
      environmentId: "tot-env",
      runId: "done",
      projectId: "project",
      status: "completed",
    },
  ]);
  const request = {
    workId,
    sessionId: "main-session",
    epoch: "epoch",
    threadId: "main",
    runId: "source",
    retained: true,
    status: "pending" as const,
    revision: 1,
  };
  f.store.set(`chat-retained-request:${workId}`, request);
  f.service.start();
  try {
    await f.service.flush();
    assert.equal(f.calls.length, 0, "a worker ending a run leaves the assignment open");
    f.store.set(`chat-retained-request:${workId}`, {
      ...request,
      revision: 2,
      status: "addressed",
    });
    await f.service.flush();
    assert.equal(f.calls.length, 0, "reporting the result is not worker closeout");

    const { retainTaskIdentity } = await import("../src/task-identity.ts");
    const { acceptTaskFromHost } = await import("../src/task-activity.ts");
    retainTaskIdentity(f.store, workId);
    acceptTaskFromHost(f.store, {
      taskId: workId,
      action: "accept",
      requestId: "accept-preview",
      reason: "User confirmed completion",
      evidence: "The preview was reviewed and no follow-up remains",
    });
    await f.service.flush();
    assert.equal(f.calls.length, 1);
    assert.equal(f.store.get("chat-thread-settlement:private")?.phase, "settled");
  } finally {
    f.service.close();
  }
});
