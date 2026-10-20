import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { WorkerMcp } from "../src/chat/worker-mcp.ts";
import { NativeWebClient } from "../src/chat/web-client.ts";
import { showResultCards, rememberNativePullRequests } from "../src/chat/result-cards.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-native-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const session = {
    id: "session",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "thread",
    state: "idle",
    selection: {
      providerId: "codex",
      modelId: "model",
      runtimeMode: "approval-required",
      options: { reasoningEffort: "low" },
    },
  };
  store.set("chat-current-session", session.id);
  store.set("chat-session:session", session);
  store.set("chat-native-client-since", "2026-10-19T00:00:00Z");
  store.set("discovery", { projects: [{ id: "project", workspaceRoot: "/project" }] });
  store.set("connection", { environmentId: "regular", credentialId: "credential" });
  const chat = Object.create(T3ChatCoordinator.prototype);
  Object.assign(chat, {
    store,
    worker: { connection: () => ({ environmentId: "regular", credentialId: "credential" }) },
    notify() {},
  });
  return { store, chat, session };
}
const user = {
  id: "user",
  threadId: "thread",
  role: "user",
  createdBy: "user",
  creationSource: "web",
  runId: "run",
  text: "Investigate the bug",
  createdAt: "2026-10-19T01:00:00Z",
};

test("native intake is observed once, including steering, without dispatching another message", (t) => {
  const { store, chat } = fixture(t);
  chat.receiveRun({ id: "run", threadId: "thread", userMessageId: "user", status: "running" });
  chat.receiveMessage(user);
  chat.receiveRun({ id: "run", threadId: "thread", userMessageId: "user", status: "running" });
  chat.receiveMessage(user);
  chat.receiveMessage({
    ...user,
    id: "steer",
    text: "Use the existing thread",
    createdAt: "2026-10-19T01:00:02Z",
  });
  assert.equal(store.all("work").length, 2);
  assert.equal(chat.session().activeInputId, "steer");
  assert.equal(store.get("provider-input:steer").delivery, "steer");
  assert.equal(store.get("work-source:steer").primaryMessageId, "user");
  chat.receiveMessage({
    id: "answer",
    threadId: "thread",
    role: "assistant",
    runId: "run",
    text: "Here is the result",
    streaming: true,
    createdAt: "2026-10-19T01:00:03Z",
  });
  const id = "tot-chat-message:tot:answer";
  assert.equal(store.all("messages", "id=?", id)[0].work_id, "user");
  chat.receiveMessage({
    id: "answer",
    threadId: "thread",
    role: "assistant",
    runId: "run",
    text: "Here is the result.",
    streaming: false,
    createdAt: "2026-10-19T01:00:03Z",
  });
  assert.equal(store.all("messages", "id=?", id)[0].work_id, "user");
  assert.equal(store.get("chat-intake:user"), null);
});

test("native selection retains the exact model options; old or non-user messages cannot create work", (t) => {
  const { store, chat } = fixture(t);
  chat.observeNativeSelection({
    id: "thread",
    runtimeMode: "approval-required",
    modelSelection: {
      instanceId: "cursor",
      model: "cursor-model",
      options: [{ id: "effort", value: "high" }],
    },
  });
  assert.equal(chat.session().selection.providerId, "cursor");
  assert.deepEqual(chat.session().selection.options, { effort: "high" });
  chat.adoptNativeMessage({ ...user, createdAt: "2026-10-18T01:00:00Z" });
  chat.adoptNativeMessage({ ...user, createdBy: "agent" });
  assert.equal(store.all("work").length, 0);
});

test("regular MCP schemas and launch inputs are reused; caller model inheritance and acceptance remain exact", async (t) => {
  const { store, chat, session } = fixture(t),
    calls = [];
  chat.adoptNativeMessage(user);
  const descriptor = {
    name: "t3_thread_launch",
    inputSchema: { type: "object", properties: { workspaceStrategy: { type: "object" } } },
  };
  chat.source = () => ({
    verify: async () => ({
      thread: { runtimeMode: "approval-required" },
      provenance: { workId: "user", environmentId: "tot", threadId: "thread", runId: "run" },
    }),
    assertCurrent() {},
  });
  chat.worker.rpc = async (method: string, input) => {
    if (method === "tools/list") return { tools: [descriptor] };
    calls.push(input);
    return {
      structuredContent: {
        threadId: "worker",
        projectId: "project",
        runId: "worker-run",
        status: "preparing",
      },
      content: [],
    };
  };
  chat.worker.call = async () => ({ runtimeMode: "approval-required" });
  const bridge = new WorkerMcp(chat),
    binding = { workId: "user", sourceWorkId: "user", coordinatorRunId: "run" };
  assert.equal((await bridge.tools())[0], descriptor);
  const input = {
    projectId: "project",
    title: "Investigate",
    message: "Find the bug",
    workspaceStrategy: {
      type: "worktree",
      branch: "fix/bug",
      baseRef: "main",
      startFromOrigin: false,
    },
  };
  const accepted = await bridge.call(binding, descriptor.name, input);
  await bridge.call(binding, descriptor.name, input);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].arguments.workspaceStrategy, input.workspaceStrategy);
  assert.deepEqual(calls[0].arguments.modelSelection, chat.modelSelection(session.selection));
  assert.equal(store.get("workers:user")[0].runId, accepted.structuredContent.runId);
  await assert.rejects(
    bridge.call(binding, descriptor.name, { ...input, runtimeMode: "full-access" }),
    /exceeds/,
  );
});

test("lost native acceptance cannot be retried as a second launch", async (t) => {
  const { chat } = fixture(t);
  chat.adoptNativeMessage(user);
  chat.source = () => ({
    verify: async () => ({
      thread: { runtimeMode: "approval-required" },
      provenance: { environmentId: "tot" },
    }),
    assertCurrent() {},
  });
  chat.worker.call = async () => ({ runtimeMode: "approval-required" });
  let launches = 0;
  chat.worker.rpc = async (method: string) => {
    if (method === "tools/list") return { tools: [{ name: "t3_thread_launch" }] };
    launches++;
    throw new Error("connection lost");
  };
  const bridge = new WorkerMcp(chat),
    binding = { workId: "user", sourceWorkId: "user", coordinatorRunId: "run" };
  await assert.rejects(
    bridge.call(binding, "t3_thread_launch", { projectId: "project" }),
    /connection lost/,
  );
  await assert.rejects(
    bridge.call(binding, "t3_thread_launch", { projectId: "project", message: "retry" }),
    /uncertain/,
  );
  assert.equal(launches, 1);
});

test("native follow-ups retain the original assignment and returned run without requiring a project in the send result", async (t) => {
  const { store, chat } = fixture(t);
  chat.adoptNativeMessage(user);
  store.set("workers:user", [
    {
      threadId: "worker",
      runId: "old-run",
      projectId: "project",
      environmentId: "regular",
      status: "running",
    },
  ]);
  chat.adoptNativeMessage({
    ...user,
    id: "correction",
    createdAt: "2026-10-19T01:00:02Z",
    text: "Fix the same bug",
  });
  // A retained correction may already reference the same original assignment.
  store.set("workers:correction", [
    {
      threadId: "worker",
      runId: "old-run",
      projectId: "project",
      environmentId: "regular",
      assignmentWorkId: "user",
    },
  ]);
  chat.source = () => ({
    verify: async () => ({
      thread: { runtimeMode: "approval-required" },
      provenance: { environmentId: "tot" },
    }),
    assertCurrent() {},
  });
  let sends = 0;
  chat.worker.call = async () => ({
    thread: { threadId: "worker", projectId: "project", latestRunId: "old-run", status: "running" },
  });
  chat.worker.rpc = async (method: string) =>
    method === "tools/list"
      ? { tools: [{ name: "t3_thread_send" }] }
      : (sends++,
        {
          structuredContent: {
            threadId: "worker",
            runId: "new-run",
            delivery: "queued",
            status: "queued",
          },
        });
  const bridge = new WorkerMcp(chat),
    binding = { workId: "correction", sourceWorkId: "correction", coordinatorRunId: "run" };
  const args = { threadId: "worker", message: "Fix the same bug" };
  await bridge.call(binding, "t3_thread_send", args);
  await bridge.call(binding, "t3_thread_send", args);
  assert.equal(sends, 1);
  assert.equal(store.get("workers:user")[0].projectId, "project");
  assert.equal(store.get("workers:user")[0].runId, "new-run");
  assert.equal(store.get("workers:correction")[0].runId, "old-run");
  assert.equal(store.get("goal:user").ownerWorkId, "user");
  assert.equal(store.get("work-goal:correction"), "user");
});

test("notifications cannot launch new work or resume a stopped owner through native MCP", async (t) => {
  const { store, chat } = fixture(t);
  chat.adoptNativeMessage(user);
  store.set("work-kind:user", "provider-control");
  chat.source = () => ({
    verify: async () => ({ thread: { runtimeMode: "approval-required" }, provenance: {} }),
    assertCurrent() {},
  });
  chat.worker.rpc = async () => ({
    tools: [{ name: "t3_thread_launch" }, { name: "t3_thread_send" }],
  });
  const bridge = new WorkerMcp(chat),
    binding = { workId: "user", sourceWorkId: "user", coordinatorRunId: "run" };
  await assert.rejects(
    bridge.call(binding, "t3_thread_launch", { projectId: "project" }),
    /notification/,
  );
  store.set("work-kind:user", "user");
  store.set("workers:user", [
    {
      threadId: "worker",
      runId: "old-run",
      projectId: "project",
      environmentId: "regular",
      status: "interrupted",
    },
  ]);
  chat.worker.call = async () => ({
    thread: {
      threadId: "worker",
      projectId: "project",
      latestRunId: "old-run",
      status: "interrupted",
    },
  });
  await assert.rejects(
    bridge.call(binding, "t3_thread_send", { threadId: "worker", message: "continue" }),
    /stopped/,
  );
});

test("PR evidence is retained without automatically inserting timeline cards", (t) => {
  const { store, chat } = fixture(t);
  const pr = {
    host: "github.com",
    repository: "owner/repo",
    number: 1,
    url: "https://github.com/owner/repo/pull/1",
    state: "open",
    isDraft: true,
  };
  rememberNativePullRequests(store, chat.worker, "user", "worker", {
    structuredContent: { pullRequests: [pr] },
  });
  assert.equal(store.get("pull-request-cards")[0].source, "t3_snapshot");
  assert.equal(store.get("chat-card-display:user"), null);
  const result = showResultCards(store, chat.worker, "ask-again", { kind: "all", url: pr.url });
  assert.equal(result.pullRequests.length, 1);
  assert.deepEqual(result.releases, []);
  assert.equal(store.get("chat-card-display:ask-again").pullRequests[0], "github.com/owner/repo#1");
});

test("native browser transport requires its authorized cookie and observes device revocation", async (t) => {
  const { store, chat, session } = fixture(t);
  store.set("chat-t3-runtime", { environmentId: "tot" });
  let active = true;
  const device = {
    deviceId: "device",
    scopes: [
      "read",
      "chat:write",
      "agents:operate",
      "approvals:answer",
      "settings:write",
      "t3:connect",
      "work:manage",
    ],
  };
  chat.active = () => true;
  chat.refreshInstructions = async () => {};
  chat.rpc = {
    browserSession: async () => ({
      cookies: ["native-cookie=opaque; HttpOnly; Path=/; SameSite=Lax"],
      expiresAt: new Date(Date.now() + 10000).toISOString(),
    }),
  };
  const bridge = new NativeWebClient(
    store,
    chat,
    { active: () => active, devices: () => [device] },
    new Set(["https://tot.example"]),
  );
  t.after(() => bridge.close());
  assert.throws(() => bridge.check({ headers: {} }), /authorized/);
  await assert.rejects(
    bridge.bootstrap({ headers: {} }, {}, { device: { ...device, scopes: ["read"] } }),
    /permissions/,
  );
  const headers = {};
  const result = await bridge.bootstrap(
    { headers: {} },
    {
      setHeader: (name: string | number, value) => {
        headers[name] = value;
      },
    },
    { device },
  );
  assert.equal(result.threadId, session.threadId);
  assert.ok(headers["set-cookie"][0].includes("HttpOnly"));
  const request = { headers: { cookie: "native-cookie=opaque", origin: "https://tot.example" } };
  assert.ok(bridge.check(request));
  assert.throws(
    () => bridge.check({ headers: { ...request.headers, origin: "https://other.example" } }),
    /same-origin/,
  );
  active = false;
  assert.throws(() => bridge.check(request), /authorized/);
});

test("interleaved projects route selected accepted feedback to independent owners and return to the earlier request", async (t) => {
  const { prepareDeveloperBrief } = await import("../src/chat/developer-brief.ts");
  const { store, chat } = fixture(t),
    calls = [];
  chat.adoptNativeMessage(user);
  chat.adoptNativeMessage({
    ...user,
    id: "hapstack",
    text: "Change Hapstack version policy",
    createdAt: "2026-10-19T01:00:02Z",
  });
  store.set("discovery", { projects: [{ id: "project" }, { id: "hapstack-project" }] });
  chat.source = () => ({
    verify: async () => ({
      thread: { runtimeMode: "approval-required" },
      provenance: { environmentId: "tot" },
    }),
    assertCurrent() {},
  });
  chat.worker.call = async () => ({ runtimeMode: "approval-required" });
  chat.worker.rpc = async (method: string, input) => {
    if (method === "tools/list") return { tools: [{ name: "t3_thread_launch" }] };
    calls.push(input.arguments);
    return {
      structuredContent: {
        threadId: `${input.arguments.projectId}-worker`,
        projectId: input.arguments.projectId,
        runId: `${input.arguments.projectId}-run`,
        status: "running",
      },
    };
  };
  const bridge = new WorkerMcp(chat),
    binding = { workId: "hapstack", sourceWorkId: "hapstack", coordinatorRunId: "run" };
  for (const [id, projectId] of [
    ["hapstack", "hapstack-project"],
    ["user", "project"],
  ]) {
    const brief = prepareDeveloperBrief(store, chat.work("hapstack"), {
      projectId,
      feedbackIds: [id],
      intendedBehavior: `Fix ${projectId}`,
      context: "Keep each request independent.",
      acceptanceCriteria: ["Return the local result."],
    });
    await bridge.call(binding, "t3_thread_launch", {
      projectId,
      message: brief.message,
      title: `Fix ${projectId}`,
    });
  }
  assert.deepEqual(
    calls.map((call) => call.projectId),
    ["hapstack-project", "project"],
  );
  assert.equal(store.get("goal:user").projectId, "project");
  assert.equal(store.get("goal:hapstack").projectId, "hapstack-project");
  assert.equal(store.get("workers:user")[0].threadId, "project-worker");
  assert.equal(store.get("workers:hapstack")[0].threadId, "hapstack-project-worker");
  assert.throws(
    () =>
      prepareDeveloperBrief(store, chat.work("hapstack"), {
        feedbackIds: ["unaccepted"],
        intendedBehavior: "Wrong",
        context: "Wrong",
        acceptanceCriteria: ["Reject"],
      }),
    /accepted Tot turn/,
  );
});

test("terminal coordinator turns retain every steered assignment with unassessed workers", (t) => {
  const { store, chat } = fixture(t);
  chat.recover = () => {};
  chat.event = () => {};
  chat.receiveRun({ id: "run", threadId: "thread", userMessageId: "user", status: "running" });
  chat.receiveMessage(user);
  chat.receiveRun({ id: "run", threadId: "thread", userMessageId: "user", status: "running" });
  chat.receiveMessage({
    ...user,
    id: "steer",
    text: "Also fix Hapstack",
    createdAt: "2026-10-19T01:00:02Z",
  });
  store.set("workers:steer", [{ threadId: "worker", runId: "worker-run", status: "running" }]);
  chat.receiveRun({ id: "run", threadId: "thread", userMessageId: "user", status: "completed" });
  assert.equal(chat.work("steer").status, "waiting_for_workers");
  assert.equal(chat.work("user").status, "completed");
});

test("shared task release metadata supplies launch and agent labels without duplicate or cross-project versions", async (t) => {
  const { prepareDeveloperBrief } = await import("../src/chat/developer-brief.ts");
  const { agents } = await import("../src/agents.ts");
  const { versionedTitle, taskTarget } = await import("../src/task-target.ts");
  const { store, chat } = fixture(t),
    calls = [];
  chat.adoptNativeMessage({ ...user, text: "Fix Tot for 0.4.0-alpha.4. Keep it local." });
  const brief = prepareDeveloperBrief(store, chat.work("user"), {
    projectId: "project",
    targetVersion: "0.4.0-alpha.4",
    feedbackIds: ["user"],
    intendedBehavior: "Fix Tot",
    context: "Local alpha work.",
    acceptanceCriteria: ["Preserve gates."],
  });
  chat.source = () => ({
    verify: async () => ({
      thread: { runtimeMode: "approval-required" },
      provenance: { environmentId: "tot" },
    }),
    assertCurrent() {},
  });
  chat.worker.call = async () => ({ runtimeMode: "approval-required" });
  chat.worker.rpc = async (method: string, input) => {
    if (method === "tools/list") return { tools: [{ name: "t3_thread_launch" }] };
    calls.push(input.arguments);
    return {
      structuredContent: {
        threadId: "worker",
        projectId: "project",
        runId: "worker-run",
        status: "running",
      },
    };
  };
  await new WorkerMcp(chat).call(
    { workId: "user", sourceWorkId: "user", coordinatorRunId: "run" },
    "t3_thread_launch",
    { projectId: "project", title: "Harness fix", message: brief.message },
  );
  assert.equal(calls[0].title, "0.4.0-alpha.4 · Harness fix");
  store.set("discovery", {
    environmentId: "regular",
    checkedAt: new Date().toISOString(),
    projects: [
      { id: "project", title: "Tot" },
      { id: "other", title: "Other" },
    ],
  });
  const t3 = {
    connection: () => ({ environmentId: "regular" }),
    call: async (name: string, input: { projectId: string }) => {
      if (name === "t3_thread_list")
        return {
          threads: [
            {
              threadId: input.projectId === "project" ? "worker" : "other-worker",
              title: input.projectId === "project" ? "Harness fix" : "Other fix",
              status: "running",
              latestRunId: "worker-run",
            },
          ],
        };
      return {
        thread: { status: "running" },
        recentRuns: [{ runId: "worker-run", status: "running" }],
      };
    },
  };
  const first = await agents(t3, store),
    second = await agents(t3, store);
  assert.equal(first.agents.find((agent) => agent.threadId === "worker").title, calls[0].title);
  assert.equal(
    second.agents.find((agent) => agent.threadId === "worker").targetVersion,
    "0.4.0-alpha.4",
  );
  assert.equal(first.agents.find((agent) => agent.threadId === "other-worker").title, "Other fix");
  assert.equal(taskTarget(store, "user", "other"), null);
  assert.equal(versionedTitle(calls[0].title, "0.4.0-alpha.4"), calls[0].title);
  assert.equal(versionedTitle("Review 2.1.0-beta.2", "0.4.0-alpha.4"), "Review 2.1.0-beta.2");
  assert.throws(
    () =>
      prepareDeveloperBrief(store, chat.work("user"), {
        projectId: "project",
        targetVersion: "9.9.9",
        intendedBehavior: "Fix Tot",
        context: "Local",
        acceptanceCriteria: ["No guessing"],
      }),
    /Never invent/,
  );
});

test("native follow-up uses its exact accepted owner even when a goal points at a revision without workers", async (t) => {
  const { store, chat } = fixture(t);
  chat.adoptNativeMessage(user);
  store.set("workers:user", [
    {
      threadId: "worker",
      runId: "worker-run",
      projectId: "project",
      environmentId: "regular",
      status: "running",
      assignmentWorkId: "user",
    },
  ]);
  store.set("goal:user", {
    projectId: "project",
    ownerWorkId: "revision-without-workers",
    revisions: [],
  });
  store.put("work", { ...chat.work("user"), status: "completed" });
  store.set("provider-input:user", {
    ...store.get("provider-input:user"),
    phase: "terminal",
    status: "completed",
  });
  chat.source = () => ({
    verify: async () => ({ thread: { runtimeMode: "approval-required" }, provenance: {} }),
    assertCurrent() {},
  });
  chat.worker.call = async () => ({
    thread: {
      threadId: "worker",
      projectId: "project",
      latestRunId: "worker-run",
      activeRunId: "worker-run",
      status: "running",
    },
  });
  chat.worker.rpc = async (method: string) =>
    method === "tools/list"
      ? { tools: [{ name: "t3_thread_send" }] }
      : { structuredContent: { threadId: "worker", runId: "worker-run", status: "running" } };
  const result = await new WorkerMcp(chat).call(
    { workId: "user", sourceWorkId: "user", coordinatorRunId: "run" },
    "t3_thread_send",
    { threadId: "worker", message: "Continue the exact task." },
  );
  assert.equal(result.structuredContent.threadId, "worker");
  assert.equal(store.get("goal:user").ownerWorkId, "user");
  assert.equal(chat.work("user").status, "waiting_for_workers");
});

test("an earlier accepted request can be assessed in the same live native turn without historical authority", async (t) => {
  const { store, chat } = fixture(t);
  chat.active = () => true;
  chat.synchronized = true;
  chat.recover = () => {};
  chat.event = () => {};
  chat.receiveRun({ id: "run", threadId: "thread", userMessageId: "user", status: "running" });
  chat.receiveMessage(user);
  chat.receiveRun({ id: "run", threadId: "thread", userMessageId: "user", status: "running" });
  chat.receiveMessage({
    ...user,
    id: "hapstack",
    text: "Then update Hapstack",
    createdAt: "2026-10-19T01:00:02Z",
  });
  store.set("workers:user", [
    {
      threadId: "worker",
      runId: "worker-run",
      projectId: "project",
      environmentId: "regular",
      status: "completed",
    },
  ]);
  chat.worker.call = async () => ({
    thread: {
      threadId: "worker",
      projectId: "project",
      latestRunId: "worker-run",
      activeRunId: null,
      pendingRequestCount: 0,
    },
    recentRuns: [{ runId: "worker-run", status: "completed" }],
  });
  const binding = { workId: "user", sourceWorkId: "hapstack", coordinatorRunId: "run" };
  const source = store.get("work-source:user");
  for (const patch of [
    { epoch: "old" },
    { threadId: "other" },
    { primaryMessageId: "different" },
  ]) {
    store.set("work-source:user", { ...source, ...patch });
    assert.throws(() => chat.source(binding), /ownership transfer/);
  }
  store.set("work-source:user", source);
  store.set("stop:user", true);
  assert.throws(() => chat.source(binding), /exact active/);
  store.set("stop:user", false);
  const outcome = await chat.tool("session", "tot_outcome", {
    workId: "user",
    status: "completed",
    evidence: "Verified the local Tot result. No shipment.",
  });
  assert.equal(outcome.status, "completed");
  assert.equal(chat.work("user").status, "completed");
  assert.equal(chat.work("hapstack").status, "running");
  assert.throws(() => chat.source(binding), /ownership transfer/);
});

test("returning to a prior worker never reassigns the current request from another project", async (t) => {
  const { store, chat } = fixture(t);
  chat.adoptNativeMessage(user);
  chat.adoptNativeMessage({
    ...user,
    id: "hapstack",
    text: "Update Hapstack",
    createdAt: "2026-10-19T01:00:02Z",
  });
  store.set("workers:user", [
    {
      threadId: "worker",
      runId: "worker-run",
      projectId: "project",
      environmentId: "regular",
      status: "running",
      assignmentWorkId: "user",
    },
  ]);
  store.set("goal:hapstack", {
    projectId: "hapstack-project",
    ownerWorkId: "hapstack",
    revisions: [{ workId: "hapstack" }],
  });
  store.set("work-goal:hapstack", "hapstack");
  chat.source = () => ({
    verify: async () => ({ thread: { runtimeMode: "approval-required" }, provenance: {} }),
    assertCurrent() {},
  });
  chat.worker.call = async () => ({
    thread: {
      threadId: "worker",
      projectId: "project",
      latestRunId: "worker-run",
      status: "running",
    },
  });
  chat.worker.rpc = async (method: string) =>
    method === "tools/list"
      ? { tools: [{ name: "t3_thread_send" }] }
      : { structuredContent: { threadId: "worker", runId: "worker-run", status: "running" } };
  await new WorkerMcp(chat).call(
    { workId: "hapstack", sourceWorkId: "hapstack", coordinatorRunId: "run" },
    "t3_thread_send",
    { threadId: "worker", message: "Continue the earlier Tot task." },
  );
  assert.equal(store.get("work-goal:hapstack"), "hapstack");
  assert.equal(store.get("goal:hapstack").projectId, "hapstack-project");
  assert.equal(store.get("goal:user").projectId, "project");
});

test("native routing reuses a selected unfinished owner and rejects an independent launch for the same task", async (t) => {
  const { store, chat } = fixture(t);
  chat.adoptNativeMessage(user);
  store.set("workers:user", [
    {
      threadId: "worker",
      runId: "old-run",
      projectId: "project",
      environmentId: "regular",
      status: "running",
    },
  ]);
  chat.adoptNativeMessage({
    ...user,
    id: "followup",
    text: 'Keep the same fix scoped\n<tot-task-reference>{"taskId":"user"}</tot-task-reference>',
  });
  chat.source = () => ({
    verify: async () => ({
      thread: { runtimeMode: "approval-required" },
      provenance: { environmentId: "tot" },
    }),
    assertCurrent() {},
  });
  const calls = [];
  chat.worker.call = async () => ({
    thread: { threadId: "worker", projectId: "project", latestRunId: "old-run", status: "running" },
  });
  chat.worker.rpc = async (method, input) =>
    method === "tools/list"
      ? { tools: [{ name: "t3_thread_launch" }, { name: "t3_thread_send" }] }
      : (calls.push(input),
        { structuredContent: { threadId: "worker", runId: "new-run", status: "running" } });
  const bridge = new WorkerMcp(chat),
    binding = { workId: "followup", sourceWorkId: "followup", coordinatorRunId: "run" };
  await assert.rejects(
    bridge.call(binding, "t3_thread_launch", { projectId: "project", message: "Duplicate" }),
    /unfinished canonical task/,
  );
  await bridge.call(binding, "t3_thread_send", {
    threadId: "worker",
    message: "Keep the same fix scoped",
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "t3_thread_send");
  assert.match(calls[0].arguments.clientRequestId, /^tot-send-/);
  assert.equal(store.get("work-goal:followup"), "user");
  assert.equal(chat.work("followup").request, "Keep the same fix scoped");
});
