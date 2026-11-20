import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { settleToldTasks } from "../src/task-settlement.ts";
import { adoptRestartedRun } from "../src/chat/restart-ownership.ts";
import { retainUnassessedAssignment } from "../src/coordinator-source.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-task-settlement-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.put("work", {
    id: "task",
    project_id: "p",
    coordinator_id: "tot-t3:main",
    request: "Add average",
    prompt: "",
    status: "waiting_for_workers",
    run_id: "tot-run",
    created_at: "2026-11-12",
    updated_at: "2026-11-12",
  });
  const worker = (runId: string, status: string, completedAt: string) => ({
    environmentId: "env",
    projectId: "p",
    threadId: "worker",
    runId,
    status,
    completedAt,
  });
  const report = (runId: string, kind: string, told: boolean) =>
    store.set(
      `worker-report:${runId}` as never,
      {
        key: `worker-wake:${runId}`,
        phase: "pending",
        event: {
          workId: "task",
          environmentId: "env",
          threadId: "worker",
          runId,
          update: { kind },
        },
        ...(told ? { toldAt: "2026-11-12T10:00:00Z" } : {}),
      } as never,
    );
  const status = () => store.all("work", "id=?", "task")[0].status;
  return { store, worker, report, status };
}

test("a task whose workers finished and whose results were told takes the latest run's result", (t) => {
  const f = fixture(t);
  f.store.set("workers:task", [
    f.worker("first", "failed", "2026-11-12T09:00:00Z"),
    f.worker("retry", "completed", "2026-11-12T09:30:00Z"),
  ]);
  f.report("first", "failed", true);
  f.report("retry", "completed", true);
  assert.equal(settleToldTasks(f.store), 1);
  assert.equal(f.status(), "completed");
  assert.equal(f.store.get("provider-outcome:task"), null, "no assessment is invented");
  assert.equal(settleToldTasks(f.store), 0, "a settled task is left alone");
});

test("a failed latest run settles the task as failed", (t) => {
  const f = fixture(t);
  f.store.set("workers:task", [f.worker("run", "failed", "2026-11-12T09:00:00Z")]);
  f.report("run", "failed", true);
  settleToldTasks(f.store);
  assert.equal(f.status(), "failed");
});

for (const [name, setup] of [
  [
    "a worker still runs",
    (f: ReturnType<typeof fixture>) => {
      f.store.set("workers:task", [
        f.worker("a", "completed", "2026-11-12T09:00:00Z"),
        f.worker("b", "running", ""),
      ]);
      f.report("a", "completed", true);
    },
  ],
  [
    "a result was not told yet",
    (f: ReturnType<typeof fixture>) => {
      f.store.set("workers:task", [f.worker("a", "completed", "2026-11-12T09:00:00Z")]);
      f.report("a", "completed", false);
    },
  ],
  [
    "a result was not captured yet",
    (f: ReturnType<typeof fixture>) => {
      f.store.set("workers:task", [f.worker("a", "completed", "2026-11-12T09:00:00Z")]);
    },
  ],
  [
    "the task was stopped",
    (f: ReturnType<typeof fixture>) => {
      f.store.set("workers:task", [f.worker("a", "completed", "2026-11-12T09:00:00Z")]);
      f.report("a", "completed", true);
      f.store.set("stop:task", { requestedAt: "2026-11-12", completed: false } as never);
    },
  ],
  [
    "its only run was stopped",
    (f: ReturnType<typeof fixture>) => {
      f.store.set("workers:task", [f.worker("a", "interrupted", "2026-11-12T09:00:00Z")]);
    },
  ],
] as const)
  test(`a task keeps waiting when ${name}`, (t) => {
    const f = fixture(t);
    setup(f);
    assert.equal(settleToldTasks(f.store, "2026-11-12T09:30:00Z"), 0);
    assert.equal(f.status(), "waiting_for_workers");
  });

test("a task whose runs were all stopped takes the last stop's status once no restart can continue it", (t) => {
  const f = fixture(t);
  f.store.set("workers:task", [
    f.worker("a", "cancelled", "2026-11-12T08:00:00Z"),
    f.worker("b", "interrupted", "2026-11-12T09:00:00Z"),
  ]);
  assert.equal(
    settleToldTasks(f.store, "2026-11-12T09:59:00Z"),
    0,
    "a restart may still continue it",
  );
  assert.equal(settleToldTasks(f.store, "2026-11-12T10:00:00Z"), 1);
  assert.equal(f.status(), "interrupted");
});

test("a result from before worker reports existed counts as told after a day", (t) => {
  const f = fixture(t);
  f.store.set("workers:task", [f.worker("a", "completed", "2026-11-12T09:00:00Z")]);
  assert.equal(settleToldTasks(f.store, "2026-11-13T08:59:00Z"), 0);
  assert.equal(settleToldTasks(f.store, "2026-11-13T09:00:00Z"), 1);
  assert.equal(f.status(), "completed");
  // A result that has a report still waits until Tot told it.
  const g = fixture(t);
  g.store.set("workers:task", [g.worker("a", "completed", "2026-11-12T09:00:00Z")]);
  g.report("a", "completed", false);
  assert.equal(settleToldTasks(g.store, "2026-11-20T00:00:00Z"), 0);
});

test("a restart that continues a stopped worker run reopens its settled task", (t) => {
  const f = fixture(t);
  f.store.set("workers:task", [f.worker("a", "interrupted", "2026-11-12T09:00:00Z")]);
  settleToldTasks(f.store, "2026-11-12T10:00:00Z");
  assert.equal(f.status(), "interrupted");
  adoptRestartedRun(f.store, "env", {
    id: "a2",
    threadId: "worker",
    status: "running",
    restartContinuationOfRunId: "a",
    userMessageId: "message:restart-continuation:a",
  } as never);
  assert.equal(f.status(), "waiting_for_workers");
  assert.equal(f.store.get("workers:task")![0]!.runId, "a2");
});

test("an unassessed conversation task that settled is not reopened, so the two writers converge", (t) => {
  // 0.16.1 hosts never answered after start: 143 such tasks flipped between these two writers on
  // every pass, and each write re-ran the store listeners until the update was rolled back.
  const f = fixture(t);
  f.store.set("chat-current-session", "session");
  f.store.set("chat-session:session" as never, { id: "session", epoch: "epoch" } as never);
  f.store.set(
    "work-source:task" as never,
    { backend: "tot-t3", sessionId: "session", epoch: "epoch" } as never,
  );
  f.store.set(
    "provider-input:task" as never,
    { nativeClient: true, phase: "terminal", status: "completed" } as never,
  );
  f.store.set("workers:task", [f.worker("run", "completed", "2026-11-12T09:00:00Z")]);
  f.report("run", "completed", false);
  const retain = () =>
    retainUnassessedAssignment(f.store, f.store.all("work", "id=?", "task")[0]!).status;
  f.store.put("work", { ...f.store.all("work", "id=?", "task")[0]!, status: "completed" });
  assert.equal(
    retain(),
    "waiting_for_workers",
    "an untold result keeps the task waiting for its assessment",
  );
  f.report("run", "completed", true);
  let writes = 0;
  f.store.subscribe((table) => {
    if (table === "work") writes++;
  });
  assert.equal(settleToldTasks(f.store), 1);
  for (let pass = 0; pass < 3; pass++) {
    assert.equal(retain(), "completed");
    assert.equal(settleToldTasks(f.store), 0);
  }
  assert.equal(writes, 1, "one settlement write, then no further writes");
});

test("a request kept open for its task closes once the task is finished, and only then", async (t) => {
  const { settleFinishedTaskRequests } = await import("../src/chat/requests.ts");
  const { taskAcceptanceScope } = await import("../src/task-acceptance.ts");
  const f = fixture(t);
  f.store.put("work", {
    ...f.store.all("work", "id=?", "task")[0],
    status: "awaiting_request_review",
  });
  const request = {
    workId: "task",
    sessionId: "s",
    epoch: "e",
    threadId: "tot-chat:s",
    runId: "tot-run",
    retained: true,
    retention: "task" as const,
    status: "pending" as const,
    reason: null,
    revision: 3,
  };
  f.store.set("chat-retained-request:task", request);
  const state = () => f.store.get("chat-retained-request:task")!.status;

  f.store.set("workers:task", [f.worker("run", "running", "")]);
  f.report("run", "completed", true);
  assert.equal(settleFinishedTaskRequests(f.store), 0, "a running worker keeps the request open");

  f.store.set("workers:task", [f.worker("run", "completed", "2026-11-12T09:00:00Z")]);
  f.report("run", "completed", false);
  assert.equal(settleFinishedTaskRequests(f.store), 0, "an untold result keeps the request open");

  f.report("run", "completed", true);
  assert.equal(settleFinishedTaskRequests(f.store), 0);
  assert.equal(state(), "pending");
  settleFinishedTaskRequests(f.store);
  assert.equal(
    f.store.db
      .prepare(
        "SELECT count(*) AS n FROM settings WHERE key GLOB 'chat-request-review:s:task-result-*'",
      )
      .get()?.n,
    1,
    "worker delivery schedules one assessment of the original request",
  );

  // A previously blocked request also settles when the user closes its exact scope.
  f.store.set("chat-retained-request:task", { ...request, status: "blocked", pendingWorkerDelivery: { threadId: "old-worker" } });
  assert.equal(settleFinishedTaskRequests(f.store), 0);
  f.report("run", "completed", false);
  f.store.set("task-dismissal:task", {
    scopeBasis: taskAcceptanceScope(f.store, "task"),
    source: "host-user",
    sourceWorkId: null,
    runId: null,
    evidence: "Clear",
    reason: "Done here",
    recordedAt: "2026-11-12T10:00:00Z",
  });
  assert.equal(settleFinishedTaskRequests(f.store), 1);
  assert.equal(f.store.get("chat-retained-request:task")?.pendingWorkerDelivery, undefined);
  assert.match(
    f.store.get("chat-retained-request:task")!.reason ?? "",
    /closed by the user: Done here/,
  );
});

test("a request with no workers stays with the conversation", async (t) => {
  const { settleFinishedTaskRequests } = await import("../src/chat/requests.ts");
  const f = fixture(t);
  f.store.set("chat-retained-request:task", {
    workId: "task",
    sessionId: "s",
    epoch: "e",
    threadId: "tot-chat:s",
    runId: "tot-run",
    retained: true,
    retention: "delegated",
    status: "pending",
    reason: null,
    revision: 0,
  });
  assert.equal(settleFinishedTaskRequests(f.store), 0);
  assert.equal(f.store.get("chat-retained-request:task")!.status, "pending");
});
