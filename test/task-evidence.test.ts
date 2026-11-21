import { requestProgress } from "../src/request-owner.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { seedTaskEvidence } from "./fixtures/task-evidence.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { assertTaskEvidence } from "../src/task-evidence.ts";
import { saveHandoff } from "../src/worker-handoff.ts";
import { recordCheckedHandoff, TaskCheckVerifier } from "../src/task-checks.ts";
import { finishQueuedWork } from "../src/queue.ts";
import { prepareTaskReport } from "../src/task-reports.ts";
import { TaskLifecycle } from "../src/task-lifecycle.ts";
import { ensureGoal, updateGoal } from "../src/goal-progress.ts";
import type { WorkerHandoff } from "../src/worker-handoff.ts";

function fixture(t: test.TestContext, checks: WorkerHandoff["checks"] = []) {
  const { store, coordinator: chat, worker: t3 } = coordinatorFixture(t, T3ChatCoordinator);
  const work = {
    id: "task",
    project_id: "__workspace__",
    coordinator_id: "coordinator",
    thread_id: "coordinator",
    run_id: "coordinator-run",
    request: "Fix the requested bug",
    prompt: "",
    status: "waiting_for_workers",
    created_at: "2026-10-25",
    updated_at: "2026-10-25",
  };
  store.put("work", work);
  store.put("coordinators", {
    id: "coordinator",
    project_id: "project",
    thread_id: "coordinator",
    selection: "{}",
    title: "Tot",
  });
  store.set("connection", { environmentId: "regular" });
  store.set("discovery", { projects: [{ id: "project", workspaceRoot: "/project" }] });
  store.set("work-environment:task", "regular");
  store.set("work-worker-environment:task", "regular");
  const worker = {
    threadId: "worker",
    runId: "worker-run",
    projectId: "project",
    environmentId: "regular",
    status: "completed",
  };
  store.set("workers:task", [worker]);
  const seeded = seedTaskEvidence(store, "task", worker, checks);
  t.mock.method(t3, "call", async (name: string, args: { threadId?: string }) => {
    if (name === "t3_pending_request_list") return { requestIds: [] };
    if (name === "t3_queue_list") return { items: [], nextCursor: null };
    if (args.threadId === "coordinator")
      return {
        thread: {
          threadId: "coordinator",
          projectId: "project",
          latestRunId: "coordinator-run",
          activeRunId: "coordinator-run",
        },
      };
    return {
      thread: { ...worker, latestRunId: worker.runId, activeRunId: null, pendingRequestCount: 0 },
      recentRuns: [{ runId: worker.runId, status: "completed" }],
      items: [
        {
          itemId: "terminal",
          runId: worker.runId,
          sourceThreadId: "worker",
          visibility: "local",
          createdBy: "agent",
          type: "assistant_message",
          status: "completed",
          text: "The result",
          textTruncated: false,
          nextTextOffset: null,
        },
      ],
    };
  });
  t.mock.method(chat, "session", () => ({ activeInputId: "task" }));
  store.set("provider-input:task", { workId: "task" });
  t.mock.method(chat, "source", () => ({
    assertCurrent() {},
    verify: async () => ({ thread: {}, provenance: {} }),
  }));
  const ref = { workId: "task", environmentId: "regular", threadId: "worker", runId: "worker-run" };
  const handoff = (checks: WorkerHandoff["checks"], override = {}) => {
    const receipt = saveHandoff(
      store,
      { ...ref, ...override },
      { summary: "Result", changedFiles: [], checks, unfinished: [], proof: [] },
    );
    recordCheckedHandoff(store, receipt, "project", {
      thread: { id: "worker", projectId: "project" },
      runs: [{ id: "worker-run", status: "completed" }],
      turnItems: checks.map((check, ordinal) => ({
        id: `check-${ordinal}`,
        type: "command_execution",
        threadId: "worker",
        runId: "worker-run",
        input: check.command,
        ordinal,
        status: "completed",
        exitCode: check.result === "passed" ? 0 : 1,
      })),
    });
    return receipt;
  };
  return { store, chat, t3, work, worker, ...seeded, ref, handoff };
}
const passed = [{ command: "focused check", result: "passed" }] satisfies WorkerHandoff["checks"];

test("completion reads the accepted legacy environment while preserving check evidence and stops", async (t) => {
  const f = fixture(t, passed);
  const legacy = { connection: () => ({ environmentId: "regular" }), call: f.t3.call.bind(f.t3) };
  t.mock.method(f.t3, "connection", () => ({ environmentId: "native" }));
  f.t3.roles = { workerEnvironmentClient: () => legacy } as never;
  t.mock.method(f.t3, "call", async () => {
    throw new Error("Wrong environment");
  });
  const assess = () =>
    f.chat.tool("session", "tot_outcome", {
      status: "completed",
      evidence: "Exact checked result",
    });
  await assess();
  assert.equal(f.store.get("provider-outcome:task")?.status, "completed");
  f.store.set("stopped-run:worker-run", true);
  await assert.rejects(assess(), /stop/);
});
const notRun = [{ command: "focused check", result: "not-run" }] satisfies WorkerHandoff["checks"];

for (const checks of [
  [],
  notRun,
  [{ command: "focused check", result: "failed" }],
  [...passed, { command: "another check", result: "failed" }],
] satisfies WorkerHandoff["checks"][]) {
  test(`unexecuted or failed checks refuse completion: ${JSON.stringify(checks)}`, async (t) => {
    const f = fixture(t, checks);
    assert.throws(() => assertTaskEvidence(f.store, "task"), /Task evidence/);
    await assert.rejects(
      f.chat.tool("session", "tot_outcome", { status: "completed", evidence: "Worker said done" }),
      /Task evidence/,
    );
    assert.equal(f.store.get("provider-outcome:task"), null);
    assert.equal(f.store.all("work", "id=?", "task")[0].status, "waiting_for_workers");
    // Reporting a blocker remains available.
    await f.chat.tool("session", "tot_outcome", {
      status: "blocked",
      evidence: "Checks are missing or failed",
    });
    assert.equal(f.store.get("provider-outcome:task")?.status, "blocked");
  });
}

test("passing exact-run evidence or a reasoned contract exemption permits assessment", async (t) => {
  const f = fixture(t, passed);
  await f.chat.tool("session", "tot_outcome", {
    status: "completed",
    evidence: "Focused check passed",
  });
  assert.equal(f.store.get("provider-outcome:task")?.status, "completed");
  f.handoff(notRun);
  f.store.set(f.key, {
    ...f.store.get(f.key)!,
    contract: {
      ...f.contract,
      requiredEvidence: {
        checks: "not-applicable",
        reason: "Read-only source audit; no executable behavior changed",
      },
    },
  });
  assert.doesNotThrow(() => assertTaskEvidence(f.store, "task"));
  f.handoff([{ command: "unexpected failure", result: "failed" }]);
  assert.throws(() => assertTaskEvidence(f.store, "task"), /failed check/);
});

test("a foreign or old run's checks and a missing contract cannot satisfy the current run", (t) => {
  const f = fixture(t);
  f.handoff(passed, { runId: "old-run" });
  f.handoff(passed, { workId: "other" });
  f.handoff(passed, { environmentId: "foreign" });
  assert.throws(() => assertTaskEvidence(f.store, "task"), /executed passing check/);
  f.store.set(f.key, { ...f.store.get(f.key)!, contract: undefined });
  assert.throws(() => assertTaskEvidence(f.store, "task"), /saved task contract/);
});

test("queued assessment stays blocked with its reason until exact-run checks pass", (t) => {
  const f = fixture(t);
  f.store.set("queue", [{ id: "queued", workId: "task", status: "running" }] as never);
  const text = '<tot-outcome work-id="task" status="completed">Done</tot-outcome>';
  finishQueuedWork(f.store, "task", "completed", text);
  assert.equal(f.store.get("queue")![0].status, "blocked");
  assert.match(f.store.get("queue")![0].evidence!, /executed passing check/);
  f.handoff(passed);
  finishQueuedWork(f.store, "task", "completed", text);
  assert.equal(f.store.get("queue")![0].status, "completed");
});

test("local-review reports and lifecycle verification refuse unchecked evidence without discarding the report", async (t) => {
  const f = fixture(t);
  const event = {
    workId: "task",
    environmentId: "regular",
    threadId: "worker",
    runId: "worker-run",
    update: { kind: "completed" },
  };
  f.store.set("worker-report:result", { event, phase: "pending" } as never);
  f.store.set("work-source:control", { sessionId: "session" });
  f.store.set("worker-control:control", {
    workId: "task",
    threadId: "worker",
    runId: "worker-run",
    reportKey: "worker-report:result",
  } as never);
  const input = { kind: "review", status: "local-review", summary: "Review this result" } as const;
  assert.throws(
    () => prepareTaskReport(f.store, { ...f.work, id: "control" } as never, input),
    /Task evidence/,
  );
  assert.equal(f.store.get("worker-report:result")?.phase, "pending");
  await assert.rejects(
    new TaskLifecycle(f.store, f.t3).verify(
      "task",
      [{ threadId: "worker", runId: "worker-run", itemId: "terminal" }],
      true,
    ),
    /Task evidence/,
  );
  f.handoff(passed);
  assert.ok(prepareTaskReport(f.store, { ...f.work, id: "control" } as never, input));
});

test("goal review refuses unchecked reports, then preserves versioned progress when checks pass", async (t) => {
  const f = fixture(t);
  ensureGoal(f.store, "task", "project");
  const input = {
    workId: "task",
    coordinatorRunId: "coordinator-run",
    requestId: "review-request-0001",
    projectId: "project",
    version: 0,
    title: "Fix bug",
    summary: "Ready for review",
    stage: "local-review",
    done: [
      {
        text: "Implemented",
        evidence: { threadId: "worker", runId: "worker-run", itemId: "terminal" },
      },
    ],
    next: [],
  };
  await assert.rejects(updateGoal(f.store, f.t3, input), /Task evidence/);
  assert.equal(requestProgress(f.store, "task")?.version, 0);
  f.handoff(passed);
  const receipt = await updateGoal(f.store, f.t3, input);
  assert.equal(receipt.version, 1);
});

test("every worker must satisfy its own evidence policy; a reviewed part uses only its selected run", (t) => {
  const f = fixture(t, passed);
  f.store.put("work", { ...f.work, id: "revision" });
  f.store.set("work-goal:revision", "task");
  const worker = { ...f.worker, threadId: "other-worker", runId: "other-run" };
  f.store.set("workers:revision", [worker]);
  seedTaskEvidence(f.store, "revision", worker, notRun);
  assert.throws(() => assertTaskEvidence(f.store, "task"), /executed passing check/);
  assert.doesNotThrow(() =>
    assertTaskEvidence(f.store, "task", [{ threadId: "worker", runId: "worker-run" }]),
  );
});

for (const stoppedDuringRead of [false, true]) {
  test(`report readiness verifies in the same tool call and preserves a concurrent stop: ${stoppedDuringRead}`, async (t) => {
    const f = fixture(t);
    saveHandoff(f.store, f.ref, {
      summary: "Result",
      changedFiles: [],
      checks: passed,
      unfinished: [],
      proof: [],
    });
    f.store.put("work", { ...f.work, id: "control", run_id: "control-run" });
    f.store.set("provider-input:control", { workId: "control" });
    f.store.set("work-source:control", { sessionId: "session" });
    f.store.set("worker-report:result", {
      event: { ...f.ref, update: { kind: "completed" } },
      phase: "pending",
    } as never);
    f.store.set("worker-control:control", {
      workId: "task",
      threadId: "worker",
      runId: "worker-run",
      reportKey: "worker-report:result",
    } as never);
    t.mock.method(f.chat, "session", () => ({ activeInputId: "control" }));
    let reads = 0;
    f.chat.checkVerifier = new TaskCheckVerifier(f.store, async () => {
      reads++;
      if (stoppedDuringRead) f.store.set("stop:task", true);
      return {
        thread: { id: "worker", projectId: "project" },
        runs: [{ id: "worker-run", status: "completed" }],
        turnItems: [
          {
            id: "check",
            type: "command_execution",
            threadId: "worker",
            runId: "worker-run",
            input: "focused check",
            status: "completed",
            exitCode: 0,
          },
        ],
      };
    });
    const call = () =>
      f.chat.tool("session", "tot_task_update", {
        kind: "review",
        status: "local-review",
        summary: "Ready to review",
      });
    if (stoppedDuringRead) {
      await assert.rejects(call(), /exact accepted worker/);
      assert.equal(f.store.get("worker-report:result")?.phase, "pending");
    } else {
      assert.ok(await call());
      assert.ok(await call());
      assert.equal(
        reads,
        1,
        "the readiness call needs no separate model tool call or repeated read",
      );
      assert.equal(f.store.get("worker-report:result")?.phase, "prepared");
    }
  });
}
