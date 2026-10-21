import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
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

const instant = Date.parse("2026-10-20T15:00:00Z");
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
    .prepare("SELECT value FROM settings WHERE key GLOB 'worker-wake:*'")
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
    f.store.db.prepare("SELECT count(*) AS n FROM settings WHERE key GLOB 'worker-wake:*'").get()
      ?.n,
    0,
  );
  assert.deepEqual(f.store.get("ordered-work"), plan);
  f.store.set("ordered-work", { version: 2, items: [] });
  f.store.set("stop:task", { requestedAt: new Date(instant).toISOString() });
  f.service.pump();
  assert.match(continuationGate(f.store, "task") ?? "", /Explicitly stopped/);
  assert.equal(
    f.store.db.prepare("SELECT count(*) AS n FROM settings WHERE key GLOB 'worker-wake:*'").get()
      ?.n,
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
    f.store.db.prepare("SELECT count(*) AS n FROM settings WHERE key GLOB 'worker-wake:*'").get()
      ?.n,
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
    f.store.db.prepare("SELECT count(*) AS n FROM settings WHERE key GLOB 'worker-wake:*'").get()
      ?.n,
    0,
  );
});

test("bounded retry backoff survives reopen and exposes a concrete terminal blocker", (t) => {
  const f = fixture(t);
  f.store.set("worker-wake:retry", { phase: "pending", workId: "task" });
  retryWake(f.store, "worker-wake:retry", new Error("Connection unavailable"), instant);
  assert.equal(
    f.store.get<{ nextAttemptAt: string }>("worker-wake:retry")?.nextAttemptAt,
    "2026-10-20T15:00:05.000Z",
  );
  for (let attempt = 1; attempt < 5; attempt++)
    retryWake(f.store, "worker-wake:retry", new Error("Connection unavailable"), instant);
  const reopened = new Store(f.directory);
  t.after(() => reopened.close());
  assert.deepEqual(reopened.get("worker-wake:retry"), f.store.get("worker-wake:retry"));
  assert.equal(reopened.get<{ phase: string }>("worker-wake:retry")?.phase, "retry-blocked");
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
    /already has an owner/,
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
    f.store.db.prepare("SELECT count(*) AS n FROM settings WHERE key GLOB 'worker-wake:*'").get()
      ?.n,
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
    f.store.db.prepare("SELECT count(*) AS n FROM settings WHERE key GLOB 'worker-wake:*'").get()
      ?.n,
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
    f.store.db.prepare("SELECT count(*) AS n FROM settings WHERE key GLOB 'worker-wake:*'").get()
      ?.n,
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
