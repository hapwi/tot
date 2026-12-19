import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import { CoordinatorBase } from "../src/provider/coordinator-base.ts";
import { dismissProjectWorker } from "../src/chat/project-worker-control.ts";
import { bindActingFor } from "../src/acting-for.ts";
import {
  cleanupManagedWorktree,
  cleanupManagedRemoteBranch,
  workerDeleteCleanupKey,
} from "../src/managed-worktree-cleanup.ts";
import {
  MergedWorktreeCleanup,
  inspectCheckout,
  recheckAfterMs,
} from "../src/merged-worktree-cleanup.ts";

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-managed-closeout-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.set("chat-t3-runtime", { environmentId: "owned" } as never);
  store.set("connection", { owner: "tot", environmentId: "owned" } as never);
  store.put("work", {
    id: "implementation",
    project_id: "project",
    coordinator_id: "chat",
    request: "Implement the change",
    prompt: "",
    status: "completed",
    created_at: "2026-10-30",
    updated_at: "2026-10-30",
  });
  store.set("workers:implementation", [
    {
      environmentId: "owned",
      projectId: "project",
      threadId: "thread",
      runId: "run",
      status: "completed",
    },
  ]);
  const target = {
    projectId: "project",
    path: "/managed/feature",
    branch: "feature",
    expectedHead: "a".repeat(40),
    deliveredCommit: "b".repeat(40),
    threadIds: ["thread"],
  };
  const result: { entries: Array<{ path: string; outcome: string; reason: string; bytes?: number; ownedRemoteRepository?: string }> } = {
    entries: [
      {
        path: target.path,
        outcome: "removed",
        reason: "Delivered checkout closed out",
        ownedRemoteRepository: "fixture/repo",
      },
    ],
  };
  const calls: unknown[] = [];
  let supported = true;
  t.mock.method(T3ChatClient.prototype, "descriptor", async () => ({
    capabilities: { totManagedWorktreeProvenance: supported, totManagedWorktreeDiscard: supported },
  }));
  t.mock.method(T3ChatClient.prototype, "request", async (...args: unknown[]) => {
    calls.push(args);
    return result;
  });
  return {
    dir,
    store,
    target,
    result,
    calls,
    unsupported: () => {
      supported = false;
    },
  };
}

test("automatic cleanup finds a settled project-bot child from a direct message and honors Keep", async (t) => {
  const f = fixture(t);
  f.store.set("workers:implementation", []);
  bindActingFor(f.store, {
    originId: "direct-project-message",
    route: "child",
    environmentId: "owned",
    projectId: f.target.projectId,
    threadId: f.target.threadIds[0]!,
    taskId: "native-assignment",
    dispatch: "project-bot-delegate:native-assignment",
  });
  const thread = {
    id: f.target.threadIds[0]!,
    projectId: f.target.projectId,
    branch: f.target.branch,
    worktreePath: f.target.path,
    status: "completed",
    lineage: { parentThreadId: "tot-project-bot:project" },
    settledAt: null as string | null,
  };
  const rpc = {
    shellSnapshot: async () => ({
      threads: [thread],
      archivedThreads: [],
      projects: [{ id: f.target.projectId, workspaceRoot: "/repo" }],
    }),
  };
  const create = () =>
    new MergedWorktreeCleanup(
      f.store,
      rpc as never,
      () => {},
      async () => f.target,
      async () => {},
    );
  await create().reconcile();
  assert.equal(f.calls.length, 0, "a worker result is not a settlement");
  thread.settledAt = new Date().toISOString();
  f.store.set("project-worktree-cleanup:retained-test", { status: "kept", target: f.target });
  await assert.rejects(cleanupManagedWorktree(f.store, f.target), /decision must be honored/);
  f.store.set("project-worktree-cleanup:retained-test", { status: "removed", target: f.target });
  await create().reconcile();
  assert.equal(f.calls.length, 1, "the native verifier receives the exact delivered checkout");
  assert.deepEqual((f.calls[0] as unknown[])[1], { worktree: f.target });
});

test("automatic remote closeout retries after restart without repeating successful local removal", async (t) => {
  const f = fixture(t);
  f.result.entries[0]!.reason =
    "Delivered checkout closed out; main checkout left as is (main checkout is on another branch).";
  f.store.set("managed-closeout-pending", [{ environmentId: "owned", target: f.target }]);
  const rpc = { shellSnapshot: async () => ({ threads: [], archivedThreads: [], projects: [] }) };
  let attempts = 0;
  const remove = async (target: typeof f.target) => {
    assert.deepEqual(target, f.target);
    if (++attempts === 1) throw new Error("GitHub unavailable");
    return { status: "absent" };
  };
  const create = () =>
    new MergedWorktreeCleanup(f.store, rpc as never, () => {}, inspectCheckout, remove);
  await create().reconcile();
  assert.equal(f.calls.length, 1);
  assert.match(
    f.store.get<{ reason: string }>("managed-closeout-worker-status:owned:thread")!.reason,
    /remote branch retained: GitHub unavailable/,
  );
  assert.equal(f.store.get<any[]>("managed-closeout-pending")?.length, 1);
  await create().reconcile();
  assert.equal(attempts, 1, "failed network calls have a bounded retry");
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 300_001);
  await create().reconcile();
  assert.equal(attempts, 2);
  assert.equal(f.calls.length, 1, "local cleanup was already confirmed");
  assert.deepEqual(f.store.get("managed-closeout-pending"), []);
  const final = f.store.get<{ reason: string }>("managed-closeout-worker-status:owned:thread")!;
  assert.match(final.reason, /main checkout left as is/);
  assert.match(final.reason, /No remote branch exists/);
  assert.doesNotMatch(final.reason, /main synchronized/);
});

test("remote closeout rechecks native bindings and holds before deleting", async (t) => {
  const f = fixture(t);
  const snapshot = {
    threads: [] as any[],
    archivedThreads: [] as any[],
    projects: [{ id: "project", workspaceRoot: "/repo" }],
  };
  const rpc = { shellSnapshot: async () => snapshot };
  let removed = 0;
  const remove = async (
    _root: string,
    _branch: string,
    _head: string,
    assertCurrent: () => void,
  ) => {
    assertCurrent();
    removed++;
    return {
      status: "removed",
      branch: "feature",
      expectedHead: f.target.expectedHead,
      repository: "fixture/repo",
    };
  };
  snapshot.archivedThreads.push({ projectId: "project", branch: "feature" });
  await assert.rejects(
    cleanupManagedRemoteBranch(f.store, rpc as never, f.target, undefined, remove),
    /native thread still uses/,
  );
  snapshot.archivedThreads = [];
  await cleanupManagedRemoteBranch(f.store, rpc as never, f.target, undefined, remove);
  assert.equal(removed, 1);
  f.store.set("stop:implementation", true as never);
  await assert.rejects(
    cleanupManagedRemoteBranch(f.store, rpc as never, f.target, undefined, remove),
    /Explicitly stopped/,
  );
  assert.equal(removed, 1);
});

test("managed cleanup never calls an older backend's global sweep", async (t) => {
  const f = fixture(t);
  f.unsupported();
  await assert.rejects(cleanupManagedWorktree(f.store, f.target), /No removal was attempted/);
  assert.deepEqual(f.calls, []);
});

test("managed cleanup sends one exact native target, without raw removal or a global sweep", async (t) => {
  const f = fixture(t);
  assert.deepEqual(await cleanupManagedWorktree(f.store, f.target), f.result);
  assert.deepEqual(f.calls, [
    ["server.runStorageCleanup", { worktree: f.target }, { mutation: true, timeoutMs: 300000 }],
  ]);
});

test("managed cleanup preserves an explicitly stopped owner", async (t) => {
  const f = fixture(t);
  const work = {
    id: "work",
    project_id: "project",
    coordinator_id: "chat",
    request: "Delivered work",
    prompt: "",
    status: "completed",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  f.store.put("work", work as never);
  f.store.set(`workers:${work.id}`, [
    { environmentId: "owned", projectId: f.target.projectId, threadId: "thread", runId: "run" },
  ] as never);
  f.store.set(`stop:${work.id}`, true as never);
  await assert.rejects(cleanupManagedWorktree(f.store, f.target), /Explicitly stopped/);
  assert.deepEqual(f.calls, []);
});

test("routine cleanup retains scope across a follow-up without repeating exact approval words", async (t) => {
  const f = fixture(t);
  const work = { id: "user", run_id: "run", request: "Are you sure?" };
  f.store.set("provider-input:input", { workId: work.id } as never);
  let verified = 0;
  const context = {
    store: f.store,
    session: () => ({ activeInputId: "input" }),
    work: () => work,
    worker: { connection: () => ({ owner: "tot", environmentId: "owned" }) },
    source: () => ({
      assertCurrent() {},
      verify: async () => {
        verified++;
      },
    }),
  };
  const invoke = (evidence: string) =>
    CoordinatorBase.prototype.tool.call(context as never, "session", "tot_cleanup", {
      target: f.target,
      evidence,
    });
  assert.deepEqual(await invoke("Remove the clean, merged worktrees from this project."), f.result);
  assert.equal(verified, 1);
  assert.equal(f.calls.length, 1);
  f.store.set("work-kind:user", "provider-control");
  f.store.set("stop:implementation", { completed: true } as never);
  await assert.rejects(invoke(work.request), /Explicitly stopped/);
  assert.equal(f.calls.length, 1);
});

test("routine cleanup refuses an unrecorded owner", async (t) => {
  const f = fixture(t);
  await assert.rejects(
    cleanupManagedWorktree(f.store, { ...f.target, threadIds: ["unknown"] }),
    /owner is unknown/,
  );
  assert.equal(f.calls.length, 0);
});

test("cleanup follows current handoff delivery instead of its initial report copy", async (t) => {
  const f = fixture(t);
  const key = "worker-wake:report-handoff";
  f.store.set("worker-report:handoff", {
    key,
    phase: "pending",
    event: { workId: "implementation", update: { kind: "worker-handoff" } },
  });
  f.store.set(key, { phase: "retry-blocked" } as never);
  await assert.rejects(cleanupManagedWorktree(f.store, f.target), /unresolved result delivery/);
  f.store.set(key, { phase: "delivered" } as never);
  assert.deepEqual(await cleanupManagedWorktree(f.store, f.target), f.result);
  // Settled wakes are deleted after a week; the stale "pending" report copy no longer blocks.
  f.store.delete(key);
  assert.deepEqual(await cleanupManagedWorktree(f.store, f.target), f.result);
});

for (const scenario of [
  "merged",
  "open",
  "open-stack",
  "unknown-link",
  "linked-open",
  "no-own-pr",
  "idle",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
  "failed-stopped",
  "failed-held",
  "running",
  "held",
  "external",
  "changed-head",
  "private-files",
  "shared-unknown",
] as const) {
  test(`automatic merged worktree closeout (${scenario})`, async (t) => {
    const f = fixture(t);
    const card = {
      id: "pr",
      workId: "implementation",
      host: "github.com",
      repository: "fixture/repo",
      number: 1,
      url: "https://github.com/fixture/repo/pull/1",
      state: scenario === "open" ? "open" : "merged",
      headBranch: "feature",
      headCommit: f.target.expectedHead,
      mergeCommit: f.target.deliveredCommit,
      source: "github_live",
      checkedAt: new Date().toISOString(),
    };
    f.store.set("pull-request-cards", [card] as never);
    if (scenario === "no-own-pr") f.store.set("pull-request-cards", []);
    if (scenario === "held")
      f.store.set("ordered-work", {
        version: 1,
        items: [{ workId: "implementation", gate: "check" }],
      } as never);
    if (scenario === "failed-stopped") f.store.set("stop:implementation", true as never);
    if (scenario === "failed-held")
      f.store.set("ordered-work", {
        version: 1,
        items: [{ workId: "implementation", gate: "check" }],
      } as never);
    if (scenario === "external")
      f.store.set("connection", { owner: "external", environmentId: "owned" } as never);
    const thread = {
      id: "thread",
      projectId: "project",
      branch: "feature",
      worktreePath: f.target.path,
      status: scenario.startsWith("failed-")
        ? "failed"
        : ["idle", "failed", "interrupted", "cancelled", "rolled_back", "running"].includes(
              scenario,
            )
          ? scenario
          : "completed",
      activeRunId: null,
      pendingRuntimeRequest: null,
      pendingBackgroundTasks: [],
    };
    const waiting = ["open-stack", "unknown-link", "linked-open"].includes(scenario);
    const links = waiting ? [{
      source: "agent",
      snapshot: scenario === "unknown-link" ? null : { state: scenario === "linked-open" ? "open" : "merged" },
      stack: scenario === "open-stack" ? { layers: [{ state: "open" }] } : null,
    }] : [];
    Object.assign(thread, { pullRequests: links });
    const threads =
      scenario === "shared-unknown" ? [thread, { ...thread, id: "unknown" }] : [thread];
    const rpc = {
      shellSnapshot: async () => ({
        threads,
        archivedThreads: [],
        projects: [{ id: "project", workspaceRoot: "/repo" }],
      }),
    };
    const inspect = async () => ({
      expectedHead: f.target.expectedHead,
      deliveredCommit: f.target.deliveredCommit,
    });
    if (scenario === "private-files" || scenario === "changed-head" || scenario === "open")
      f.result.entries[0] = { path: f.target.path, outcome: "kept", reason: scenario } as never;
    const service = new MergedWorktreeCleanup(
      f.store,
      rpc as never,
      () => {},
      inspect,
      async () => {},
    );
    await Promise.all([service.reconcile(), service.reconcile()]);
    const shouldCall = ["merged", "no-own-pr", "open", "changed-head", "private-files"].includes(
      scenario,
    );
    assert.equal(f.calls.length, shouldCall ? 1 : 0);
    const restarted = new MergedWorktreeCleanup(
      f.store,
      rpc as never,
      () => {},
      inspect,
      async () => {},
    );
    await restarted.reconcile();
    assert.equal(f.calls.length, shouldCall ? 1 : 0);
    if (waiting) {
      links[0]!.snapshot = { state: "merged" };
      links[0]!.stack = null;
      await restarted.reconcile();
      assert.equal(f.calls.length, 1);
    }
    if (shouldCall)
      assert.deepEqual(f.calls[0], [
        "server.runStorageCleanup",
        { worktree: f.target },
        { mutation: true, timeoutMs: 300000 },
      ]);
  });
}

test("advancing main does not bypass the bounded retry for unchanged blocked worktrees", async (t) => {
  const f = fixture(t);
  f.result.entries[0] = { path: f.target.path, outcome: "kept", reason: "unique files" } as never;
  const thread = {
    id: "thread",
    projectId: "project",
    branch: "feature",
    worktreePath: f.target.path,
    status: "completed",
    activeRunId: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
  };
  let delivery = f.target.deliveredCommit;
  const service = new MergedWorktreeCleanup(
    f.store,
    {
      shellSnapshot: async () => ({
        threads: [thread],
        archivedThreads: [],
        projects: [{ id: "project", workspaceRoot: "/repo" }],
      }),
    } as never,
    () => {},
    async () => ({ expectedHead: f.target.expectedHead, deliveredCommit: delivery }),
  );
  await service.reconcile();
  delivery = "c".repeat(40);
  await service.reconcile();
  assert.equal(f.calls.length, 1);
});

test("a checkout kept again for the same reason is rechecked less often, up to an hour", async (t) => {
  const f = fixture(t);
  f.result.entries[0] = {
    path: f.target.path,
    outcome: "kept",
    reason: "Has uncommitted changes (3 files)",
  } as never;
  const thread = {
    id: "thread",
    projectId: "project",
    branch: "feature",
    worktreePath: f.target.path,
    status: "completed",
    activeRunId: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
  };
  let inspections = 0;
  const service = new MergedWorktreeCleanup(
    f.store,
    {
      shellSnapshot: async () => ({
        threads: [thread],
        archivedThreads: [],
        projects: [{ id: "project", workspaceRoot: "/repo" }],
      }),
    } as never,
    () => {},
    async () => (
      inspections++,
      { expectedHead: f.target.expectedHead, deliveredCommit: f.target.deliveredCommit }
    ),
  );
  const receipt = () =>
    f.store.db
      .prepare("SELECT key, value FROM settings WHERE key GLOB 'merged-worktree-cleanup:*'")
      .get() as { key: string; value: string };
  // The receipt and the checkout's status are written together, so they age together.
  const age = (ms: number) => {
    for (const { key, value } of f.store.db
      .prepare(
        "SELECT key, value FROM settings WHERE key GLOB 'merged-worktree-cleanup:*' OR key GLOB 'managed-closeout-status:*'",
      )
      .all() as { key: string; value: string }[])
      f.store.set(key as never, { ...JSON.parse(value), checkedAt: Date.now() - ms } as never);
  };
  await service.reconcile();
  assert.equal(f.calls.length, 1);
  await service.reconcile();
  assert.equal(inspections, 1, "Git is not asked again while the checkout waits out its recheck");
  assert.equal(recheckAfterMs(JSON.parse(receipt().value)), 300_000);
  age(300_001);
  await service.reconcile();
  assert.equal(f.calls.length, 2);
  assert.equal(JSON.parse(receipt().value).repeats, 1);
  age(300_001);
  await service.reconcile();
  assert.equal(f.calls.length, 2, "the same outcome now waits ten minutes");
  age(600_001);
  await service.reconcile();
  assert.equal(f.calls.length, 3);
  assert.equal(recheckAfterMs({ repeats: 9 }), 3_600_000);
  // A different reason starts the cadence again.
  f.result.entries[0] = {
    path: f.target.path,
    outcome: "kept",
    reason: "Has uncommitted changes (4 files)",
  } as never;
  age(3_600_001);
  await service.reconcile();
  assert.equal(JSON.parse(receipt().value).repeats, undefined);
});

test("automatic closeout retries a retained target after checkout and bindings disappear", async (t) => {
  const f = fixture(t);
  f.store.set("managed-closeout-pending", [{ environmentId: "owned", target: f.target }]);
  const rpc = { shellSnapshot: async () => ({ threads: [], archivedThreads: [], projects: [] }) };
  const service = new MergedWorktreeCleanup(
    f.store,
    rpc as never,
    () => {},
    inspectCheckout,
    async () => {},
  );
  await service.reconcile();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.store.get("managed-closeout-pending"), []);
  assert.ok(f.store.get("merged-worker-closeout:owned:thread"));
});

test("partial cleanup retains exact target and concrete obstruction across restart", async (t) => {
  const f = fixture(t);
  f.store.set("managed-closeout-pending", [{ environmentId: "owned", target: f.target }]);
  f.result.entries[0] = {
    path: f.target.path,
    outcome: "kept",
    reason: "Worktree removed; main checkout has unmerged local commits",
  } as never;
  const rpc = { shellSnapshot: async () => ({ threads: [], archivedThreads: [], projects: [] }) };
  await new MergedWorktreeCleanup(
    f.store,
    rpc as never,
    () => {},
    inspectCheckout,
    async () => {},
  ).reconcile();
  assert.equal(f.calls.length, 1);
  assert.equal(f.store.get<any[]>("managed-closeout-pending")?.length, 1);
  assert.match(
    f.store.get<{ reason: string }>("managed-closeout-worker-status:owned:thread")!.reason,
    /unmerged local commits/,
  );
  assert.ok(f.store.get("merged-worker-closeout:owned:thread"));
  const clock = Date.now();
  t.mock.method(Date, "now", () => clock + 300001);
  f.result.entries[0] = { path: f.target.path, outcome: "removed", reason: "Closed out" };
  await new MergedWorktreeCleanup(
    f.store,
    rpc as never,
    () => {},
    inspectCheckout,
    async () => {},
  ).reconcile();
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.store.get("managed-closeout-pending"), []);
});

for (const obstruction of ["review", "input", "shipment", "delivery"] as const) {
  test(`managed cleanup retains unresolved ${obstruction}`, async (t) => {
    const f = fixture(t);
    if (obstruction === "review") f.store.set("task-review:implementation", { status: "required" });
    if (obstruction === "input")
      f.store.set("pending-input-records", [
        { environmentId: "owned", threadId: "thread", status: "pending" },
      ] as never);
    if (obstruction === "shipment") {
      f.store.set("release-events", [{ id: "release", workId: "implementation" }] as never);
      f.store.set("shipment-cleanup:release", { required: true, status: "blocked" });
    }
    if (obstruction === "delivery")
      f.store.set("worker-report:pending-handoff", {
        phase: "uncertain",
        event: { workId: "implementation", update: { kind: "worker-handoff" } },
      });
    await assert.rejects(
      cleanupManagedWorktree(f.store, f.target),
      /requires task review|unresolved/,
    );
    assert.equal(f.calls.length, 0);
  });
}

test("delivery inspection discovers an uncached remote default and fetches its current tip", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "tot-closeout-inspect-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "-b", "main");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "commit",
    "--allow-empty",
    "-m",
    "initial",
  );
  git("remote", "add", "origin", root);
  const head = git("rev-parse", "HEAD");
  const inspected = await inspectCheckout(root, root);
  assert.deepEqual(inspected, { expectedHead: head, deliveredCommit: head });
  assert.equal(git("rev-parse", "refs/remotes/origin/main"), head);
});

test("discard requires user evidence and keeps authorization scoped to the exact target", async (t) => {
  const f = fixture(t);
  const work = {
    id: "user",
    run_id: "run",
    request: "Delete old merged work including local files",
  };
  f.store.set("provider-input:input", { workId: work.id } as never);
  const context = {
    store: f.store,
    session: () => ({ activeInputId: "input" }),
    work: () => work,
    worker: { connection: () => ({ owner: "tot", environmentId: "owned" }) },
    source: () => ({ assertCurrent() {}, verify: async () => {} }),
  };
  const target = { ...f.target, discardLocalChanges: true };
  const invoke = (evidence?: string, selected = target) =>
    CoordinatorBase.prototype.tool.call(context as never, "session", "tot_cleanup", {
      target: selected,
      evidence,
    });
  await assert.rejects(invoke(), /explicit user cleanup authorization/);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await invoke(work.request), f.result);
  assert.deepEqual(await invoke(), f.result);
  await assert.rejects(
    invoke(undefined, { ...target, expectedHead: "c".repeat(40) }),
    /authorization/,
  );
});

test("user-directed discard bypasses legacy review and delivery receipts but preserves task holds", async (t) => {
  const f = fixture(t);
  const target = { ...f.target, discardLocalChanges: true };
  f.store.set("provider-outcome:implementation", {
    status: "completed",
    review: { status: "required" },
  } as never);
  await assert.rejects(cleanupManagedWorktree(f.store, f.target), /requires task review/);
  f.store.set("worker-report:pending-handoff", {
    phase: "uncertain",
    event: { workId: "implementation", update: { kind: "worker-handoff" } },
  });
  assert.deepEqual(await cleanupManagedWorktree(f.store, target), f.result);
  f.store.set("task-review:implementation", { status: "required" });
  assert.deepEqual(await cleanupManagedWorktree(f.store, target), f.result);
  f.store.set("task-review:implementation", { status: "completed" } as never);
  f.store.set("work-goal:implementation", "parent");
  f.store.set("task-review:parent", { status: "required" });
  assert.deepEqual(await cleanupManagedWorktree(f.store, target), f.result);
  f.store.set("ordered-work", {
    version: 1,
    items: [{ workId: "parent", gate: "check" }],
  } as never);
  await assert.rejects(cleanupManagedWorktree(f.store, target), /waiting for a user decision/i);
  f.store.set("ordered-work", { version: 1, items: [] } as never);
  f.store.set("task-review:parent", { status: "completed" } as never);
  f.store.set("stop:implementation", true as never);
  await assert.rejects(cleanupManagedWorktree(f.store, target), /Explicitly stopped/);
});

test("explicit discard refuses a backend that only supports conservative cleanup", async (t) => {
  const f = fixture(t);
  t.mock.method(T3ChatClient.prototype, "descriptor", async () => ({
    capabilities: { totManagedWorktreeProvenance: true },
  }));
  await assert.rejects(
    cleanupManagedWorktree(f.store, { ...f.target, discardLocalChanges: true }),
    /explicit-discard cleanup support/,
  );
  assert.deepEqual(f.calls, []);
});

test("explicit discard survives a running worker and resumes with its exact authority after restart", async (t) => {
  const f = fixture(t);
  const target = { ...f.target, discardLocalChanges: true };
  f.store.set("managed-closeout-pending", [{ environmentId: "owned", target: f.target }]);
  f.result.entries[0] = { path: target.path, outcome: "kept", reason: "owner is running" } as never;
  await cleanupManagedWorktree(f.store, target);
  assert.deepEqual(f.store.get("managed-closeout-pending"), [{ environmentId: "owned", target }]);
  const thread = {
    id: "thread",
    projectId: "project",
    branch: "feature",
    worktreePath: target.path,
    status: "running",
    activeRunId: "run",
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
  };
  const rpc = {
    shellSnapshot: async () => ({
      threads: [thread],
      archivedThreads: [],
      projects: [{ id: "project", workspaceRoot: "/repo" }],
    }),
  };
  const inspect = async () => ({
    expectedHead: target.expectedHead,
    deliveredCommit: "c".repeat(40),
  });
  await new MergedWorktreeCleanup(
    f.store,
    rpc as never,
    () => {},
    inspect,
    async () => {},
  ).reconcile();
  assert.equal(f.calls.length, 1);
  thread.status = "completed";
  thread.activeRunId = null as never;
  f.result.entries[0] = {
    path: target.path,
    outcome: "removed",
    reason: "Closed out; main synchronized",
  };
  await new MergedWorktreeCleanup(
    f.store,
    rpc as never,
    () => {},
    inspect,
    async () => {},
  ).reconcile();
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[1], [
    "server.runStorageCleanup",
    { worktree: target },
    { mutation: true, timeoutMs: 300000 },
  ]);
  assert.deepEqual(f.store.get("managed-closeout-pending"), []);
});

test("explicit cleanup journals its target before an uncertain native response", async (t) => {
  const f = fixture(t);
  t.mock.method(T3ChatClient.prototype, "request", async () => {
    throw new Error("connection lost");
  });
  await assert.rejects(cleanupManagedWorktree(f.store, f.target), /connection lost/);
  assert.deepEqual(f.store.get("managed-closeout-pending"), [
    { environmentId: "owned", target: f.target },
  ]);
});

test("discard recognizes exact evidence from the accepted original request after a follow-up", async (t) => {
  const f = fixture(t);
  const current = { id: "follow-up", run_id: "run", request: "so its safe to cleanup" };
  const original = {
    id: "cleanup-request",
    run_id: "earlier-run",
    request: "Remove the merged worktrees including their local files",
  };
  f.store.set("provider-input:input", {
    workId: current.id,
    assignmentWorkId: original.id,
  } as never);
  const verified: string[] = [];
  const context = {
    store: f.store,
    session: () => ({ activeInputId: "input" }),
    work: (id: string) => (id === original.id ? original : current),
    worker: { connection: () => ({ owner: "tot", environmentId: "owned" }) },
    source: (binding: { workId: string }) => ({
      assertCurrent() {},
      verify: async () => {
        verified.push(binding.workId);
      },
    }),
  };
  const target = { ...f.target, discardLocalChanges: true };
  const invoke = (workId?: string) =>
    CoordinatorBase.prototype.tool.call(context as never, "session", "tot_cleanup", {
      target,
      workId,
      evidence: original.request,
    });
  assert.deepEqual(await invoke(), f.result);
  assert.deepEqual(verified, [original.id]);
});

test("discard cannot borrow evidence from an unrelated or stopped request", async (t) => {
  const f = fixture(t);
  const current = { id: "current", run_id: "run", request: "continue" };
  const unrelated = { id: "unrelated", request: "Discard files in a different project" };
  f.store.set("provider-input:input", { workId: current.id } as never);
  const context = {
    store: f.store,
    session: () => ({ activeInputId: "input" }),
    work: (id: string) => (id === unrelated.id ? unrelated : current),
    worker: { connection: () => ({ owner: "tot", environmentId: "owned" }) },
    source: (binding: { workId: string }) => ({
      assertCurrent() {
        if (binding.workId !== current.id) throw new Error("source is outside accepted scope");
      },
      verify: async () => {
        if (binding.workId !== current.id) throw new Error("source is outside accepted scope");
      },
    }),
  };
  await assert.rejects(
    CoordinatorBase.prototype.tool.call(context as never, "session", "tot_cleanup", {
      target: { ...f.target, discardLocalChanges: true },
      workId: unrelated.id,
      evidence: unrelated.request,
    }),
    /outside accepted scope/,
  );
  assert.equal(f.calls.length, 0);
});

test("a checkout kept until its work reached main is rechecked as soon as main moves", async (t) => {
  const f = fixture(t);
  f.result.entries[0] = {
    path: f.target.path,
    outcome: "kept",
    reason: "No verified merged delivery contains this checkout tip",
  } as never;
  const thread = {
    id: "thread",
    projectId: "project",
    branch: "feature",
    worktreePath: f.target.path,
    status: "completed",
    activeRunId: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
  };
  let main = f.target.deliveredCommit;
  const tipReads: string[] = [];
  const service = new MergedWorktreeCleanup(
    f.store,
    {
      shellSnapshot: async () => ({
        threads: [thread],
        archivedThreads: [],
        projects: [{ id: "project", workspaceRoot: "/repo" }],
      }),
    } as never,
    () => {},
    async () => ({ expectedHead: f.target.expectedHead, deliveredCommit: main }),
    async () => {},
    async (root) => (tipReads.push(root), main),
  );
  await service.reconcile();
  assert.equal(f.calls.length, 1);
  // Same main: the backoff holds, with one cheap tip read.
  await service.reconcile();
  assert.equal(f.calls.length, 1);
  // Main moved (the work was merged): checked again right away.
  main = "c".repeat(40);
  await service.reconcile();
  assert.equal(f.calls.length, 2);
  assert.ok(tipReads.every((root) => root === "/repo"));
  // The newer delivery replaced the old pending closeout instead of piling up beside it.
  const pending = f.store.get("managed-closeout-pending" as never) as unknown as {
    target: { deliveredCommit: string };
  }[];
  assert.deepEqual(
    pending.map((item) => item.target.deliveredCommit),
    ["c".repeat(40)],
  );
});

test("a pending closeout with no checkout and no binding left is dropped, not retried forever", async (t) => {
  const f = fixture(t);
  // The checkout path (/managed/feature) does not exist and no thread is bound to it.
  f.store.set("managed-closeout-pending", [{ environmentId: "owned", target: f.target }]);
  f.result.entries[0] = {
    path: f.target.path,
    outcome: "kept",
    reason: "No exact managed checkout binding matches this closeout.",
  } as never;
  await new MergedWorktreeCleanup(
    f.store,
    {
      shellSnapshot: async () => ({
        threads: [],
        archivedThreads: [],
        projects: [{ id: "project", workspaceRoot: "/repo" }],
      }),
    } as never,
    () => {},
  ).reconcile();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.store.get("managed-closeout-pending"), []);
});

test("Delete journals a native worker without deleting its ignored files or branch directly", async (t) => {
  const f = fixture(t);
  const path = join(f.dir, "worker");
  mkdirSync(path);
  writeFileSync(join(path, ".env"), "local-only");
  const thread = {
    id: f.target.threadIds[0],
    projectId: f.target.projectId,
    title: "Worker",
    worktreePath: path,
    branch: f.target.branch,
    lineage: { parentThreadId: "parent" },
  };
  const actions: unknown[] = [];
  const session = { id: "session", epoch: 1, threadId: "parent", environmentId: "owned" };
  const attemptKey = `worker-dismiss-attempt:owned:${thread.id}` as const;
  let journaledCommandId: string | undefined;
  const chat = {
    store: f.store,
    session: () => session,
    requireSession: () => session,
    rpc: {
      runtime: () => ({ environmentId: session.environmentId }),
      request: async (name: string, input: unknown) => {
        if (name === "orchestration.getThreadProjection")
          return { thread, runs: [], runtimeRequests: [], subagents: [] };
        assert.equal(name, "orchestration.dispatchCommand");
        journaledCommandId = f.store.get(attemptKey)?.commandId;
        actions.push(input);
      },
    },
    notify: () => {},
  };
  await dismissProjectWorker(chat as never, { threadId: thread.id });
  assert.match(journaledCommandId ?? "", /^tot-worker-dismiss-delete:[\da-f-]+$/);
  assert.deepEqual(actions, [
    {
      type: "thread.delete",
      commandId: journaledCommandId,
      threadId: thread.id,
      expectedIdleRunIds: [],
    },
  ]);
  assert.equal(readFileSync(join(path, ".env"), "utf8"), "local-only");
  assert.deepEqual(f.store.get(workerDeleteCleanupKey("owned", thread.id!)), {
    path,
    branch: thread.branch,
    projectId: thread.projectId,
    threadId: thread.id,
  });
});

test("a deleted checkout is retried without treating missing remote ownership as deletion authority", async (t) => {
  const f = fixture(t);
  const path = join(f.dir, "worker");
  mkdirSync(path);
  const threadId = f.target.threadIds[0]!;
  const target = { ...f.target, path, deletedOwner: true };
  f.store.set(workerDeleteCleanupKey("owned", threadId), {
    threadId,
    path,
    branch: target.branch,
    projectId: target.projectId,
  });
  f.result.entries[0] = {
    path,
    outcome: "removed",
    reason: "Delivered checkout closed out",
  } as never;
  const rpc = {
    shellSnapshot: async () => ({
      threads: [],
      archivedThreads: [],
      projects: [{ id: target.projectId, workspaceRoot: "/repo" }],
    }),
  };
  let remoteAttempts = 0;
  const reconciler = new MergedWorktreeCleanup(
    f.store,
    rpc as never,
    () => {},
    async () => target,
    async () => {
      remoteAttempts++;
    },
  );
  await reconciler.reconcile();
  assert.equal(f.calls.length, 1);
  assert.equal(remoteAttempts, 0);
  assert.equal(f.store.get(workerDeleteCleanupKey("owned", threadId)), null);
  assert.match(
    f.store.get<{ reason: string }>(`managed-closeout-worker-status:owned:${threadId}`)!.reason,
    /Remote refs left untouched/,
  );
});

test("a reused managed path gets its own cleanup after the prior checkout was retired", async t => {
  const f = fixture(t);
  const thread = { id: "thread", projectId: "project", worktreePath: f.target.path,
    branch: "feature", status: "completed" };
  const rpc = { shellSnapshot: async () => ({ projects: [{ id: "project", workspaceRoot: "/repo" }],
    threads: [thread], archivedThreads: [] }) };
  const service = new MergedWorktreeCleanup(f.store, rpc as never, () => {},
    async () => ({ expectedHead: f.target.expectedHead, deliveredCommit: f.target.deliveredCommit }), async () => {});
  await service.reconcile();
  thread.id = "new-thread";
  thread.branch = "next";
  f.store.set("workers:implementation", [{ environmentId: "owned", projectId: "project",
    threadId: thread.id, runId: "new-run", status: "completed" }]);
  await service.reconcile();
  await service.reconcile();
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[1], ["server.runStorageCleanup", { worktree: {
    ...f.target, branch: "next", threadIds: ["new-thread"],
  } }, { mutation: true, timeoutMs: 300000 }]);
});

async function projectCleanupOffer(t: test.TestContext) {
  const { ProjectWorktreeCleanup } = await import("../src/chat/project-worktree-cleanup.ts");
  const f = fixture(t);
  const root = join(f.dir, "repo"), path = join(f.dir, "feature");
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=Fixture",
    "-c", "user.email=fixture@example.invalid", ...args], { encoding: "utf8" }).trim();
  mkdirSync(root);
  git("init", "-q", "-b", "main");
  git("commit", "-qm", "base", "--allow-empty");
  git("worktree", "add", "-qb", "feature", path);
  const parentThreadId = "tot-project-bot:lead";
  const worker = { id: "thread", projectId: "project", worktreePath: path, branch: "feature",
    status: "completed", lineage: { parentThreadId, relationshipToParent: "subagent" }, pullRequests: [] as unknown[] };
  const rpc = { descriptor: async () => ({ capabilities: { totProjectBotWorktreeCleanup: true } }),
    runtime: () => ({ environmentId: "owned" }), shellSnapshot: async () => ({
      projects: [{ id: "project", workspaceRoot: root }], threads: [worker], archivedThreads: [],
    }) };
  const service = new ProjectWorktreeCleanup(f.store, rpc as never, () => {});
  const offer = () => service.offer({ sessionId: "session", environmentId: "owned",
    originId: "implementation", runId: "run", projectId: "project", parentThreadId,
    threadId: "thread", auto: true }, () => {});
  return { f, worker, offer, path, service, parentThreadId };
}

test("a project cleanup waits for every PR stack layer before it can retire a checkout", async t => {
  const { f, worker, offer } = await projectCleanupOffer(t);
  worker.pullRequests.push({ source: "agent", snapshot: { state: "merged" }, stack: { layers: [{ state: "open" }] } });
  await assert.rejects(offer(), /stack is open/);
  assert.equal(f.calls.length, 0);
});

test("a project bot can retry verified automatic cleanup after a transient refusal without creating a decision", async t => {
  const { f, offer, path, service, parentThreadId } = await projectCleanupOffer(t);
  f.result.entries[0] = { path, outcome: "kept", reason: "Open terminal." };
  assert.deepEqual(await offer(), { status: "deferred", reason: "Open terminal." });
  service.attach("session", parentThreadId, new Set(["run"]), "reply");
  assert.equal(service.cards("session").length, 0);
  f.result.entries[0] = { path, outcome: "removed", reason: "Verified." };
  assert.equal((await offer()).status, "removed");
  assert.equal(f.calls.length, 2);
});

test("a merged PR with a stale primary checkout reaches native delivery verification and protects new edits", async t => {
  const { ProjectWorktreeCleanup } = await import("../src/chat/project-worktree-cleanup.ts");
  const f = fixture(t);
  const root = join(f.dir, "repo"), path = join(f.dir, "feature"), remote = join(f.dir, "remote.git");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=Fixture",
    "-c", "user.email=fixture@example.invalid", ...args], { encoding: "utf8" }).trim();
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "commit", "-qm", "base", "--allow-empty");
  const initial = git(root, "rev-parse", "HEAD");
  git(root, "clone", "--bare", "-q", ".", remote);
  git(root, "remote", "add", "origin", remote);
  git(root, "worktree", "add", "-qb", "feature", path);
  writeFileSync(join(path, "change"), "new work");
  git(path, "add", "change");
  git(path, "commit", "-qm", "fix");
  const tip = git(path, "rev-parse", "HEAD");
  const squash = git(path, "commit-tree", "HEAD^{tree}", "-p", initial, "-m", "squash");
  git(path, "push", "-q", "origin", squash + ":refs/heads/main");
  const parentThreadId = "tot-project-bot:lead";
  const pr = { source: "agent", snapshot: { headBranch: "feature", baseBranch: "main", state: "merged" } };
  const worker = { id: "thread", projectId: "project", worktreePath: path, branch: "feature",
    status: "completed", lineage: { parentThreadId, relationshipToParent: "subagent" }, pullRequests: [pr] };
  const rpc = { descriptor: async () => ({ capabilities: { totProjectBotWorktreeCleanup: true } }),
    runtime: () => ({ environmentId: "owned" }), shellSnapshot: async () => ({
      projects: [{ id: "project", workspaceRoot: root }], threads: [worker], archivedThreads: [],
    }) };
  const service = new ProjectWorktreeCleanup(f.store, rpc as never, () => {});
  const offer = () => service.offer({ sessionId: "session", environmentId: "owned",
    originId: "implementation", runId: "run", projectId: "project", parentThreadId,
    threadId: "thread" }, () => {});
  f.result.entries[0] = { path, outcome: "kept", reason: "No verified merged delivery" };
  assert.match((await offer()).reason ?? "", /verified merged delivery/);
  assert.equal((f.calls[0] as any)[1].worktree.expectedHead, tip);
  assert.equal((f.calls[0] as any)[1].worktree.deliveredCommit, squash);
  assert.equal(git(root, "rev-parse", "HEAD"), initial);
  writeFileSync(join(path, "draft"), "unique");
  await assert.rejects(offer(), /local changes/);
  assert.equal(f.calls.length, 1);
});

test("the project reports retention and measured closeout across review, pin and settlement", async t => {
  const f = fixture(t);
  const thread = {
    id: "thread", projectId: "project", branch: "feature", worktreePath: f.target.path,
    status: "completed", pinnedAt: "today" as string | null, settledAt: null as string | null,
    lineage: { parentThreadId: "tot-project-bot:project" },
    pullRequests: [{ source: "agent", snapshot: { state: "open" } }],
  };
  const rpc = { shellSnapshot: async () => ({
    projects: [{ id: "project", workspaceRoot: "/repo" }], threads: [thread], archivedThreads: [],
  }) };
  const reconcile = async () => {
    await new MergedWorktreeCleanup(f.store, rpc as never, () => {}, async () => f.target, async () => {}).reconcile();
    return f.store.get<{ reason: string; bytesFreed?: number; outcome: string }>(
      "managed-closeout-worker-status:owned:thread");
  };
  assert.match((await reconcile())?.reason ?? "", /pull request/);
  thread.pullRequests[0]!.snapshot.state = "merged";
  assert.match((await reconcile())?.reason ?? "", /pinned/);
  thread.pinnedAt = null;
  assert.match((await reconcile())?.reason ?? "", /settle/);
  assert.equal(f.calls.length, 0);
  thread.settledAt = new Date().toISOString();
  f.result.entries[0]!.bytes = 50847;
  const final = await reconcile();
  assert.equal(final?.outcome, "removed");
  assert.equal(final?.bytesFreed, 50847);
  await reconcile();
  assert.equal(f.calls.length, 1);
});

test("an unrelated repository can reuse the remote branch name but an alias or unknown origin blocks cleanup", async t => {
  const f = fixture(t);
  const root = join(f.dir, "other");
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
  mkdirSync(root);
  git("init", "--quiet");
  const rpc = { shellSnapshot: async () => ({
    projects: [{ id: "project", workspaceRoot: "/repo" }, { id: "other", workspaceRoot: root }],
    threads: [], archivedThreads: [{ id: "elsewhere", projectId: "other", branch: f.target.branch }],
  }) };
  let removals = 0;
  const attempt = () => cleanupManagedRemoteBranch(f.store, rpc as never, f.target, undefined,
    async (_, branch, expectedHead, verify) => {
      await verify();
      removals++;
      return { status: "removed", branch, expectedHead, repository: "fixture/repo" };
    }, "fixture/repo");
  await assert.rejects(attempt(), /still uses/);
  git("remote", "add", "origin", "git@github.com:Fixture/Repo.git");
  await assert.rejects(attempt(), /still uses/);
  git("remote", "set-url", "origin", "https://github.com/fixture/other.git");
  await attempt();
  git("remote", "set-url", "--push", "origin", "https://github.com/fixture/repo.git");
  await assert.rejects(attempt(), /still uses/);
  assert.equal(removals, 1);
});

test("direct removal retires the exact worker immediately and only the remote step runs on recovery", async t => {
  const f = fixture(t);
  f.result.entries[0]!.bytes = 75723;
  await cleanupManagedWorktree(f.store, f.target);
  const key = "managed-closeout-worker-status:owned:thread";
  assert.deepEqual(f.store.get<{ target: unknown }>("merged-worker-closeout:owned:thread")?.target, f.target);
  assert.equal(f.store.get<{ localRemoved: boolean }>(key)?.localRemoved, true);
  let remoteCalls = 0;
  const rpc = { shellSnapshot: async () => ({ threads: [], archivedThreads: [], projects: [] }) };
  const sweep = () => new MergedWorktreeCleanup(f.store, rpc as never, () => {}, inspectCheckout,
    async (target, repository) => {
      assert.deepEqual(target, f.target);
      assert.equal(repository, "fixture/repo");
      remoteCalls++;
      return { status: "absent" };
    }).reconcile();
  await sweep();
  await sweep();
  assert.equal(remoteCalls, 1);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.store.get("managed-closeout-pending"), []);
  assert.equal(f.store.get<{ bytesFreed: number }>(key)?.bytesFreed, 75723);
});
