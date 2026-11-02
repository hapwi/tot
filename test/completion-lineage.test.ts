import { seedTaskEvidence } from "./fixtures/task-evidence.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { T3 } from "../src/t3.ts";
import type { T3ToolName } from "../src/shared/t3-contracts.ts";
import { Store } from "../src/store.ts";
import { Engine } from "../src/engine.ts";
import { workExecution } from "../src/work-execution.ts";
import { delegatedLineage } from "../src/worker-lineage.ts";
const tool = (
  position: number,
  runId: string,
  name: string,
  input: { title?: string; taskId?: string },
  output: {
    taskId: string;
    childThreadId: string;
    childRunId: string;
    status?: string;
    workState?: string;
  },
) => ({
  position,
  runId,
  itemId: "tool-" + position,
  type: "dynamic_tool",
  text: JSON.stringify({ toolName: "t3-code." + name, input, output }),
});
const delegate = tool(
  1,
  "owner-5",
  "delegate_task",
  { title: "Scoped child" },
  { taskId: "task-1", childThreadId: "child", childRunId: "child-1", status: "running" },
);
const notice = {
  position: 3,
  runId: "owner-6",
  itemId: "notice",
  type: "notification",
  text: 'Delegated task "Scoped child" finished',
};
const consumed = tool(
  4,
  "owner-6",
  "task_status",
  { taskId: "task-1" },
  {
    taskId: "task-1",
    childThreadId: "child",
    childRunId: "child-1",
    status: "completed",
    workState: "result_available",
  },
);
function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-lineage-"));
  let store = new Store(directory);
  const state = {
    childDone: false,
    ownerDone: false,
    archived: false,
    lostAck: false,
    ambiguous: false,
  };
  const calls: { name: T3ToolName; args: Record<string, unknown> }[] = [];
  const accepted = new Map<string, { runId: string; messageId: string; status: string }>();
  store.set("discovery", { projects: [{ id: "project" }], providers: [] });
  store.put("coordinators", {
    id: "coord",
    project_id: "scratch",
    title: "Tot",
    thread_id: "coordinator",
    selection: "{}",
  });
  const work = {
    id: "lineage-outcome-aaa",
    project_id: "__workspace__",
    coordinator_id: "coord",
    thread_id: "coordinator",
    run_id: "request",
    status: "waiting_for_workers",
    request: "Deliver scoped work",
    prompt: "",
    result: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
  store.put("work", work);
  store.set("work-environment:" + work.id, "env");
  store.set("workers:" + work.id, [
    {
      threadId: "owner",
      runId: "owner-5",
      status: "completed",
      environmentId: "env",
      projectId: "project",
    },
  ]);
  store.set("waiting-workers:" + work.id + ":request", true);
  store.set("queue", [{ workId: work.id, kind: "request", status: "running" }]);
  const t3 = new T3({
    get get() {
      return store.get.bind(store);
    },
    set: (key, value) => store.set(key, value),
  });
  store.set("connection", { environmentId: "env", credentialId: "fixture" });
  t.mock.method(t3, "call", async (name: T3ToolName, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "list_thread_pull_requests") return { pullRequests: [] };
    if (name === "t3_thread_send") {
      assert.ok(typeof args.clientRequestId === "string");
      assert.equal(args.threadId, "coordinator");
      if (state.archived)
        throw Error("Thread coordinator is archived and cannot receive messages.");
      if (!accepted.has(args.clientRequestId))
        accepted.set(args.clientRequestId, {
          runId: "report",
          messageId: args.clientRequestId,
          status: "running",
        });
      if (state.lostAck) {
        state.lostAck = false;
        throw Error("Controlled lost ACK");
      }
      return accepted.get(args.clientRequestId);
    }
    if (name === "t3_thread_read") {
      if (args.threadId === "owner")
        return {
          thread: {
            projectId: "project",
            title: "Owner",
            latestRunId: state.childDone ? "unrelated-latest" : "owner-5",
          },
          recentRuns: [
            { runId: "owner-5", status: "completed", completedAt: "2026-01-01T01:00:00Z" },
            {
              runId: "owner-6",
              status: state.ownerDone ? "completed" : "running",
              completedAt: state.ownerDone ? "2026-01-01T01:10:00Z" : null,
            },
            { runId: "unrelated-latest", status: "running" },
          ],
          items:
            args.view === "activity"
              ? [
                  delegate,
                  ...(state.childDone
                    ? [
                        notice,
                        consumed,
                        ...(state.ambiguous
                          ? [
                              {
                                position: 2,
                                runId: "owner-6",
                                type: "user_message",
                                text: "Separate request",
                              },
                            ]
                          : []),
                      ]
                    : []),
                ]
              : [],
          hasMore: false,
        };
      if (args.threadId === "child")
        return {
          thread: {
            projectId: "project",
            parentThreadId: "owner",
            relationshipToParent: "subagent",
            title: "Child",
          },
          recentRuns: [
            {
              runId: "child-1",
              status: state.childDone ? "completed" : "running",
              completedAt: state.childDone ? "2026-01-01T01:05:00Z" : null,
            },
          ],
          items: [],
          hasMore: false,
        };
      return {
        thread: {
          projectId: "scratch",
          archived: state.archived,
          status: "completed",
          activeRunId: null,
        },
        recentRuns: [
          { runId: "request", status: "completed" },
          { runId: "report", status: "completed" },
        ],
        items: accepted.size
          ? [
              {
                itemId: "final",
                runId: "report",
                type: "assistant_message",
                createdBy: "agent",
                text: `Delivered. <tot-outcome work-id="${work.id}" status="completed">Integrated checks passed</tot-outcome>`,
                position: 10,
                updatedAt: "2026-01-01T02:00:00Z",
              },
            ]
          : [],
        hasMore: false,
      };
    }
    if (name === "t3_thread_wait") return { status: "completed" };
    throw Error("Unexpected " + name);
  });
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    get store() {
      return store;
    },
    state,
    t3,
    calls,
    accepted,
    work,
    reopen() {
      store.close();
      store = new Store(directory);
    },
  };
}
test("yielded parent keeps exact child and automatic continuation owned until delivered once", async (t) => {
  const f = fixture(t);
  let e = new Engine(f.store, f.t3);
  assert.equal(await e.readWork(e.work(f.work.id)), "waiting_for_workers");
  assert.equal(f.accepted.size, 0, "active child is not a terminal outcome");
  assert.equal(
    workExecution({ ...e.work(f.work.id), workers: f.store.get(`workers:${f.work.id}`, []) }).phase,
    "running",
  );
  f.state.childDone = true;
  assert.equal(await e.readWork(e.work(f.work.id)), "waiting_for_workers");
  assert.equal(f.accepted.size, 0, "integration continuation is still executing");
  assert.ok(f.store.get(`workers:${f.work.id}`, []).some((w) => w.runId === "owner-6"));
  assert.ok(!f.store.get(`workers:${f.work.id}`, []).some((w) => w.runId === "unrelated-latest"));
  // Completion also requires the exact automatic continuation's accepted contract and checks.
  for (const worker of f.store.get(`workers:${f.work.id}`, []))
    seedTaskEvidence(f.store, f.work.id, worker);
  f.state.ownerDone = true;
  f.state.archived = true;
  assert.equal(await e.readWork(e.work(f.work.id)), "waiting_for_workers");
  assert.equal(f.accepted.size, 0);
  assert.ok(f.store.get(`completion-intent:${f.work.id}`)?.error);
  assert.equal(
    workExecution(
      { ...e.work(f.work.id), workers: f.store.get(`workers:${f.work.id}`, []) },
      f.store.get(`run-state:${f.work.id}`),
    ).phase,
    "idle",
  );
  assert.equal(
    f.calls.some((c) => c.name === "t3_thread_organize"),
    false,
  );
  f.reopen();
  e = new Engine(f.store, f.t3);
  f.state.archived = false;
  f.state.lostAck = true;
  assert.equal(await e.readWork(e.work(f.work.id)), "waiting_for_workers");
  assert.equal(f.accepted.size, 1);
  f.reopen();
  e = new Engine(f.store, f.t3);
  await e.readWork(e.work(f.work.id));
  assert.equal(f.accepted.size, 1, "same persisted report ID after uncertain ACK");
  assert.equal(await e.readWork(e.work(f.work.id)), "completed");
  assert.equal(f.store.get("queue", [])[0].status, "completed");
  assert.equal(f.store.get(`completion-intent:${f.work.id}`)?.phase, "delivered");
  const messages = f.store.all("messages").length;
  await e.readWork(e.work(f.work.id));
  assert.equal(f.store.all("messages").length, messages);
});
test("ambiguous or user-initiated later turns cannot establish automatic ownership", () => {
  const p = { threadId: "owner", runId: "owner-5" };
  assert.equal(delegatedLineage([delegate, notice, consumed], p).continuations[0].runId, "owner-6");
  assert.equal(
    delegatedLineage(
      [
        delegate,
        notice,
        consumed,
        {
          itemId: "unrelated-input",
          position: 2,
          runId: "owner-6",
          type: "user_message",
          text: "Unrelated work",
        },
      ],
      p,
    ).continuations.length,
    0,
  );
  assert.equal(
    delegatedLineage(
      [
        delegate,
        notice,
        consumed,
        tool(
          0,
          "another-run",
          "delegate_task",
          { title: "Scoped child" },
          { taskId: "other", childThreadId: "other", childRunId: "other-run" },
        ),
      ],
      p,
    ).continuations.length,
    0,
  );
  assert.equal(
    delegatedLineage([{ ...delegate, type: "user_message" }, notice, consumed], p).tasks.length,
    0,
  );
});

test("unproven continuation stays visibly unknown and waiting work is never auto archived", async (t) => {
  const f = fixture(t);
  f.state.childDone = true;
  f.state.ownerDone = true;
  f.state.ambiguous = true;
  const e = new Engine(f.store, f.t3);
  assert.equal(await e.readWork(e.work(f.work.id)), "waiting_for_workers");
  assert.equal(
    workExecution({ ...e.work(f.work.id), workers: f.store.get(`workers:${f.work.id}`, []) }).phase,
    "unknown",
  );
  assert.equal(f.accepted.size, 0);
  assert.equal(await e.readWork(e.work(f.work.id)), "waiting_for_workers");
  assert.equal(
    f.calls.some((c) => c.name === "t3_thread_organize"),
    false,
  );
});
