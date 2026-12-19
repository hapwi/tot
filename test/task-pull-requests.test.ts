import { bindActingFor } from "../src/acting-for.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { retryWorkerLinks, taskPullRequest, type OwnPullRequests } from "../src/task-pull-requests.ts";
import { nativeProjection, nativeRun, nativeThread } from "./fixtures/native-projection.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-task-pr-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  for (const id of ["first", "second"])
    store.put("work", {
      id,
      project_id: "project",
      coordinator_id: "tot",
      request: "Do it",
      prompt: "",
      status: "waiting_for_workers",
      created_at: "2026-10-20",
      updated_at: "2026-10-20",
    });
  const linked: string[] = [],
    onThread = new Set<string>(),
    synced: string[] = [];
  const own: OwnPullRequests = {
    threadId: "tot-thread",
    environmentId: "tot-env",
    list: async () =>
      [...onThread].map((url) => ({
        host: "github.com",
        repository: "owner/repo",
        number: Number(url.split("/").at(-1)),
        url,
        title: null,
        state: "open",
      })) as never,
    link: async (pr) => {
      linked.push(pr.url);
      onThread.add(pr.url);
    },
  };
  const run = (input: Parameters<typeof taskPullRequest>[1]) =>
    taskPullRequest(store, input, own, async (id) => void synced.push(id));
  return { store, run, linked, synced, onThread };
}
const url = (n: number) => `https://github.com/owner/repo/pull/${n}`;

test("linking names exactly one task, records the pull request on Tot's thread once, and is never a merge authority", async (t) => {
  const f = fixture(t);
  const result = await f.run({ action: "link", taskId: "first", url: url(7) });
  assert.deepEqual(f.linked, [url(7)]);
  assert.deepEqual(f.synced, ["first"]);
  assert.ok("tasks" in result && "guidance" in result);
  assert.deepEqual(result.tasks, ["first"]);
  assert.match(String(result.guidance), /never authority to merge/);
  await f.run({ action: "link", taskId: "first", url: url(7) });
  assert.deepEqual(f.linked, [url(7)], "already on the thread: no second link");
  assert.equal(f.store.get("task-pr-links", []).length, 1);
  await f.run({ action: "link", taskId: "second", url: url(7) });
  assert.deepEqual(
    f.store.get("task-pr-links", []).map((link) => link.taskId),
    ["first", "second"],
    "one pull request for two tasks only by two explicit links",
  );
  await f.run({ action: "link", taskId: "first", url: url(8) });
  assert.deepEqual(
    ((await f.run({ action: "read", taskId: "first" })) as { links: { prId: string }[] }).links.map(
      (link) => link.prId,
    ),
    ["github.com/owner/repo#7", "github.com/owner/repo#8"],
    "two pull requests for one task",
  );
});

test("unlinking removes only that task and leaves the others' pull request in place", async (t) => {
  const f = fixture(t);
  await f.run({ action: "link", taskId: "first", url: url(7) });
  await f.run({ action: "link", taskId: "second", url: url(7) });
  f.store.set("pull-request-cards", [
    {
      id: "github.com/owner/repo#7",
      workId: "first",
      associations: [
        { workId: "first", threadId: "tot-thread" },
        { workId: "second", threadId: "tot-thread" },
      ],
    },
  ] as never);
  await f.run({ action: "unlink", taskId: "first", url: url(7) });
  const [card] = f.store.get("pull-request-cards", []);
  assert.deepEqual(
    [card.workId, card.associations?.map((link) => link.workId)],
    ["second", ["second"]],
  );
  await f.run({ action: "unlink", taskId: "second", url: url(7) });
  assert.equal(f.store.get("pull-request-cards", []).length, 0);
  assert.equal(f.store.get("task-pr-links", []).length, 0);
});

test("a link needs a real task and a pull request URL", async (t) => {
  const f = fixture(t);
  await assert.rejects(
    f.run({ action: "link", taskId: "missing", url: url(1) }),
    /existing canonical task/,
  );
  await assert.rejects(
    f.run({ action: "link", taskId: "first", url: "https://github.com/owner/repo/issues/1" }),
    /pull request URL/,
  );
  assert.deepEqual(f.linked, []);
});

test("Tot Chat lists its own thread's links and records a new one through T3's supported link command", async (t) => {
  const f = coordinatorFixture(t, T3ChatCoordinator);
  f.store.set("chat-current-session", "chat");
  f.store.set("chat-session:chat", {
    id: "chat",
    backend: "tot-t3",
    epoch: "epoch",
    environmentId: "tot-env",
    projectId: "project",
    threadId: "tot-thread",
    state: "idle",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    selection: { providerId: "codex", modelId: "m", providerTitle: "C", modelTitle: "M" },
  } as never);
  const commands: Record<string, unknown>[] = [];
  t.mock.method(f.coordinator, "active", () => true);
  t.mock.method(f.coordinator.rpc, "request", async () => ({
    thread: {
      pullRequests: [
        {
          host: "github.com",
          repository: "owner/repo",
          number: 7,
          url: url(7),
          source: "agent",
          snapshot: {
            title: "Fix",
            state: "open",
            isDraft: false,
            headBranch: "a",
            baseBranch: "b",
          },
        },
      ],
    },
  }));
  t.mock.method(f.coordinator, "command", async (command: Record<string, unknown>) => {
    commands.push(command);
    return { sequence: 1 } as never;
  });
  const own = f.coordinator.ownPullRequests()!;
  assert.deepEqual(
    (await own.list()).map((pr) => [pr.number, pr.title, pr.state]),
    [[7, "Fix", "open"]],
  );
  await own.link({ host: "github.com", repository: "owner/repo", number: 8, url: url(8) });
  assert.deepEqual(
    [commands[0].type, commands[0].threadId, commands[0].number, commands[0].source],
    ["thread.pull-request.link", "tot-thread", 8, "agent"],
  );
  f.store.put("work", {
    id: "task",
    project_id: "project",
    coordinator_id: "tot",
    request: "Fix the layout",
    prompt: "",
    status: "completed",
    created_at: "2026-10-20",
    updated_at: "2026-10-20",
  });
  f.store.set("workers:task", [
    {
      threadId: "worker",
      runId: "done",
      environmentId: "tot-env",
      projectId: "project",
      status: "completed",
    },
  ]);
  const worker = nativeProjection({
    thread: nativeThread("worker", { projectId: "project" }),
    runs: [nativeRun("done", "worker", "completed")],
  });
  t.mock.method(f.coordinator.rpc, "request", async (_method: string, input: { threadId: string }) => {
    assert.equal(input.threadId, "worker");
    return worker;
  });
  const run = (action: "link" | "unlink", current = own) =>
    taskPullRequest(f.store, { action, taskId: "task", url: url(7) }, current, async () => {});
  const existingLink = { host: "github.com", repository: "owner/repo", number: 7, url: url(7) };
  const existing = { ...own, list: async () => [existingLink] as never };
  const offline = { ...existing, linkWorker: async (_task, _pr, options) => {
    options?.remember("worker", "done");
    throw new Error("Offline");
  } } satisfies OwnPullRequests;
  await run("link", offline);
  assert.equal(f.store.get("task-pr-links", [])[0].pendingWorkerLink?.workerId, "worker");
  await retryWorkerLinks(f.store, { ...existing, environmentId: "another-host" });
  assert.equal(commands.length, 1);
  await retryWorkerLinks(f.store, existing);
  assert.deepEqual(
    [commands[1].type, commands[1].threadId, commands[1].number],
    ["thread.pull-request.link", "worker", 7],
  );
  assert.deepEqual(f.store.get("task-pr-links", [])[0].workerLink, {
    threadId: "worker",
    environmentId: "tot-env",
  });
  await run("link", existing);
  assert.equal(commands.length, 2);
  await run("unlink", existing);
  assert.deepEqual(
    [commands[2].type, commands[2].threadId, commands[2].number],
    ["thread.pull-request.unlink", "worker", 7],
  );
  worker.thread.pullRequests = [
    { ...existingLink, source: "manual", linkedAt: "2026-10-20T00:00:00Z", snapshot: null, stack: null },
  ];
  await run("link", existing);
  await run("unlink", existing);
  assert.equal(commands.length, 3, "a native link created separately stays on the worker");
  worker.runs.push(nativeRun("new-scope", "worker", "completed", { ordinal: 2 }));
  worker.thread.pullRequests = [];
  await run("link", existing);
  assert.equal(commands.length, 3, "a newer unaccepted worker run does not get the old PR");
  await run("unlink", existing);
  f.store.set("workers:task", []);
  worker.thread.lineage.parentThreadId = "tot-project-bot:calendar";
  worker.thread.lineage.relationshipToParent = "subagent";
  worker.runs.at(-1)!.delegatedTaskId = "assignment";
  const child = {
    originId: "task", environmentId: "tot-env", threadId: "worker", projectId: "project",
    route: "child", taskId: "assignment", dispatch: "project-bot-delegate:assignment",
  } as const;
  bindActingFor(f.store, child);
  await run("link", existing);
  assert.equal(commands[3]?.threadId, "worker", "one exact project-bot child gets the task PR");
  await run("unlink", existing);
  bindActingFor(f.store, { ...child, threadId: "other" });
  await run("link", existing);
  assert.equal(commands.length, 5, "multiple children are never guessed from the task name");
});

test("unlinking the last explicit task keeps a separate worker's accepted link", async t => {
  const f = fixture(t);
  await f.run({ action: "link", taskId: "first", url: url(7) });
  f.store.set("pull-request-cards", [{
    id: "github.com/owner/repo#7", workId: "first", linkedThreadId: "tot-thread",
    associations: [
      { workId: "first", threadId: "tot-thread", environmentId: "tot-env" },
      { workId: "second", threadId: "worker", environmentId: "tot-env" },
    ],
  }] as never);
  await f.run({ action: "unlink", taskId: "first", url: url(7) });
  const card = f.store.get("pull-request-cards", [])[0];
  assert.equal(card?.workId, "second");
  assert.equal(card?.linkedThreadId, "worker");
  assert.equal(card?.linkedEnvironmentId, "tot-env");
  assert.deepEqual(card?.associations?.map(link => link.workId), ["second"]);
});
