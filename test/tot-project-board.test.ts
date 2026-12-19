import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { rememberNativePullRequests } from "../src/chat/result-cards.ts";
import { bindActingFor } from "../src/acting-for.ts";
import { projectBoard } from "../src/chat/project-board.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { activeProjectWork, activeProjectOwners } from "../src/chat/project-bots.ts";

test("the board finds a file overlap without asking another worker and ignores ended runs", async (t) => {
  const projects = [{ id: "product", title: "Product" }, { id: "other", title: "Other" }];
  const worker = (id: string, projectId = "product") => ({
    id, projectId, title: "Implement the feature", branch: "dev/" + id,
    activeRunId: id + ":run", status: "running", lineage: { parentThreadId: "lead", relationshipToParent: "subagent" },
  });
  const snapshot = { projects, threads: [worker("a"), worker("b"), worker("c", "other")] };
  const values = new Map<string, unknown>([
    ["connection", { environmentId: "host" }], ["discovery", { projects }],
  ]);
  const set = t.mock.fn((name: string, value: unknown) => values.set(name, value));
  let snapshots = 0;
  const chat = {
    store: { get: (key: string) => values.get(key), set, delete: (key: string) => values.delete(key) },
    rpc: { runtime: () => ({ environmentId: "host" }), shellSnapshot: async () => { snapshots++; return snapshot; } },
    projectWorkFeed: { view: () => ({ live: true, snapshot }) },
  } as unknown as T3ChatCoordinator;
  const a = { environmentId: "host", projectId: "product", threadId: "a", runId: "a:run" };
  const b = { ...a, threadId: "b", runId: "b:run" };
  const legacy = activeProjectWork(chat.store, snapshot as never, "product");
  assert.equal(legacy.length, 2);
  assert.ok(legacy.every((row) => !("paths" in row)), "the old live roster does not tell workers where they overlap");
  const publish = { action: "set", paths: ["src/ui"], note: "Own layout" };
  await projectBoard(chat, a, publish, () => {});
  await projectBoard(chat, a, publish, () => {});
  assert.equal(set.mock.callCount(), 1, "a retry doesn't write a second note");
  const result = await projectBoard(chat, b,
    { action: "set", paths: ["src/ui/form.ts", "src/api.ts"] }, () => {});
  assert.deepEqual(result, {
    saved: true, threadId: "b", overlaps: [{ threadId: "a", branch: "dev/a", paths: ["src/ui/form.ts"] }],
    coverage: "complete",
  });
  assert.equal(snapshots, 0, "the board reused the live project feed");
  await assert.rejects(projectBoard(chat, b, { projectId: "other" }, () => {}), /authorized project/);
  await assert.rejects(projectBoard(chat, b, { action: "set", paths: ["../hidden"] }, () => {}), /repo-relative/);
  snapshot.threads[0]!.activeRunId = "a:new";
  const current = await projectBoard(chat, b, { action: "set", paths: ["src/ui/form.ts"] }, () => {});
  assert.deepEqual(current.overlaps, []);
  t.diagnostic("Same overlap fixture: roster alone 0 exact overlap signals, board 1. 0 peer messages and 0 fresh snapshots.");
});

test("Main and the owning project see the same asks, PR stack, and retained checkout after a run ends", async (t) => {
  const projects = [{ id: "one", title: "One" }, { id: "two", title: "Two" }];
  const worker = (id: string, projectId = "one") => ({
    id, projectId, title: "Fix login", branch: "fix/" + id, worktreePath: "/tmp/" + id,
    latestRunId: "latest", status: "completed", settledAt: "2026-12-10", latestRunCompletedAt: "2026-12-10",
    lineage: { parentThreadId: "tot-project-bot:" + projectId, relationshipToParent: "subagent" },
    pullRequests: [41, 42, 43].map(number => ({
      host: "github.com", repository: "org/" + projectId, number, url: "https://github.com/org/" + projectId + "/pull/" + number,
      source: number === 43 ? "stack-dismissed" : "agent",
      snapshot: { state: number === 42 ? "open" : "merged", headBranch: "fix/" + id },
    })),
  });
  const a = worker("a");
  const snapshot = { projects, threads: [a, worker("other", "two")], archivedThreads: [worker("b")] };
  const dir = mkdtempSync(join(tmpdir(), "tot-delivery-board-"));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  store.set("connection", { environmentId: "host" } as never);
  store.set("discovery", { projects } as never);
  store.set("managed-closeout-worker-status:host:a", {
    target: { path: "/tmp/a", projectId: "one", branch: "fix/a", threadIds: ["a"] },
    outcome: "kept", reason: "Untracked work" });
  for (const [runId, originId] of [["", "original"], ["middle", "second"], ["latest", "steer"], ["latest", "follow-up"]] as const) {
    bindActingFor(store, { originId, route: "child", projectId: "one", environmentId: "host",
      threadId: "a", dispatch: "project-bot-delegate:task", ...(runId ? { runId } : { taskId: "task" }) });
  }
  bindActingFor(store, { originId: "elsewhere", route: "child", projectId: "one", environmentId: "other",
    threadId: "a", dispatch: "project-bot-delegate:task" });
  rememberNativePullRequests(store, { connection: () => ({ environmentId: "host" }) } as never, "second", "a",
    { structuredContent: { pullRequests: [a.pullRequests[0]] } });
  const chat = {
    store,
    rpc: { runtime: () => ({ environmentId: "host" }), shellSnapshot: async () => snapshot },
    projectWorkFeed: { view: () => ({ live: true, snapshot: { projects, threads: [], archivedThreads: [] } }) },
  } as unknown as T3ChatCoordinator;
  const delivery = async (projectId?: string, requestId?: string) => await projectBoard(chat, { environmentId: "host", projectId },
    { action: "delivery", projectId: "one", requestId }, () => {}) as unknown as {
      workers: { threadId: string; requestIds: string[]; pullRequests: { number: number; requestIds: string[] }[]; cleanup?: { reason: string } }[];
    };
  const main = await delivery();
  assert.deepEqual(main, await delivery("one"));
  assert.deepEqual(main.workers.map(row => row.threadId).sort(), ["a", "b"]);
  const record = main.workers.find(row => row.threadId === "a")!;
  assert.deepEqual(record.requestIds, ["original", "second", "steer", "follow-up"]);
  assert.deepEqual((await delivery("one", "second")).workers.map(row => row.threadId), ["a"]);
  assert.deepEqual((await delivery("one", "elsewhere")).workers, []);
  assert.deepEqual((await delivery("one", "steer")).workers.map(row => row.threadId), ["a"]);
  assert.equal(store.get<{ originId: string }>("acting-for:host:a:run:latest")?.originId, "follow-up");
  assert.deepEqual(record.pullRequests.map(pr => pr.number), [41, 42]);
  assert.deepEqual(record.pullRequests.map(pr => pr.requestIds), [["second"], []]);
  assert.equal(record.cleanup?.reason, "Untracked work");
  await assert.rejects(delivery("two"), /authorized project/);
});

test("the project reuses an open PR owner without treating completed or held work as running", () => {
  const lead = { id: "bot", projectId: "repo" };
  const worker = (id: string, state: string, extra = {}) => ({
    id, projectId: "repo", title: id, latestRunId: "run-" + id, status: "completed",
    lineage: { parentThreadId: "bot", relationshipToParent: "subagent" },
    pullRequests: [{ source: "agent", snapshot: { state }, url: "https://github.com/org/repo/pull/1" }],
    ...extra,
  });
  const store = { get: (key: string) => key === "stopped-run:run-stopped" ? { threadId: "stopped" } : null };
  const owners = activeProjectOwners(store as never, lead as never, [
    worker("review", "open"), worker("done", "merged"), worker("closed", "closed"),
    worker("settled", "open", { settledAt: "2026-10-21" }), worker("held", "open", { heldQueueCount: 1 }),
    worker("stopped", "open"), worker("wrong", "open", { projectId: "elsewhere" }),
    worker("working", "open", { status: "running" }),
  ] as never);
  assert.deepEqual(owners, [
    { threadId: "working", title: "working", status: "running" },
    { threadId: "review", title: "review", status: "completed", openPullRequests: ["https://github.com/org/repo/pull/1"] },
  ]);
});

test("delivery pages retain the original PR link and retired path when a project has many archived workers", async t => {
  const dir = mkdtempSync(join(tmpdir(), "tot-delivery-history-"));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const projects = [{ id: "one", title: "One", deletedAt: null as string | null }];
  store.set("connection", { environmentId: "host" } as never);
  store.set("discovery", { projects } as never);
  const pr = { host: "github.com", repository: "org/one", number: 41, url: "https://github.com/org/one/pull/41" };
  const archivedThreads = Array.from({ length: 21 }, (_, index) => ({
    id: "worker-" + String(index).padStart(2, "0"), projectId: "one", archivedAt: "2026-12-14",
    lineage: { parentThreadId: "tot-project-bot:one", relationshipToParent: "subagent" },
    worktreePath: null, branch: null, status: "completed", settledAt: "2026-12-11", pullRequests: [pr],
  }));
  const threadId = "worker-20";
  bindActingFor(store, { originId: "original", route: "child", projectId: "one", environmentId: "host",
    threadId, taskId: "task", dispatch: "project-bot-delegate:task" });
  const { pullRequestIdentity } = await import("../src/pull-requests.ts");
  const legacy = { ...pr, id: pullRequestIdentity(pr), workId: "original", linkedThreadId: threadId, linkedEnvironmentId: "host" };
  store.set("pull-request-cards", [legacy] as never);
  store.set("managed-closeout-worker-status:host:" + threadId, {
    target: { path: "/old/worker", branch: "fix/login", projectId: "one", threadIds: [threadId] },
    outcome: "removed", localRemoved: true, bytesFreed: 513, reason: "Verified" });
  const chat = { store, rpc: { runtime: () => ({ environmentId: "host" }),
    shellSnapshot: async () => ({ projects, threads: [], archivedThreads }) } } as unknown as T3ChatCoordinator;
  const page = async (offset = 0) => {
    const result = await projectBoard(chat, { environmentId: "host" }, { action: "delivery", projectId: "one", offset }, () => {});
    assert.ok("workers" in result && result.workers);
    return result;
  };
  const first = await page();
  assert.equal(first.workers.length, 20);
  assert.equal(first.nextOffset, 20);
  const last = await page(first.nextOffset);
  assert.equal(last.nextOffset, null);
  assert.equal(last.workers.length, 1);
  const record = last.workers[0]!;
  assert.equal(record.archived, true);
  assert.equal(record.worktreePath, null);
  assert.equal(record.cleanup?.path, "/old/worker");
  assert.equal(record.cleanup?.branch, "fix/login");
  assert.equal(record.cleanup?.bytesFreed, 513);
  assert.deepEqual(record.pullRequests[0]?.requestIds, ["original"]);
  store.set("pull-request-cards", [{ ...legacy, linkedEnvironmentId: "other-host" }] as never);
  assert.deepEqual((await page(20)).workers[0]?.pullRequests[0]?.requestIds, []);
  projects[0]!.deletedAt = "2026-12-16";
  await assert.rejects(page(), /registered project/);
});
