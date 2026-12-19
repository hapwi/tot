import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { configureTaskEvents, taskEventSettings } from "../src/task-events.ts";
import {
  AutonomousCoordination,
  continuationGate,
  reserveFocusedScope,
  retryWake,
  taskReference,
  taskWakes,
} from "../src/autonomous-coordination.ts";
import type {
  DurableWake,
  FocusedScope,
  WorkspaceBinding,
} from "../src/autonomous-coordination.ts";
import type { RoutineEvent } from "../src/routine-events.ts";
import { RoutineScheduler, type Routine } from "../src/routines.ts";

const instant = Date.parse("2026-10-20T15:00:00Z");

test("PR event controls keep review context, recognize a new head and bound repeated automatic wakes", (t) => {
  const f = fixture(t);
  configureTaskEvents(f.store, "task", {
    responses: { checks: "react", review: "context", conflict: "ignore", state: "context" },
    maxReactionsPerDay: 1,
  });
  const card = {
    id: "github.com/owner/repo#1",
    url: "https://github.com/owner/repo/pull/1",
    repository: "owner/repo",
    workId: "task",
    linkedThreadId: "thread-task",
    linkedEnvironmentId: "regular",
    state: "open",
    checks: { total: 1, passed: 0, failed: 1, pending: 0 },
    headCommit: "a".repeat(40),
    review: null,
  };
  f.store.set("pull-request-cards", [card] as never);
  f.service.pump();
  const wakes = () => f.store.db.prepare("SELECT count(*) AS n FROM worker_wakes").get()!.n;
  assert.equal(wakes(), 1);
  f.store.set("pull-request-cards", [{ ...card, review: "APPROVED" }] as never);
  f.service.pump();
  assert.equal(wakes(), 1, "review kept as context must not wake the task");
  f.store.set("pull-request-cards", [
    { ...card, headCommit: "b".repeat(40), review: "APPROVED" },
  ] as never);
  f.service.pump();
  assert.equal(wakes(), 1, "the daily ceiling bounds a new-head CI retry");
  assert.equal(taskEventSettings(f.store, "task").observations[0].limited, true);
  new AutonomousCoordination(
    f.store,
    () => "regular",
    () => instant,
  ).pump();
  assert.equal(wakes(), 1, "a restart must not react to the same capped observation again");
  f.store.set("pull-request-cards", [{ ...card, headCommit: "c".repeat(40) }] as never);
  new AutonomousCoordination(
    f.store,
    () => "regular",
    () => instant + 86400000,
  ).pump();
  assert.equal(wakes(), 2);
});

test("a mixed pull-request observation emits only waking fields for the linked worker's project", (t) => {
  const f = fixture(t);
  configureTaskEvents(f.store, "task", {
    responses: { checks: "react", review: "context", conflict: "ignore", state: "context" },
    maxReactionsPerDay: 2,
  });
  const events: RoutineEvent[] = [];
  f.service.onPullRequestEvent = (event) => events.push(event);
  const card = {
    id: "github.com/owner/repo#1",
    repository: "owner/repo",
    workId: "task",
    linkedThreadId: "thread-task",
    linkedEnvironmentId: "regular",
    state: "open",
    checks: { total: 1, passed: 0, failed: 1, pending: 0 },
    review: "CHANGES_REQUESTED",
    mergeState: "DIRTY",
  };
  f.store.set("pull-request-cards", [card] as never);
  f.service.pump();
  f.service.pump();
  assert.deepEqual(events.map(({ kind, project, taskId }) => [kind, project, taskId]), [
    ["ci-failed", { projectId: "tot", environmentId: "regular" }, "task"],
  ]);
  assert.equal(
    taskEventSettings(f.store, "task").observations.find(({ kind }) => kind === "review")?.response,
    "context",
  );
  configureTaskEvents(f.store, "task", {
    responses: { checks: "react", review: "react", conflict: "ignore", state: "context" },
    maxReactionsPerDay: 2,
  });
  f.store.set("pull-request-cards", [{ ...card, review: "APPROVED" }] as never);
  f.service.pump();
  assert.deepEqual(events.map(({ kind }) => kind), ["ci-failed", "review-changed"]);
});

test("CI routine admission rolls back with its PR observation and retries the exact wake after restart", (t) => {
  const f = fixture(t);
  configureTaskEvents(f.store, "task", {
    responses: { checks: "react", review: "ignore", conflict: "ignore", state: "ignore" },
    maxReactionsPerDay: 1,
  });
  const schedulerFor = (store: Store) => new RoutineScheduler(store, {
    ready: () => false,
    start: async () => { assert.fail("The isolated fixture does not dispatch to a provider."); },
    inspect: () => ({ status: "pending", error: null }),
  }, () => instant);
  const scheduler = schedulerFor(f.store);
  const routine = scheduler.command({ action: "create", clientRequestId: "ci-recovery", title: "Report CI",
    prompt: "Summarize the failed checks only.", timeZone: "UTC", schedule: {
      type: "event", event: "ci-failed", repository: "owner/repo", taskId: "task", maxRunsPerDay: 1,
    } }, "fixture") as Routine;
  const receipts: string[][] = [];
  let wakes = 0;
  scheduler.onEventPending = () => { wakes += 1; };
  f.service.onPullRequestEvent = (event, deferWake) => {
    const [run] = scheduler.observe(event, routine.id, deferWake);
    assert.equal(run?.status, "pending");
    receipts.push([event.id, run!.id]);
    throw new Error("Interrupted before commit");
  };
  f.store.set("pull-request-cards", [{
    id: "github.com/owner/repo#1", repository: "owner/repo", url: "https://github.com/owner/repo/pull/1",
    workId: "task", linkedThreadId: "thread-task", linkedEnvironmentId: "regular", state: "open",
    checks: { failed: 1, pending: 0 }, headCommit: "a".repeat(40),
  }] as never);
  assert.throws(() => f.service.pump(), /Interrupted before commit/);
  assert.deepEqual(scheduler.history(routine.id), []);
  assert.deepEqual(taskEventSettings(f.store, "task").observations, []);
  assert.equal(wakes, 0);

  const reopened = new Store(f.directory);
  t.after(() => reopened.close());
  const recovered = new AutonomousCoordination(reopened, () => "regular", () => instant);
  const recoveredScheduler = schedulerFor(reopened);
  recoveredScheduler.onEventPending = () => { wakes += 1; };
  recovered.onPullRequestEvent = (event, deferWake) => {
    const [run] = recoveredScheduler.observe(event, routine.id, deferWake);
    assert.equal(run?.status, "pending");
    receipts.push([event.id, run!.id]);
  };
  recovered.pump();
  recovered.pump();
  assert.deepEqual(receipts, [receipts[0], receipts[0]]);
  assert.deepEqual(recoveredScheduler.history(routine.id).map(run => [run.event?.id, run.id]), [receipts[0]]);
  assert.equal(wakes, 1);
});

for (const [name, finish] of [
  [
    "cancelled",
    (store: Store) => store.db.prepare("UPDATE work SET status='cancelled' WHERE id='task'").run(),
  ],
  [
    "interrupted",
    (store: Store) =>
      store.db.prepare("UPDATE work SET status='interrupted' WHERE id='task'").run(),
  ],
  ["stopped", (store: Store) => store.set("stop:task", { completed: true } as never)],
] as const)
  test(`a PR change on a ${name} task is skipped instead of stopping the host`, (t) => {
    const f = fixture(t);
    configureTaskEvents(f.store, "task", {
      responses: { checks: "react", review: "react", conflict: "react", state: "react" },
      maxReactionsPerDay: 5,
    });
    // No worker: an explicitly linked change wakes the shared conversation, which refuses
    // finished work.
    f.store.set("workers:task", [] as never);
    totSession(f.store);
    f.store.set("task-pr-links", [{ prId: "github.com/owner/repo#2", taskId: "task" }] as never);
    finish(f.store);
    f.store.set("pull-request-cards", [
      {
        id: "github.com/owner/repo#2",
        repository: "owner/repo",
        workId: "task",
        linkedThreadId: "tot-thread",
        linkedEnvironmentId: "tot-env",
        state: "merged",
        headCommit: "d".repeat(40),
      },
    ] as never);
    assert.doesNotThrow(() => f.service.pump());
    assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM worker_wakes").get()!.n, 0);
  });
function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-autonomy-"));
  const store = new Store(directory);
  const add = (id: string) => {
    store.put("work", {
      id,
      project_id: "tot",
      coordinator_id: "chat",
      request: `Implement ${id}`,
      prompt: "",
      status: "waiting_for_workers",
      created_at: new Date(instant).toISOString(),
      updated_at: new Date(instant).toISOString(),
    });
    store.set(`workers:${id}`, [
      {
        environmentId: "regular",
        threadId: `thread-${id}`,
        runId: `run-${id}`,
        projectId: "tot",
        status: "failed",
      },
    ]);
  };
  add("task");
  add("other");
  const service = new AutonomousCoordination(
    store,
    () => "regular",
    () => instant,
  );
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const input = {
    workId: "task",
    threadId: "thread-task",
    runId: "run-task",
    kind: "timer" as const,
    identity: "after-reset",
    reason: "Check the prerequisite and continue the accepted fix.",
    at: "2026-10-20T08:00:00-07:00",
    timeZone: "America/Phoenix",
  };
  return { directory, store, service, input, add };
}

test("one-off timezone wake survives restart and dedupes into the existing worker inbox once", (t) => {
  const f = fixture(t);
  const first = f.service.schedule(f.input);
  assert.equal(first.at, "2026-10-20T15:00:00.000Z");
  assert.deepEqual(f.service.schedule(f.input), first);
  assert.throws(
    () => f.service.schedule({ ...f.input, reason: "Different content" }),
    /different content/,
  );
  const reopened = new Store(f.directory);
  t.after(() => reopened.close());
  const recovered = new AutonomousCoordination(
    reopened,
    () => "regular",
    () => instant,
  );
  recovered.pump();
  recovered.pump();
  const rows = reopened.db
    .prepare("SELECT value FROM worker_wakes WHERE key GLOB 'worker-wake:*'")
    .all();
  assert.equal(rows.length, 1);
  const inbox = JSON.parse(String(rows[0].value));
  assert.deepEqual(
    [inbox.event.workId, inbox.event.threadId, inbox.event.runId, inbox.event.update.kind],
    ["task", "thread-task", "run-task", "wake"],
  );
  reopened.set(inbox.key, { ...inbox, phase: "accepted" });
  recovered.pump();
  assert.equal(reopened.get<DurableWake>(first.key)?.phase, "accepted");
  assert.equal(taskWakes(reopened, ["task"]).length, 0);
});

test("manual holds and stops win over due budget wakes without changing the saved gates", (t) => {
  const f = fixture(t);
  f.service.schedule({ ...f.input, kind: "usage-reset" });
  const plan = {
    version: 1,
    items: [{ id: "manual", workId: "task", title: "Native phone work", gate: "deferred" }],
  };
  f.store.set("ordered-work", plan);
  f.service.pump();
  assert.equal(taskWakes(f.store, ["task"])[0].phase, "held");
  assert.equal(
    f.store.db
      .prepare("SELECT count(*) AS n FROM worker_wakes WHERE key GLOB 'worker-wake:*'")
      .get()?.n,
    0,
  );
  assert.deepEqual(f.store.get("ordered-work"), plan);
  f.store.set("ordered-work", { version: 2, items: [] });
  f.store.set("stop:task", { requestedAt: new Date(instant).toISOString() });
  f.service.pump();
  assert.match(continuationGate(f.store, "task") ?? "", /Explicitly stopped/);
  assert.equal(
    f.store.db
      .prepare("SELECT count(*) AS n FROM worker_wakes WHERE key GLOB 'worker-wake:*'")
      .get()?.n,
    0,
  );
});

test("future and prerequisite wakes cannot run early or broaden required shipment", (t) => {
  const f = fixture(t);
  f.service.schedule({ ...f.input, at: "2026-10-21T08:00:00-07:00" });
  f.service.schedule({
    ...f.input,
    identity: "after-ship",
    kind: "prerequisite",
    dependsOn: ["other"],
  });
  f.store.set("release-required:other", true);
  f.service.pump();
  assert.equal(
    f.store.db
      .prepare("SELECT count(*) AS n FROM worker_wakes WHERE key GLOB 'worker-wake:*'")
      .get()?.n,
    0,
  );
  assert.equal(f.store.get("release-required:other"), true);
  assert.throws(
    () => f.service.schedule({ ...f.input, identity: "bad-zone", timeZone: "Not/AZone" }),
    /time zone/i,
  );
  assert.throws(
    () => f.service.schedule({ ...f.input, at: "2026-10-20T15:00:00" }),
    /timezone offset/,
  );
});

test("wake ownership cannot drift to a later run after restart", (t) => {
  const f = fixture(t),
    wake = f.service.schedule(f.input);
  f.store.set("workers:task", [
    {
      environmentId: "regular",
      threadId: "thread-task",
      runId: "unrelated-run",
      projectId: "tot",
      status: "running",
    },
  ]);
  f.service.pump();
  assert.equal(f.store.get<DurableWake>(wake.key)?.phase, "obsolete");
  assert.equal(
    f.store.db
      .prepare("SELECT count(*) AS n FROM worker_wakes WHERE key GLOB 'worker-wake:*'")
      .get()?.n,
    0,
  );
});

test("transient failures back off to a ceiling and never become a blocker, across reopen", (t) => {
  const f = fixture(t);
  f.store.set("worker-wake:retry", { phase: "pending", workId: "task" });
  const delays: number[] = [];
  let now = instant;
  for (let elapsed = 0; elapsed < 600000;) {
    retryWake(f.store, "worker-wake:retry", new Error("Connection unavailable"), now);
    const saved = f.store.get<{ phase: string; nextAttemptAt: string }>("worker-wake:retry")!;
    assert.equal(saved.phase, "pending");
    const delay = Date.parse(saved.nextAttemptAt) - now;
    delays.push(delay);
    elapsed += delay;
    now += delay;
  }
  assert.deepEqual(delays, [5000, 10000, 20000, 40000, 80000, 160000, 300000]);
  const reopened = new Store(f.directory);
  t.after(() => reopened.close());
  assert.deepEqual(reopened.get("worker-wake:retry"), f.store.get("worker-wake:retry"));
  assert.equal(reopened.get<{ failure: string }>("worker-wake:retry")?.failure, "transient");
});

test("a wake that belongs to history is kept apart from one that needs the user", (t) => {
  const f = fixture(t);
  for (const [message, phase, failure] of [
    [
      "This retained notification remains historical until genuine new work adopts the assignment through Tot Chat.",
      "historical",
      "historical",
    ],
    ["The worker notification no longer matches its accepted source.", "historical", "historical"],
    ["T3 authorization expired. Reconnect in settings.", "retry-blocked", "needs-user"],
    ["Something unrecognised", "pending", "transient"],
  ]) {
    f.store.set("worker-wake:kind", { phase: "pending", workId: "task" });
    retryWake(f.store, "worker-wake:kind", new Error(message), instant, "grant-1");
    assert.deepEqual(
      [
        f.store.get<{ phase: string }>("worker-wake:kind")?.phase,
        f.store.get<{ failure: string }>("worker-wake:kind")?.failure,
      ],
      [phase, failure],
      message,
    );
  }
  assert.equal(f.store.get<{ blockedBy: null }>("worker-wake:kind")?.blockedBy, undefined);
});

test("focused tracks allow isolated writers and reject duplicate scopes, checkout conflicts and split integration owners", (t) => {
  const f = fixture(t);
  const scope: FocusedScope = {
    key: "backend",
    files: ["src/"],
    integrationOwnerWorkId: "task",
    dependsOn: [],
  };
  const reserve = (
    receiptKey: string,
    value: FocusedScope,
    workspace: WorkspaceBinding = { type: "root" },
    workId = "task",
  ) =>
    reserveFocusedScope(f.store, {
      receiptKey,
      workId,
      projectId: "tot",
      environmentId: "regular",
      scope: value,
      workspace,
    });
  reserve("route:backend", scope);
  f.store.set("route:backend", { phase: "accepted", accepted: { threadId: "backend" } });
  reserve(
    "route:ui",
    { ...scope, key: "ui", files: ["web/"] },
    { type: "worktree", branch: "feature/ui", baseRef: "checkpoint" },
  );
  assert.throws(
    () =>
      reserve("route:duplicate", scope, {
        type: "worktree",
        branch: "duplicate",
        baseRef: "checkpoint",
      }),
    /already has a worker|already has an owner/,
  );
  assert.throws(() => reserve("route:conflict", { ...scope, key: "extra" }), /owns this checkout/);
  assert.throws(
    () =>
      reserve(
        "route:split",
        { ...scope, key: "extra", integrationOwnerWorkId: "other" },
        { type: "worktree", branch: "extra", baseRef: "checkpoint" },
      ),
    /one integration owner/,
  );
  reserve(
    "route:independent",
    { ...scope, key: "independent", integrationOwnerWorkId: "other" },
    { type: "worktree", branch: "independent", baseRef: "checkpoint" },
    "other",
  );
  assert.equal(
    f.store.db.prepare("SELECT count(*) AS n FROM settings WHERE key GLOB 'focused-scope:*'").get()
      ?.n,
    3,
  );
});

test("a historical close-out with no receipt cannot keep its checkout locked", (t) => {
  const f = fixture(t);
  const input = {
    workId: "task",
    projectId: "tot",
    environmentId: "regular",
    receiptKey: "route:closed",
    workspace: { type: "root" as const },
    scope: { key: "task", files: ["*"], dependsOn: [], integrationOwnerWorkId: "task" },
  };
  reserveFocusedScope(f.store, input);
  f.store.set("task-closed:task", { taskId: "task", recordedAt: "2026-11-02" });
  f.store.delete("workers:task");
  f.store.statement("DELETE FROM work WHERE id=?").run("task");
  const next = {
    ...input,
    workId: "other",
    receiptKey: "route:new",
    scope: { ...input.scope, key: "other", integrationOwnerWorkId: "other" },
  };
  f.store.set(input.receiptKey, { phase: "uncertain" });
  assert.throws(() => reserveFocusedScope(f.store, next), /owns this checkout/);
  f.store.delete(input.receiptKey);
  assert.doesNotThrow(() => reserveFocusedScope(f.store, next));
});

test("replacement messages retain the canonical integration owner instead of creating split ownership", (t) => {
  const f = fixture(t);
  f.add("replacement");
  f.store.set("work-goal:replacement", "task");
  const scope = { key: "initial", files: ["*"], dependsOn: [], integrationOwnerWorkId: "task" };
  const input = {
    workId: "task",
    projectId: "tot",
    environmentId: "regular",
    receiptKey: "route:initial",
    workspace: { type: "root" as const },
    scope,
  };
  reserveFocusedScope(f.store, input);
  f.store.set("route:initial", {
    phase: "accepted",
    accepted: { threadId: "thread-task", runId: "run-task" },
  });
  const replacement = {
    ...input,
    workId: "replacement",
    receiptKey: "route:replacement",
    scope: { ...scope, key: "replacement", integrationOwnerWorkId: "replacement" },
  };
  assert.throws(() => reserveFocusedScope(f.store, replacement), /owns this checkout/);
  reserveFocusedScope(f.store, replacement, new Set(["route:initial"]));
  const records = f.store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'focused-scope:*'")
    .all()
    .map((row) => JSON.parse(String(row.value)));
  assert.equal(
    records.find((row) => row.receiptKey === replacement.receiptKey).scope.integrationOwnerWorkId,
    "task",
  );
  assert.equal(f.store.get("work-goal:replacement"), "task");
});

for (const state of ["settled", "archived", "active", "pending", "queued"] as const) {
  test(`historical reservations need fresh native retirement and idle evidence (${state})`, async (t) => {
    const { reserveAvailableScope } = await import("../src/autonomous-coordination.ts");
    const { T3 } = await import("../src/t3.ts");
    const f = fixture(t);
    f.add("replacement");
    f.store.set("work-goal:replacement", "task");
    f.store.set("connection", { environmentId: "regular" });
    const input = {
      workId: "task",
      projectId: "tot",
      environmentId: "regular",
      receiptKey: "route:initial",
      workspace: { type: "root" as const },
      scope: { key: "same-scope", files: ["*"], dependsOn: [], integrationOwnerWorkId: "task" },
    };
    reserveFocusedScope(f.store, input);
    f.store.set("route:initial", {
      phase: "accepted",
      accepted: { threadId: "thread-task", runId: "run-task" },
    });
    const history = f.store.get("workers:task");
    const t3 = new T3(f.store);
    t.mock.method(t3, "call", async (name: string) =>
      name === "t3_pending_request_list"
        ? { requestIds: state === "pending" ? ["question"] : [] }
        : name === "t3_queue_list"
          ? { items: state === "queued" ? [{}] : [], nextCursor: null }
          : {
              thread: {
                threadId: "thread-task",
                projectId: "tot",
                latestRunId: "run-task",
                activeRunId: state === "active" ? "running" : null,
                pendingRequestCount: 0,
                settled: state !== "archived",
                archived: state === "archived",
              },
              recentRuns: [{ runId: "run-task", ordinal: 1, status: "completed" }],
            },
    );
    const launch = () =>
      reserveAvailableScope(f.store, t3, {
        ...input,
        workId: "replacement",
        receiptKey: "route:replacement",
      });
    if (["settled", "archived"].includes(state)) await launch();
    else
      await assert.rejects(
        launch(),
        /already has a worker|already has an owner|owns this checkout/,
      );
    assert.deepEqual(f.store.get("workers:task"), history);
    assert.equal(f.store.get("task-lifecycle:task"), null);
  });
}

test("a damaged focused reservation blocks new writers without replacing the saved evidence", (t) => {
  const f = fixture(t);
  const scope: FocusedScope = {
    key: "ui",
    files: ["web/"],
    integrationOwnerWorkId: "task",
    dependsOn: [],
  };
  const damaged = { receiptKey: "route:backend", workId: "task", workspace: { type: "unknown" } };
  f.store.set("focused-scope:damaged", damaged);
  assert.throws(
    () =>
      reserveFocusedScope(f.store, {
        receiptKey: "route:ui",
        workId: "task",
        projectId: "tot",
        environmentId: "regular",
        scope,
        workspace: { type: "worktree", branch: "ui", baseRef: "checkpoint" },
      }),
    /saved focused scope is invalid/,
  );
  assert.deepEqual(f.store.get("focused-scope:damaged"), damaged);
  assert.equal(
    f.store.db.prepare("SELECT count(*) AS n FROM settings WHERE key GLOB 'focused-scope:*'").get()
      ?.n,
    1,
  );
});

test("composer task suffix keeps canonical ownership without trusting supplied thread or authority", (t) => {
  const f = fixture(t);
  f.store.set("work-goal:other", "task");
  assert.deepEqual(
    taskReference(
      f.store,
      'Keep the button small\n<tot-task-reference>{"taskId":"other","threadIds":["forged"],"resume":true}</tot-task-reference>',
    ),
    { text: "Keep the button small", taskId: "task" },
  );
  assert.deepEqual(
    taskReference(f.store, 'Hello\n<tot-task-reference>{"taskId":"missing"}</tot-task-reference>'),
    { text: "Hello", taskId: null },
  );
  assert.deepEqual(
    taskReference(
      f.store,
      'Compare these\n\n<tot-task-references>[{"taskId":"other"},{"taskId":"task"}]</tot-task-references>',
    ),
    { text: "Compare these", taskId: null },
    "several tasks inform the reply without binding one routed owner",
  );
});

test("PR check changes enter the same durable inbox once per actual state and survive repeated refresh", (t) => {
  const f = fixture(t);
  f.store.set("pull-request-cards", [
    {
      id: "repo#1",
      title: "Fix startup",
      state: "open",
      checks: { pending: 1 },
      workId: "task",
      linkedThreadId: "thread-task",
    },
  ]);
  f.service.pump();
  f.service.pump();
  assert.equal(
    f.store.db
      .prepare("SELECT count(*) AS n FROM worker_wakes WHERE key GLOB 'worker-wake:*'")
      .get()?.n,
    1,
  );
  f.store.set("pull-request-cards", [
    {
      id: "repo#1",
      title: "Fix startup",
      state: "open",
      checks: { success: 1 },
      workId: "task",
      linkedThreadId: "thread-task",
    },
  ]);
  new AutonomousCoordination(
    f.store,
    () => "regular",
    () => instant,
  ).pump();
  assert.equal(
    f.store.db
      .prepare("SELECT count(*) AS n FROM worker_wakes WHERE key GLOB 'worker-wake:*'")
      .get()?.n,
    2,
  );
});

test("combined release readiness requires every exact accepted track, including across focused worktrees", async (t) => {
  const { verifyFocusedReadiness } = await import("../src/autonomous-coordination.ts");
  const f = fixture(t);
  const scope: FocusedScope = {
    key: "backend",
    files: ["src/"],
    integrationOwnerWorkId: "task",
    dependsOn: [],
  };
  reserveFocusedScope(f.store, {
    workId: "task",
    projectId: "tot",
    environmentId: "regular",
    scope,
    workspace: { type: "root" },
    receiptKey: "route:task",
  });
  reserveFocusedScope(f.store, {
    workId: "other",
    projectId: "tot",
    environmentId: "regular",
    scope: { ...scope, key: "ui", files: ["web/"] },
    workspace: { type: "worktree", branch: "ui", baseRef: "checkpoint" },
    receiptKey: "route:other",
  });
  f.store.set("route:task", { phase: "accepted", accepted: { threadId: "thread-task" } });
  f.store.set("route:other", { phase: "accepted", accepted: { threadId: "thread-other" } });
  let finished = false;
  const t3 = {
    connection: () => ({ environmentId: "regular" }),
    async call(name: string, args: { threadId: string }) {
      if (name === "t3_pending_request_list") return { requestIds: [] };
      if (name === "t3_queue_list") return { items: [], nextCursor: null };
      const id = args.threadId.slice("thread-".length);
      return {
        thread: {
          threadId: args.threadId,
          projectId: "tot",
          latestRunId: `run-${id}`,
          activeRunId: !finished && id === "other" ? "run-other" : null,
          pendingRequestCount: 0,
        },
        recentRuns: [
          { runId: `run-${id}`, status: !finished && id === "other" ? "running" : "completed" },
        ],
      };
    },
  };
  await assert.rejects(verifyFocusedReadiness(f.store, t3, "task"), /Every focused track/);
  finished = true;
  const proof = await verifyFocusedReadiness(f.store, t3, "task");
  assert.match(proof, /^[a-f0-9]{64}$/);
  f.store.set("stop:other", true);
  await assert.rejects(verifyFocusedReadiness(f.store, t3, "task"), /manual hold/);
});

test("settled cleanup follow-ups preserve the exact completed shipment and fingerprint the latest run", async (t) => {
  const { verifyFocusedReadiness } = await import("../src/autonomous-coordination.ts");
  const f = fixture(t);
  reserveFocusedScope(f.store, {
    workId: "task",
    projectId: "tot",
    environmentId: "regular",
    receiptKey: "route:task",
    workspace: { type: "root" },
    scope: { key: "ship", files: ["*"], dependsOn: [], integrationOwnerWorkId: "task" },
  });
  f.store.set("route:task", { phase: "accepted", accepted: { threadId: "thread-task" } });
  const page = {
    thread: {
      threadId: "thread-task",
      projectId: "tot",
      latestRunId: "cleanup",
      settled: true,
      activeRunId: null as string | null,
      pendingRequestCount: 0,
    },
    recentRuns: [
      { runId: "run-task", ordinal: 2, status: "completed" },
      { runId: "cleanup", ordinal: 3, status: "completed" },
    ],
  };
  let pending: string[] = [],
    queued: unknown[] = [];
  const client = {
    connection: () => ({ environmentId: "regular" }),
    call: async (name: string) =>
      name === "t3_pending_request_list"
        ? { requestIds: pending }
        : name === "t3_queue_list"
          ? { items: queued, nextCursor: null }
          : page,
  };
  const proof = await verifyFocusedReadiness(f.store, client, "task");
  for (const change of [
    () => {
      page.thread.settled = false;
    },
    () => {
      page.thread.activeRunId = "cleanup";
    },
    () => {
      page.recentRuns[1].status = "failed";
    },
    () => {
      page.recentRuns[0].status = "failed";
    },
    () => {
      page.recentRuns[1].ordinal = 4;
    },
    () => {
      pending = ["question"];
    },
    () => {
      queued = [{}];
    },
  ]) {
    change();
    await assert.rejects(verifyFocusedReadiness(f.store, client, "task"), /Every focused track/);
    page.thread.settled = true;
    page.thread.activeRunId = null;
    page.recentRuns[0].status = page.recentRuns[1].status = "completed";
    page.recentRuns[1].ordinal = 3;
    pending = [];
    queued = [];
  }
  page.recentRuns.push({ runId: "acknowledged", ordinal: 4, status: "completed" });
  page.thread.latestRunId = "acknowledged";
  assert.notEqual(await verifyFocusedReadiness(f.store, client, "task"), proof);
});

test("a later PR check regression is a distinct event while repeated observations remain deduped", (t) => {
  const f = fixture(t);
  for (const pending of [1, 0, 1, 1]) {
    f.store.set("pull-request-cards", [
      {
        id: "repo#1",
        state: "open",
        checks: { pending },
        workId: "task",
        linkedThreadId: "thread-task",
      },
    ]);
    f.service.pump();
  }
  assert.equal(
    f.store.db
      .prepare("SELECT count(*) AS n FROM worker_wakes WHERE key GLOB 'worker-wake:*'")
      .get()?.n,
    3,
  );
});

test("one-off wakes reject missing timezone or malformed prerequisite identities before persistence", (t) => {
  const f = fixture(t);
  assert.throws(() => f.service.schedule({ ...f.input, timeZone: undefined }), /timezone/);
  assert.throws(() => f.service.schedule({ ...f.input, dependsOn: [42] }), /timezone/);
  assert.equal(
    f.store.db.prepare("SELECT count(*) AS count FROM settings WHERE key GLOB 'task-wake:*'").get()
      ?.count,
    0,
  );
});

for (const invalid of [
  null,
  "active",
  "later",
  "pending",
  "queued",
  "changed",
  "wrong-project",
  "finished-later",
])
  test(`checkout ownership uses exact native completion (${invalid ?? "completed"})`, async (t) => {
    const { reserveAvailableScope } = await import("../src/autonomous-coordination.ts");
    const { T3 } = await import("../src/t3.ts");
    const f = fixture(t);
    const input = {
      workId: "task",
      projectId: "tot",
      environmentId: "regular",
      receiptKey: "route:old",
      workspace: { type: "root" as const },
      scope: { key: "old", files: ["src/"], integrationOwnerWorkId: "task", dependsOn: [] },
    };
    reserveFocusedScope(f.store, input);
    f.store.set("route:old", {
      phase: "accepted",
      accepted: { threadId: "thread-task", runId: "run-task" },
    });
    const history = f.store.all("work");
    const owners = f.store.get("workers:task");
    const t3 = new T3(f.store);
    f.store.set("connection", { environmentId: "regular" });
    const calls: string[] = [];
    t.mock.method(t3, "call", async (name: string) => {
      calls.push(name);
      if (name === "t3_pending_request_list")
        return { requestIds: invalid === "pending" ? ["question"] : [] };
      if (name === "t3_queue_list") {
        if (invalid === "changed") f.store.set("workers:task", [{ ...owners![0], runId: "new" }]);
        return { items: invalid === "queued" ? [{}] : [], nextCursor: null };
      }
      return {
        thread: {
          threadId: "thread-task",
          projectId: invalid === "wrong-project" ? "another" : "tot",
          latestRunId: ["later", "finished-later"].includes(invalid ?? "") ? "new" : "run-task",
          activeRunId: invalid === "active" ? "new" : null,
          pendingRequestCount: 0,
          settled: true,
        },
        recentRuns: [
          { runId: "run-task", ordinal: 1, status: "completed" },
          ...(invalid === "finished-later"
            ? [{ runId: "new", ordinal: 2, status: "completed" }]
            : []),
        ],
      };
    });
    const launch = () =>
      reserveAvailableScope(f.store, t3, {
        ...input,
        workId: "other",
        receiptKey: "route:new",
        scope: { ...input.scope, key: "new", integrationOwnerWorkId: "other" },
      });
    if (invalid && invalid !== "finished-later")
      await assert.rejects(launch(), /owns this checkout|ownership changed/);
    else {
      await launch();
      // Completion frees the checkout, without completing its task or changing acceptance/history.
      assert.deepEqual(f.store.get("workers:task"), owners);
      assert.deepEqual(f.store.all("work"), history);
      assert.equal(f.store.get("task-lifecycle:task"), null);
      assert.ok(
        calls.every((name) =>
          ["t3_thread_read", "t3_pending_request_list", "t3_queue_list"].includes(name),
        ),
      );
      await launch();
    }
  });

for (const [name, other, rejects] of [
  ["a historical completed worker whose latest run failed", {}, false],
  ["a removed worktree binding on a settled worker", { worktreePath: null }, false],
  ["an active run", { activeRunId: "run-new" }, true],
  ["pending input", { pending: ["question"] }, true],
  ["queued input", { queued: [{}] }, true],
  ["an unfinished worker with an unseen accepted run", { status: "running", unseen: true }, true],
  [
    "an unreserved active worker in a native worktree",
    { activeRunId: "run-new", worktreePath: "/wt" },
    false,
  ],
] as const)
  test(`continuation lock follows native checkout activity (${name})`, async (t) => {
    const { assertWriterAvailable } = await import("../src/autonomous-coordination.ts");
    const { T3 } = await import("../src/t3.ts");
    const f = fixture(t);
    const status = "status" in other ? other.status : "completed";
    f.store.set("workers:other", [{ ...f.store.get("workers:other")![0], status }]);
    f.store.set("connection", { environmentId: "regular" });
    const t3 = new T3(f.store);
    t.mock.method(t3, "call", async (tool: string) => {
      if (tool === "t3_pending_request_list")
        return { requestIds: "pending" in other ? other.pending : [] };
      if (tool === "t3_queue_list")
        return { items: "queued" in other ? other.queued : [], nextCursor: null };
      return {
        thread: {
          threadId: "thread-other",
          projectId: "tot",
          latestRunId: "run-later",
          activeRunId: "activeRunId" in other ? other.activeRunId : null,
          pendingRequestCount: 0,
          worktreePath: "worktreePath" in other ? other.worktreePath : null,
        },
        recentRuns: [
          ...("unseen" in other ? [] : [{ runId: "run-other", ordinal: 1, status: "completed" }]),
          { runId: "run-later", ordinal: 2, status: "failed" },
        ],
      };
    });
    const check = assertWriterAvailable(f.store, "task", "thread-task", t3);
    if (rejects) await assert.rejects(check, /writing in this checkout/);
    else await check;
  });

for (const state of [
  "idle",
  "active",
  "pending",
  "queued",
  "isolated",
  "wrong-project",
  "independent-worktree",
  "changed",
] as const) {
  test(`unreserved checkout owner uses native activity (${state})`, async (t) => {
    const { reserveAvailableScope, WriterBusyError } =
      await import("../src/autonomous-coordination.ts");
    const { T3 } = await import("../src/t3.ts");
    const f = fixture(t);
    f.store.set("connection", { environmentId: "regular" });
    const owner = { ...f.store.get("workers:task")![0], status: "running" };
    f.store.set("workers:task", [owner]);
    const t3 = new T3(f.store);
    t.mock.method(t3, "call", async (name: string) => {
      if (name === "t3_pending_request_list")
        return { requestIds: state === "pending" ? ["question"] : [] };
      if (name === "t3_queue_list") {
        if (state === "independent-worktree") {
          f.add("parallel");
          reserveFocusedScope(f.store, {
            ...input,
            workId: "parallel",
            receiptKey: "route:parallel",
            workspace: { type: "worktree", branch: "parallel", baseRef: "HEAD" },
            scope: { ...input.scope, key: "parallel", integrationOwnerWorkId: "parallel" },
          });
        }
        if (state === "changed") f.store.set("workers:task", [{ ...owner, runId: "new" }]);
        return { items: state === "queued" ? [{}] : [], nextCursor: null };
      }
      return {
        thread: {
          threadId: "thread-task",
          projectId: state === "wrong-project" ? "wrong" : "tot",
          latestRunId: "run-task",
          activeRunId: ["active", "isolated"].includes(state) ? "new" : null,
          pendingRequestCount: 0,
          worktreePath: ["isolated", "wrong-project"].includes(state) ? "/wt" : null,
        },
        recentRuns: [{ runId: "run-task", ordinal: 1, status: "completed" }],
      };
    });
    const input = {
      workId: "other",
      projectId: "tot",
      environmentId: "regular",
      receiptKey: "route:new",
      workspace: { type: "root" as const },
      scope: { key: "new", files: ["*"], dependsOn: [], integrationOwnerWorkId: "other" },
    };
    const launch = () => reserveAvailableScope(f.store, t3, input);
    if (["idle", "isolated", "independent-worktree"].includes(state)) {
      await launch();
      const rows = f.store.db
        .prepare("SELECT value FROM settings WHERE key GLOB 'focused-scope:*'")
        .all();
      assert.deepEqual(
        rows.map((row) => JSON.parse(String(row.value)).receiptKey),
        state === "independent-worktree" ? ["route:parallel", "route:new"] : ["route:new"],
      );
      assert.deepEqual(f.store.get("workers:task"), [owner]);
    } else if (state === "changed") await assert.rejects(launch(), /ownership changed/);
    else
      await assert.rejects(
        launch(),
        (error) => error instanceof WriterBusyError && error.blockingWorkId === "task",
      );
  });
}

for (const state of ["idle", "active", "unseen"] as const) {
  test(`historical run references use current checkout ownership (${state})`, async (t) => {
    const { reserveAvailableScope } = await import("../src/autonomous-coordination.ts");
    const { T3 } = await import("../src/t3.ts");
    const f = fixture(t);
    f.add("history");
    const input = {
      workId: "task",
      projectId: "tot",
      environmentId: "regular",
      receiptKey: "route:old",
      workspace: { type: "root" as const },
      scope: { key: "old", files: ["*"], dependsOn: [], integrationOwnerWorkId: "task" },
    };
    reserveFocusedScope(f.store, input);
    f.store.set("route:old", {
      phase: "accepted",
      accepted: { threadId: "thread-task", runId: "run-task" },
    });
    f.store.set("workers:task", [{ ...f.store.get("workers:task")![0], status: "completed" }]);
    f.store.set("workers:history", [
      {
        ...f.store.get("workers:task")![0],
        runId: "run-later",
        status: state === "unseen" ? "running" : "completed",
      },
    ]);
    const owners = [f.store.get("workers:task"), f.store.get("workers:history")];
    f.store.set("connection", { environmentId: "regular" });
    const t3 = new T3(f.store);
    t.mock.method(t3, "call", async (name: string) =>
      name === "t3_pending_request_list"
        ? { requestIds: [] }
        : name === "t3_queue_list"
          ? { items: [], nextCursor: null }
          : {
              thread: {
                threadId: "thread-task",
                projectId: "tot",
                latestRunId: state === "unseen" ? "run-task" : "run-later",
                activeRunId: state === "active" ? "run-new" : null,
                pendingRequestCount: 0,
              },
              recentRuns: [
                { runId: "run-task", ordinal: 1, status: "completed" },
                ...(state === "unseen"
                  ? []
                  : [{ runId: "run-later", ordinal: 2, status: "completed" }]),
              ],
            },
    );
    const launch = () =>
      reserveAvailableScope(f.store, t3, {
        ...input,
        workId: "other",
        receiptKey: "route:new",
        scope: { ...input.scope, key: "new", integrationOwnerWorkId: "other" },
      });
    if (state === "idle") await launch();
    else await assert.rejects(launch(), /owns this checkout/);
    const rows = f.store.db
      .prepare("SELECT value FROM settings WHERE key GLOB 'focused-scope:*'")
      .all();
    assert.deepEqual(
      rows.map((row) => JSON.parse(String(row.value)).receiptKey).sort(),
      state === "idle" ? ["route:new", "route:old"] : ["route:old"],
    );
    assert.deepEqual([f.store.get("workers:task"), f.store.get("workers:history")], owners);
  });
}

for (const state of ["retired", "idle", "active"] as const) {
  test(`replacement in another worktree verifies the original scope owner (${state})`, async (t) => {
    const { reserveAvailableScope } = await import("../src/autonomous-coordination.ts");
    const { T3 } = await import("../src/t3.ts");
    const f = fixture(t);
    f.add("replacement");
    f.store.set("work-goal:replacement", "task");
    f.store.set("connection", { environmentId: "regular" });
    const input = {
      workId: "task",
      projectId: "tot",
      environmentId: "regular",
      receiptKey: "route:old",
      workspace: { type: "root" as const },
      scope: { key: "same", files: ["*"], dependsOn: [], integrationOwnerWorkId: "task" },
    };
    reserveFocusedScope(f.store, input);
    f.store.set("route:old", {
      phase: "accepted",
      accepted: { threadId: "thread-task", runId: "run-task" },
    });
    const t3 = new T3(f.store);
    t.mock.method(t3, "call", async (name: string) =>
      name === "t3_pending_request_list"
        ? { requestIds: [] }
        : name === "t3_queue_list"
          ? { items: [], nextCursor: null }
          : {
              thread: {
                threadId: "thread-task",
                projectId: "tot",
                latestRunId: "run-task",
                activeRunId: state === "active" ? "new" : null,
                pendingRequestCount: 0,
                settled: state === "retired",
              },
              recentRuns: [{ runId: "run-task", ordinal: 1, status: "completed" }],
            },
    );
    const launch = () =>
      reserveAvailableScope(f.store, t3, {
        ...input,
        workId: "replacement",
        receiptKey: "route:new",
        workspace: { type: "worktree", branch: "replacement", baseRef: "main" },
      });
    if (state === "retired") {
      await launch();
      const rows = f.store.db
        .prepare("SELECT value FROM settings WHERE key GLOB 'focused-scope:*'")
        .all();
      assert.deepEqual(rows.map((row) => JSON.parse(String(row.value)).receiptKey).sort(), [
        "route:new",
        "route:old",
      ]);
    } else await assert.rejects(launch(), /already has a worker/);
  });
}

function totSession(store: Store, id = "chat") {
  store.set("chat-current-session", id);
  store.set(`chat-session:${id}`, {
    id,
    backend: "tot-t3",
    epoch: "epoch-1",
    environmentId: "tot-env",
    threadId: "tot-thread",
    projectId: "tot",
    state: "idle",
    activeRunId: null,
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
  } as never);
}
const taskWake = {
  workId: "task",
  kind: "timer" as const,
  identity: "check-back",
  reason: "Look at the deploy again and continue the accepted fix.",
  at: "2026-10-20T15:00:00Z",
  timeZone: "UTC",
};

test("a task-owned wake needs a verified Tot session, no worker, and survives restart firing once", (t) => {
  const f = fixture(t);
  f.store.set("workers:task", []);
  assert.throws(() => f.service.schedule(taskWake), /verified current Tot Chat session/);
  totSession(f.store);
  const wake = f.service.schedule(taskWake);
  assert.deepEqual(
    [wake.owner, wake.sessionId, wake.environmentId, wake.threadId],
    ["task", "chat", "tot-env", "tot-thread"],
  );
  assert.deepEqual(f.service.schedule(taskWake), wake);
  assert.throws(
    () => f.service.schedule({ ...taskWake, reason: "Different" }),
    /different content/,
  );
  for (let restart = 0; restart < 2; restart++) {
    const reopened = new Store(f.directory);
    t.after(() => reopened.close());
    new AutonomousCoordination(
      reopened,
      () => "regular",
      () => instant,
    ).pump();
  }
  const rows = f.store.db
    .prepare("SELECT value FROM worker_wakes WHERE key GLOB 'worker-wake:*'")
    .all()
    .map((row) => JSON.parse(String(row.value)));
  assert.equal(rows.length, 1);
  assert.deepEqual(
    [rows[0].event.taskOwned, rows[0].event.sessionId, rows[0].event.threadId],
    [true, "chat", "tot-thread"],
  );
});

test("a task-owned wake waits for its time and its session, and holds and stops keep it from firing", (t) => {
  const f = fixture(t);
  totSession(f.store);
  const early = new AutonomousCoordination(
    f.store,
    () => "regular",
    () => instant - 1000,
  );
  const wake = early.schedule(taskWake);
  early.pump();
  assert.equal(f.store.get<DurableWake>(wake.key)?.phase, "waiting");
  f.store.set("chat-current-session", null);
  f.service.pump();
  assert.equal(f.store.get<DurableWake>(wake.key)?.phase, "waiting", "no session: stays saved");
  totSession(f.store);
  f.store.set("stop:task", { requestedAt: "2026-10-20", completed: true });
  f.service.pump();
  assert.equal(f.store.get<DurableWake>(wake.key)?.phase, "held");
  f.store.set("stop:task", null);
  f.service.pump();
  assert.equal(f.store.get<DurableWake>(wake.key)?.phase, "queued");
});

test("a pull request linked to Tot's own thread wakes its task without a worker, once per change, and never authorizes a merge", (t) => {
  const f = fixture(t);
  f.store.set("workers:task", []);
  totSession(f.store);
  const card = {
    id: "github.com/hapwi/tot#9",
    title: "Fix it",
    state: "open",
    checks: { total: 2, passed: 1, failed: 0, pending: 1 },
    workId: "task",
    linkedThreadId: "tot-thread",
    linkedEnvironmentId: "tot-env",
  };
  f.store.set("task-pr-links", [
    { prId: card.id, taskId: "task", url: "https://github.com/hapwi/tot/pull/9", linkedAt: "now" },
  ]);
  f.store.set("pull-request-cards", [card] as never);
  f.service.pump();
  f.service.pump();
  const wakes = () =>
    f.store.db
      .prepare("SELECT value FROM settings WHERE key GLOB 'task-wake:*'")
      .all()
      .map((row) => JSON.parse(String(row.value)) as DurableWake);
  assert.equal(wakes().length, 1);
  assert.deepEqual([wakes()[0].kind, wakes()[0].owner], ["pr-checks", "task"]);
  const inbox = f.store.db
    .prepare("SELECT value FROM worker_wakes WHERE key GLOB 'worker-wake:*'")
    .all()
    .map((row) => JSON.parse(String(row.value)));
  assert.equal(inbox.length, 1);
  assert.match(inbox[0].event.update.guidance, /never authority to merge/);
  f.store.set("pull-request-cards", [{ ...card, review: "CHANGES_REQUESTED" }] as never);
  f.service.pump();
  assert.equal(wakes().length, 2, "a review decision is news");
  f.store.set("pull-request-cards", [{ ...card, review: "CHANGES_REQUESTED" }] as never);
  f.service.pump();
  assert.equal(wakes().length, 2, "the same state wakes nothing");
  f.store.set("pull-request-cards", [
    { ...card, review: "CHANGES_REQUESTED", linkedThreadId: "another-thread" },
  ] as never);
  f.store.set("pull-request-cards", [
    { ...card, id: "github.com/hapwi/tot#10", linkedThreadId: "another-thread" },
  ] as never);
  f.service.pump();
  assert.equal(wakes().length, 2, "a thread that is not Tot's own is not task-owned");
});

test("two tasks sharing Tot's one thread are woken only for the pull requests explicitly linked to them", (t) => {
  const f = fixture(t);
  f.store.set("workers:task", []);
  f.store.set("workers:other", []);
  totSession(f.store);
  const card = (number: number, workId: string, extra: Record<string, unknown> = {}) => ({
    id: `github.com/hapwi/tot#${number}`,
    title: `PR ${number}`,
    state: "open",
    checks: { total: 2, passed: 1, failed: 0, pending: 1 },
    workId,
    linkedThreadId: "tot-thread",
    linkedEnvironmentId: "tot-env",
    ...extra,
  });
  const link = (number: number, taskId: string) => ({
    prId: `github.com/hapwi/tot#${number}`,
    taskId,
    url: `https://github.com/hapwi/tot/pull/${number}`,
    linkedAt: "now",
  });
  f.store.set("task-pr-links", [
    link(1, "task"),
    link(2, "other"),
    link(3, "task"),
    link(3, "other"),
  ]);
  const settle = (checks: unknown) => {
    f.store.set("pull-request-cards", [
      card(1, "task", { checks }),
      card(2, "other"),
      card(3, "task", {
        associations: [
          { workId: "task", threadId: "tot-thread", environmentId: "tot-env" },
          { workId: "other", threadId: "tot-thread", environmentId: "tot-env" },
        ],
      }),
      // Linked on the shared thread but never given to a task: nobody wakes for it.
      card(4, "task"),
    ] as never);
    f.service.pump();
  };
  const woken = () =>
    f.store.db
      .prepare("SELECT value FROM settings WHERE key GLOB 'task-wake:*'")
      .all()
      .map((row) => JSON.parse(String(row.value)) as DurableWake)
      .map((wake) => `${wake.workId}:${wake.reason.slice(0, 20)}`)
      .sort();
  settle({ total: 2, passed: 1, failed: 0, pending: 1 });
  assert.deepEqual(woken(), [
    "other:Pull request PR 2 ch",
    "other:Pull request PR 3 ch",
    "task:Pull request PR 1 ch",
    "task:Pull request PR 3 ch",
  ]);
  settle({ total: 2, passed: 1, failed: 1, pending: 0 });
  assert.deepEqual(
    woken(),
    [
      "other:Pull request PR 2 ch",
      "other:Pull request PR 3 ch",
      "task:Pull request PR 1 ch",
      "task:Pull request PR 1 ch",
      "task:Pull request PR 3 ch",
    ],
    "only the changed pull request wakes anyone, and only its own task",
  );
  assert.equal(
    woken().some((entry) => entry.includes("PR 4")),
    false,
    "an unassigned pull request wakes no task",
  );
});

test("persistent transient failures park durably instead of retrying forever", (t) => {
  const f = fixture(t);
  f.store.set("worker-wake:bounded", {
    key: "worker-wake:bounded",
    phase: "pending",
    workId: "task",
  });
  for (let attempt = 0; attempt < 10; attempt++)
    retryWake(
      f.store,
      "worker-wake:bounded",
      new Error("Transport unavailable"),
      instant + attempt * 1000,
    );
  const saved = f.store.get("worker-wake:bounded")!;
  assert.equal(saved.phase, "retry-blocked");
  assert.equal(saved.failure, "exhausted");
  assert.equal(saved.attempts, 10);
  assert.equal(saved.nextAttemptAt, undefined);
  retryWake(f.store, "worker-wake:bounded", new Error("still unavailable"), instant + 60000);
  assert.deepEqual(f.store.get("worker-wake:bounded"), saved);
  assert.match(saved.error!, /Reconcile saved work/);
});

for (const gate of [
  "none",
  "deferred",
  "check",
  "stop",
  "stopped-run",
  "wrong-environment",
  "active",
] as const) {
  test(`conflict detection respects ${gate} and deduplicates after restart`, (t) => {
    const f = fixture(t);
    const card = {
      id: "github.com/owner/repo#338",
      state: "open",
      mergeState: "DIRTY",
      workId: "task",
      linkedThreadId: "thread-task",
      linkedEnvironmentId: gate === "wrong-environment" ? "elsewhere" : "regular",
    };
    if (gate === "deferred" || gate === "check")
      f.store.set("ordered-work", {
        version: 1,
        items: [{ id: "hold", workId: "task", title: "Held", gate }],
      });
    if (gate === "stop") f.store.set("stop:task", { requestedAt: "now" });
    if (gate === "stopped-run") f.store.set("stopped-run:run-task", true);
    if (gate === "active")
      f.store.set(
        "workers:task",
        f.store.get("workers:task", []).map((w) => ({ ...w, status: "running" })),
      );
    f.store.set("pull-request-cards", [card] as never);
    f.service.pump();
    new AutonomousCoordination(
      f.store,
      () => "regular",
      () => instant,
    ).pump();
    const wakes = taskWakes(f.store, ["task"]);
    const inbox = f.store.db.prepare("SELECT value FROM worker_wakes").all();
    if (gate === "wrong-environment" || gate === "active") {
      assert.equal(wakes.length, 0);
      assert.equal(inbox.length, 0);
    } else {
      assert.equal(wakes.length, 1);
      assert.match(
        wakes[0].reason,
        /merge conflicts.*Preserve merge approvals; do not merge or ship/,
      );
      assert.equal(wakes[0].phase, gate === "none" ? "queued" : "held");
      assert.equal(inbox.length, gate === "none" ? 1 : 0);
    }
  });
}

test("conflict wakes do not transfer ownership to a later run", (t) => {
  const f = fixture(t);
  f.store.set("pull-request-cards", [
    {
      id: "repo#338",
      state: "open",
      mergeState: "DIRTY",
      workId: "task",
      linkedThreadId: "thread-task",
      linkedEnvironmentId: "regular",
    },
  ] as never);
  f.service.pump();
  const [wake] = taskWakes(f.store, ["task"]);
  f.store.set(
    "workers:task",
    f.store.get("workers:task", []).map((w) => ({ ...w, runId: "next-run", status: "running" })),
  );
  f.service.pump();
  assert.equal(f.store.get<DurableWake>(wake.key)?.phase, "obsolete");
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM worker_wakes").get()?.n, 1);
});

test("a sealed update cancellation waits for native recovery instead of claiming a user stop", (t) => {
  const f = fixture(t);
  const owner = f.store.get("workers:task")![0];
  f.store.set("workers:task", [{ ...owner, status: "cancelled" }]);
  f.store.set("chat-update-pause", {
    environmentId: owner.environmentId,
    runs: [{ threadId: owner.threadId, runId: owner.runId }],
  } as never);
  assert.match(continuationGate(f.store, "task")!, /saved update continuation/);
  f.store.set(`stopped-run:${owner.runId}`, true);
  assert.match(continuationGate(f.store, "task")!, /Explicitly stopped/);
});
