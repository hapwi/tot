import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { T3 } from "../src/t3.ts";
import type { T3ToolName } from "../src/shared/t3-contracts.ts";
import { Store } from "../src/store.ts";
import {
  ShipmentCleanup,
  cleanupReceipt,
  inspectCleanupCandidate,
  inspectRemovedCleanupCandidate,
  inspectRootCleanupBranch,
} from "../src/shipment-cleanup.ts";
import { releaseEvents } from "../src/releases.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-cleanup-"));
  let store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const release = {
    id: "release",
    workId: "assignment",
    projectId: "project",
    status: "shipped",
    commit: "a".repeat(40),
    version: "0.4.0-alpha.6",
  };
  store.set("release-events", [release]);
  store.set("release-source:release", {
    environmentId: "environment",
    verification: "github_default_branch_and_package_version",
  });
  store.set("discovery", { projects: [{ id: "project", workspaceRoot: "/project" }] });
  const worker = {
    environmentId: "environment",
    projectId: "project",
    threadId: "worker",
    runId: "run",
    taskId: "task",
  };
  store.set("workers:assignment", [worker]);
  const thread: {
    threadId: string;
    projectId: string;
    branch: string;
    worktreePath?: string;
    latestRunId: string;
    pendingRequestCount: number;
    activeRunId: string | null;
  } = {
    threadId: "worker",
    projectId: "project",
    branch: "delivered",
    worktreePath: "/managed/delivered",
    latestRunId: "run",
    pendingRequestCount: 0,
    activeRunId: null,
  };
  const calls: { name: T3ToolName; args: { threadId: string } }[] = [];
  const t3 = new T3({
    get get() {
      return store.get.bind(store);
    },
    set: (key, value) => store.set(key, value),
  });
  store.set("connection", { environmentId: "environment", endpoint: "http://127.0.0.1:3773" });
  t.mock.method(t3, "call", async (name: T3ToolName, args: { threadId: string }) => {
    calls.push({ name, args });
    if (name === "t3_pending_request_list") return { requestIds: [] };
    if (name === "t3_queue_list") return { items: [], nextCursor: null };
    assert.equal(name, "t3_thread_read");
    return {
      thread: {
        ...thread,
        threadId: args.threadId,
        ...(args.threadId === "busy" ? { activeRunId: "new-run" } : {}),
      },
      recentRuns: [{ runId: "run", status: "completed" }],
    };
  });
  const inspect = async () => ({
    status: "blocked",
    head: "b".repeat(40),
    reason: "Native shared-owner lifecycle unavailable.",
    nextAction: "Provide path-scoped guarded native cleanup.",
  });
  return {
    get store() {
      return store;
    },
    release,
    worker,
    thread,
    calls,
    t3,
    service: () =>
      new ShipmentCleanup(store, t3, () => {}, { inspect, inspectRemoved: async () => false }),
    reopen() {
      store.close();
      store = new Store(directory);
    },
  };
}

test("a shipment and native settlement leave a required cleanup stage unfinished", async (t) => {
  const f = fixture(t);
  assert.equal(cleanupReceipt(f.store, f.release).status, "pending");
  f.store.set("shipment-settlement:release", { status: "settled" });
  const [receipt] = await f.service().reconcile("release");
  assert.ok(receipt);
  assert.equal(receipt.required, true);
  assert.equal(receipt.status, "blocked");
  assert.deepEqual(receipt.candidates[0].owners, [
    { workId: "assignment", threadId: "worker", runId: "run", taskId: "task" },
  ]);
  assert.equal(receipt.candidates[0].worktree.status, "blocked");
  assert.equal(receipt.candidates[0].localBranch.status, "retained");
  assert.equal(receipt.candidates[0].remoteBranch.status, "blocked");
  assert.equal(releaseEvents(f.store, "environment")[0].status, "shipped");
  assert.equal(releaseEvents(f.store, "environment")[0].cleanup.status, "blocked");
});

test("restarts and concurrent retries retain exact identities and send no destructive calls", async (t) => {
  const f = fixture(t),
    service = f.service();
  await Promise.all([service.reconcile("release"), service.reconcile("release")]);
  assert.equal(f.calls.length, 3);
  f.reopen();
  await f.service().reconcile("release");
  const receipt = f.store.get("shipment-cleanup:release");
  assert.ok(receipt);
  assert.equal(receipt.candidates.length, 1);
  assert.equal(receipt.candidates[0].owners.length, 1);
  assert.equal(receipt.candidates[0].observedHead, "b".repeat(40));
  assert.ok(
    f.calls.every((call) =>
      ["t3_thread_read", "t3_pending_request_list", "t3_queue_list"].includes(call.name),
    ),
  );
});

test("an active shared owner vetoes retention regardless of inspection order", async (t) => {
  for (const busyFirst of [true, false]) {
    const f = fixture(t),
      busy = { ...f.worker, threadId: "busy" };
    f.store.set("workers:assignment", busyFirst ? [busy, f.worker] : [f.worker, busy]);
    const [receipt] = await f.service().reconcile("release");
    assert.ok(receipt);
    assert.equal(receipt.candidates[0].worktree.status, "retained");
    assert.match(
      receipt.candidates[0].worktree.reason ?? "",
      /active, pending, newer or unfinished/,
    );
  }
});

test("missing native bindings fail closed and an automatic pass does not sweep historical releases", async (t) => {
  const f = fixture(t);
  delete f.thread.worktreePath;
  assert.deepEqual(await f.service().reconcile(), []);
  assert.equal(f.calls.length, 0);
  const [receipt] = await f.service().reconcile("release");
  assert.ok(receipt);
  assert.equal(receipt.inventoryComplete, false);
  assert.match(receipt.reason, /omitted the worktree binding/);
});

test("implementation scope requires exact accepted owners and remains deduplicated after restart", async (t) => {
  const f = fixture(t),
    owner = { workId: "assignment", threadId: "worker", runId: "run" };
  assert.throws(
    () => f.service().register("release", [{ ...owner, runId: "unaccepted" }]),
    /exact accepted worker/,
  );
  f.service().register("release", [owner]);
  f.reopen();
  f.service().register("release", [owner]);
  assert.deepEqual(f.store.get("shipment-cleanup:release")?.scope, [owner]);
  await f.service().reconcile("release");
  assert.equal(f.store.get("shipment-cleanup:release")?.candidates.length, 1);
});

test("the real Git boundary preserves primary checkout, unique files and ignored artifacts", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-cleanup-git-")),
    root = join(directory, "root"),
    path = join(directory, "candidate");
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-b", "main", root);
  writeFileSync(join(root, "README.md"), "preserve README\n");
  writeFileSync(join(root, ".gitignore"), "build/\n");
  git("-C", root, "add", "README.md", ".gitignore");
  git(
    "-C",
    root,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-m",
    "fixture",
  );
  git("-C", root, "worktree", "add", "-b", "delivered", path);
  writeFileSync(join(path, "unique.txt"), "unique");
  execFileSync("mkdir", ["-p", join(path, "build")]);
  writeFileSync(join(path, "build", "output.txt"), "artifact");
  const observed = await inspectCleanupCandidate(root, { path, branchRef: "refs/heads/delivered" });
  assert.equal(observed.status, "blocked");
  assert.ok(observed.files);
  assert.equal(observed.files.changedOrUntracked, 1);
  assert.deepEqual(observed.files.ignoredGroups, { build: 1 });
  assert.equal(readFileSync(join(path, "unique.txt"), "utf8"), "unique");
  assert.equal(readFileSync(join(path, "build", "output.txt"), "utf8"), "artifact");
  assert.equal(readFileSync(join(root, "README.md"), "utf8"), "preserve README\n");
  assert.equal(
    (await inspectCleanupCandidate(root, { path: root, branchRef: "refs/heads/main" })).status,
    "retained",
  );
  assert.equal(
    (await inspectCleanupCandidate(root, { path, branchRef: "refs/heads/reused" })).status,
    "blocked",
  );
  assert.equal(
    (
      await inspectCleanupCandidate(root, {
        path: join(directory, "missing"),
        branchRef: "refs/heads/delivered",
      })
    ).status,
    "blocked",
  );
});

test("coordinator cleanup is observed without removing anything or clearing held work", async (t) => {
  const f = fixture(t);
  let removed = false;
  const service = new ShipmentCleanup(f.store, f.t3, () => {}, {
    inspect: async () => ({ status: "blocked" }),
    inspectRemoved: async () => removed,
  });
  await service.reconcile("release");
  const scope = f.store.get("workers:assignment");
  const held = { items: [{ workId: "readme", gate: "deferred" }] };
  f.store.set("ordered-work", held);
  removed = true;
  const [receipt] = await service.reconcile("release");
  assert.equal(receipt!.status, "completed");
  assert.ok(receipt!.inventoryComplete);
  assert.ok(
    [
      receipt!.candidates[0].worktree,
      receipt!.candidates[0].localBranch,
      receipt!.candidates[0].remoteBranch,
    ].every((part) => part.status === "completed"),
  );
  assert.deepEqual(f.store.get("workers:assignment"), scope);
  assert.deepEqual(f.store.get("ordered-work"), held);
});

test("absence requires the path, Git worktree, local branch and actual remote ref all to be absent", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-cleanup-absent-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, "root"),
    remote = join(directory, "remote.git");
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-b", "main", root);
  writeFileSync(join(root, "README.md"), "held README\n");
  git("-C", root, "add", "README.md");
  git(
    "-C",
    root,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-m",
    "fixture",
  );
  git("clone", "--bare", root, remote);
  git("-C", root, "remote", "add", "origin", remote);
  const candidate = {
    path: join(directory, "absent"),
    branchRef: "refs/heads/absent",
    deliveredCommit: "a".repeat(40),
    owners: [],
    worktree: { status: "blocked" },
    localBranch: { status: "blocked" },
    remoteBranch: { status: "blocked" },
  };
  assert.equal(await inspectRemovedCleanupCandidate(root, candidate), true);
  assert.equal(await inspectRootCleanupBranch(root, "main"), true);
  assert.equal(await inspectRootCleanupBranch(root, null), true);
  assert.equal(await inspectRootCleanupBranch(root, undefined), false);
  assert.equal(await inspectRootCleanupBranch(root, "absent"), true);
  git("-C", remote, "branch", "remote-only", "main");
  assert.equal(
    await inspectRemovedCleanupCandidate(root, {
      ...candidate,
      branchRef: "refs/heads/remote-only",
    }),
    false,
  );
  assert.equal(await inspectRootCleanupBranch(root, "remote-only"), false);
  git("-C", root, "branch", "local-only", "main");
  assert.equal(await inspectRootCleanupBranch(root, "local-only"), false);
  assert.equal(
    await inspectRemovedCleanupCandidate(root, {
      ...candidate,
      branchRef: "refs/heads/local-only",
    }),
    false,
  );
  assert.equal(await inspectRemovedCleanupCandidate(root, { ...candidate, path: root }), false);
  assert.equal(await inspectRemovedCleanupCandidate(root, { ...candidate, path: remote }), false);
  git("-C", root, "remote", "set-url", "origin", join(directory, "unreachable.git"));
  await assert.rejects(inspectRemovedCleanupCandidate(root, candidate));
  assert.equal(readFileSync(join(root, "README.md"), "utf8"), "held README\n");
});

test("root-only cleanup completes after exact branch and native non-use verification", async (t) => {
  const f = fixture(t);
  f.thread.worktreePath = "";
  let absent = false;
  const service = new ShipmentCleanup(f.store, f.t3, () => {}, {
    inspectRootBranch: async () => absent,
  });
  assert.equal((await service.reconcile("release"))[0]!.status, "blocked");
  absent = true;
  const receipt = (await service.reconcile("release"))[0];
  assert.equal(receipt!.status, "completed");
  assert.ok(receipt!.inventoryComplete);
  assert.deepEqual(receipt!.candidates, []);
});

for (const status of ["failed", "interrupted"]) {
  for (const guard of [
    null,
    "active",
    "unknown",
    "pending",
    "queued",
    "held",
    "stopped",
    "foreign",
    "changed",
    "present",
    "remote-error",
    "source-change",
  ]) {
    test(`absent cleanup with ${status} owner (${guard ?? "verified"})`, async (t) => {
      const f = fixture(t);
      await f.service().reconcile("release");
      if (guard === "active") f.thread.activeRunId = "new";
      if (guard === "unknown") f.thread.latestRunId = "unknown";
      if (guard === "foreign") f.thread.projectId = "foreign";
      if (guard === "changed") f.thread.branch = "replacement";
      if (guard === "held")
        f.store.set("ordered-work", { items: [{ workId: "assignment", gate: "deferred" }] });
      if (guard === "stopped") f.store.set("stop:assignment", true);
      t.mock.method(f.t3, "call", async (name: string) => {
        if (name === "t3_pending_request_list")
          return { requestIds: guard === "pending" ? ["q"] : [] };
        if (name === "t3_queue_list")
          return { items: guard === "queued" ? [{}] : [], nextCursor: null };
        return { thread: { ...f.thread }, recentRuns: [{ runId: "run", status }] };
      });
      const service = new ShipmentCleanup(f.store, f.t3, () => {}, {
        inspect: async () => {
          throw new Error("Historical failure cannot authorize existing-path cleanup");
        },
        inspectRemoved: async () => {
          if (guard === "remote-error") throw new Error("remote unreachable");
          if (guard === "source-change")
            f.store.set("workers:assignment", [{ ...f.worker, runId: "changed" }]);
          return guard !== "present";
        },
      });
      const [receipt] = await service.reconcile("release");
      assert.equal(receipt!.status, guard ? "blocked" : "completed");
    });
  }
}

test("failed recording still audits exact owned cleanup and can verify removal independently", async (t) => {
  const f = fixture(t);
  f.store.set("shipment-closeouts", [
    {
      delivery: { ...f.release, status: "unverified" },
      source: { environmentId: "environment", threadId: "worker", runId: "run", itemId: "result" },
      registeredAt: new Date().toISOString(),
      error: "Tracking rejected",
    },
  ]);
  f.store.set("release-events", []);
  f.store.set("release-source:release", null);
  const service = new ShipmentCleanup(f.store, f.t3, () => {}, {
    inspect: async () => ({ status: "absent" }),
    inspectRemoved: async () => true,
  });
  const [receipt] = await service.reconcile("release");
  assert.equal(receipt!.status, "completed");
  assert.equal(receipt!.inventoryComplete, true);
  assert.equal(releaseEvents(f.store, "environment").length, 0);
  assert.ok(f.calls.some((call) => call.name === "t3_thread_read"));
});

test("cleanup enqueue persists exact scope without waiting and a recovery pass handles only one closeout", async (t) => {
  const f = fixture(t);
  const cleanup = f.service();
  const saved = {
    releaseId: "release",
    required: true,
    status: "blocked",
    candidates: [],
    scope: [{ workId: "assignment", threadId: "worker", runId: "run" }],
    checkedAt: new Date().toISOString(),
  };
  f.store.set("shipment-cleanup:release", saved);
  const queued = cleanup.enqueue("release");
  assert.equal(queued.status, "pending");
  assert.equal(queued.checkedAt, undefined);
  assert.deepEqual(queued.scope, saved.scope);
  assert.equal(f.calls.length, 0);
  f.store.set("release-events", [f.release, { ...f.release, id: "second-release" }]);
  f.store.set("release-source:second-release", f.store.get("release-source:release"));
  cleanup.enqueue("second-release");
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let passes = 0;
  t.mock.method(cleanup, "perform", async () => {
    passes++;
    entered.resolve();
    await gate.promise;
    return queued;
  });
  const background = cleanup.reconcile();
  await entered.promise;
  try {
    assert.deepEqual(cleanup.enqueue("release"), queued);
    assert.equal(passes, 1);
    assert.equal(f.calls.length, 0);
  } finally {
    gate.resolve();
    await background;
  }
});
