import { ownerRequestId, requestProgress } from "../src/request-owner.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { T3 } from "../src/t3.ts";
import { Pairing } from "../src/pairing.ts";
import type { PairedDevice } from "../src/shared/pairing.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import { isRecord } from "../src/shared/json.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { nativeMessage, nativeRun, nativeThread } from "./fixtures/native-projection.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { prepareDeveloperBrief } from "../src/chat/developer-brief.ts";
import { seedTaskEvidence } from "./fixtures/task-evidence.ts";
import { workerForCapability } from "../src/worker-capability.ts";
import { WorkerMcp } from "../src/chat/worker-mcp.ts";
import { NativeWebClient } from "../src/chat/web-client.ts";
import { showResultCards, rememberNativePullRequests } from "../src/chat/result-cards.ts";
import { memoryProfile } from "../src/personal-memory.ts";

function fixture(t: test.TestContext) {
  const { store, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  const session: ChatProviderSession = {
    backend: "tot-t3",
    projectId: "project",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    id: "session",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "thread",
    state: "idle",
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelTitle: "Model",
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
  return { store, chat, session };
}
const prepared = (chat: T3ChatCoordinator, id: string, goal: string, projectId = "project") =>
  prepareDeveloperBrief(chat.store, chat.work(id), {
    projectId,
    feedbackIds: [id],
    intendedBehavior: goal,
    context: "Continue only the selected accepted request.",
    acceptanceCriteria: ["Return the scoped result."],
  }).message;
const user = nativeMessage("user", {
  id: "user",
  threadId: "thread",
  role: "user",
  createdBy: "user",
  creationSource: "web",
  runId: "run",
  text: "Investigate the bug",
  createdAt: "2026-10-19T01:00:00Z",
});

test("native intake is observed once, including steering, without dispatching another message", (t) => {
  const { store, chat } = fixture(t);
  chat.receiveRun(
    nativeRun("run", "thread", "running", {
      id: "run",
      threadId: "thread",
      userMessageId: "user",
      status: "running",
    }),
  );
  chat.receiveMessage(user);
  chat.receiveRun(
    nativeRun("run", "thread", "running", {
      id: "run",
      threadId: "thread",
      userMessageId: "user",
      status: "running",
    }),
  );
  chat.receiveMessage(user);
  chat.receiveMessage(
    nativeMessage("steer", {
      ...user,
      id: "steer",
      text: "Use the existing thread",
      createdAt: "2026-10-19T01:00:02Z",
    }),
  );
  assert.equal(store.all("work").length, 2);
  assert.equal(chat.requireSession().activeInputId, "steer");
  assert.equal(store.get("provider-input:steer")?.delivery, "steer");
  assert.equal(store.get("work-source:steer")?.primaryMessageId, "user");
  chat.receiveMessage(
    nativeMessage("answer", {
      id: "answer",
      threadId: "thread",
      role: "assistant",
      runId: "run",
      text: "Here is the result",
      streaming: true,
      createdAt: "2026-10-19T01:00:03Z",
    }),
  );
  const id = "tot-chat-message:tot:answer";
  assert.equal(store.all("messages", "id=?", id)[0].work_id, "user");
  chat.receiveMessage(
    nativeMessage("answer", {
      id: "answer",
      threadId: "thread",
      role: "assistant",
      runId: "run",
      text: "Here is the result.",
      streaming: false,
      createdAt: "2026-10-19T01:00:03Z",
    }),
  );
  assert.equal(store.all("messages", "id=?", id)[0].work_id, "user");
  assert.equal(store.get("chat-intake:user"), null);
});

test("Main saves a weather default from the user's steering message on the same run", (t) => {
  const { store, chat } = fixture(t);
  chat.receiveRun(nativeRun("run", "thread", "running", { userMessageId: "user" }));
  chat.receiveMessage(user);
  const answer = nativeMessage("answer", {
    id: "answer", threadId: "thread", role: "assistant", runId: "run", streaming: true,
    createdAt: "2026-10-19T01:00:01Z", text: "I’ll",
  });
  chat.receiveMessage(answer);
  const preference = "Use Boise as my default city for weather.";
  chat.receiveMessage(nativeMessage("steer", {
    ...user, id: "steer", text: preference, createdAt: "2026-10-19T01:00:02Z",
  }));
  chat.receiveMessage({
    ...answer, streaming: false, updatedAt: "2026-10-19T01:00:03Z",
    text: "I’ll use that default.\n<tot-facts>" + JSON.stringify([
      { key: "weather.location", category: "preference", value: "Boise", evidence: preference },
    ]) + "</tot-facts>",
  });
  assert.deepEqual(memoryProfile(store, { query: "weather.location" }).facts.map((fact) =>
    [fact.value, fact.source.reference]), [["Boise", "steer:answer"]]);
});

test("native selection retains the exact model options; old or non-user messages cannot create work", (t) => {
  const { store, chat } = fixture(t);
  chat.observeNativeSelection(
    nativeThread("thread", {
      id: "thread",
      runtimeMode: "approval-required",
      modelSelection: {
        instanceId: "cursor",
        model: "cursor-model",
        options: [{ id: "effort", value: "high" }],
      },
    }),
  );
  assert.equal(chat.requireSession().selection.providerId, "cursor");
  assert.deepEqual(chat.requireSession().selection.options, { effort: "high" });
  chat.adoptNativeMessage(nativeMessage("user", { ...user, createdAt: "2026-10-18T01:00:00Z" }));
  chat.adoptNativeMessage(nativeMessage("user", { ...user, createdBy: "agent" }));
  assert.equal(store.all("work").length, 0);
});

test("regular MCP schemas and launch inputs are reused; caller model inheritance and acceptance remain exact", async (t) => {
  const { store, chat, session } = fixture(t),
    calls: Record<string, unknown>[] = [];
  chat.adoptNativeMessage(user);
  const descriptor = {
    name: "t3_thread_launch",
    inputSchema: { type: "object", properties: { workspaceStrategy: { type: "object" } } },
  };
  t.mock.method(chat, "source", () => ({
    verify: async () => ({
      thread: { runtimeMode: "approval-required" },
      provenance: { workId: "user", environmentId: "tot", threadId: "thread", runId: "run" },
    }),
    assertCurrent() {},
  }));
  t.mock.method(chat.worker, "rpc", async (method: string, input: Record<string, unknown>) => {
    if (method === "tools/list") return { tools: [descriptor] };
    assert.ok(isRecord(input.arguments));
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
  });
  t.mock.method(chat.worker, "call", async (name: string, args: { projectId?: string }) =>
    name === "t3_project_read"
      ? {
          id: args.projectId,
          workspaceRoot: args.projectId === "hapstack-project" ? "/hapstack" : "/project",
        }
      : { runtimeMode: "approval-required" },
  );
  const bridge = new WorkerMcp(chat),
    binding = { workId: "user", sourceWorkId: "user", coordinatorRunId: "run" };
  assert.deepEqual(
    ((await bridge.tools())[0].inputSchema?.properties as any)?.workspaceStrategy,
    descriptor.inputSchema.properties.workspaceStrategy,
  );
  const input = {
    projectId: "project",
    title: "Investigate",
    message: prepared(chat, "user", "Find the bug"),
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
  assert.ok(isRecord(calls[0].arguments));
  assert.deepEqual(calls[0].arguments.workspaceStrategy, input.workspaceStrategy);
  assert.deepEqual(calls[0].arguments.modelSelection, chat.modelSelection(session.selection));
  assert.ok(isRecord((accepted as any)?.structuredContent));
  assert.equal(store.get("workers:user", [])[0].runId, (accepted as any).structuredContent.runId);
  await assert.rejects(
    bridge.call(binding, descriptor.name, { ...input, runtimeMode: "full-access" }),
    /exceeds/,
  );
});

test("thread listings default to top-level conversations and child threads need an explicit opt-in", async (t) => {
  const { chat } = fixture(t),
    sent: Record<string, unknown>[] = [];
  chat.adoptNativeMessage(user);
  t.mock.method(chat, "source", () => ({
    verify: async () => ({
      thread: { runtimeMode: "approval-required" },
      provenance: { environmentId: "tot" },
    }),
    assertCurrent() {},
  }));
  t.mock.method(chat.worker, "rpc", async (method: string, input: Record<string, unknown>) => {
    if (method === "tools/list")
      return { tools: [{ name: "t3_thread_list", description: "List threads." }] };
    assert.ok(isRecord(input.arguments));
    sent.push(input.arguments);
    return { structuredContent: { threads: [], nextCursor: null }, content: [] };
  });
  const bridge = new WorkerMcp(chat),
    binding = { workId: "user", sourceWorkId: "user", coordinatorRunId: "run" };
  assert.match((await bridge.tools())[0].description ?? "", /top-level conversations/);
  await bridge.call(binding, "t3_thread_list", { projectId: "project", limit: 5 });
  await bridge.call(binding, "t3_thread_list", { projectId: "project", includeSubagents: null });
  await bridge.call(binding, "t3_thread_list", { projectId: "project", includeSubagents: true });
  assert.deepEqual(
    sent.map((args) => args.includeSubagents),
    [false, false, true],
  );
});

test("lost native acceptance cannot be retried as a second launch", async (t) => {
  const { chat } = fixture(t);
  chat.adoptNativeMessage(user);
  t.mock.method(chat, "source", () => ({
    verify: async () => ({
      thread: { runtimeMode: "approval-required" },
      provenance: { environmentId: "tot" },
    }),
    assertCurrent() {},
  }));
  t.mock.method(chat.worker, "call", async (name: string, args: { projectId?: string }) =>
    name === "t3_project_read"
      ? {
          id: args.projectId,
          workspaceRoot: args.projectId === "hapstack-project" ? "/hapstack" : "/project",
        }
      : { runtimeMode: "approval-required" },
  );
  let launches = 0;
  t.mock.method(chat.worker, "rpc", async (method: string) => {
    if (method === "tools/list") return { tools: [{ name: "t3_thread_launch" }] };
    launches++;
    throw new Error("connection lost");
  });
  const bridge = new WorkerMcp(chat),
    binding = { workId: "user", sourceWorkId: "user", coordinatorRunId: "run" };
  await assert.rejects(
    bridge.call(binding, "t3_thread_launch", {
      projectId: "project",
      message: prepared(chat, "user", "Find the bug"),
    }),
    /connection lost/,
  );
  await assert.rejects(
    bridge.call(binding, "t3_thread_launch", {
      projectId: "project",
      message: prepared(chat, "user", "Find the bug"),
    }),
    /uncertain/,
  );
  assert.equal(launches, 1);
});

test("native follow-ups retain the original assignment and returned run without requiring a project in the send result", async (t) => {
  const { store, chat } = fixture(t);
  store.set("connection", { ...store.get("connection")!, endpoint: "http://127.0.0.1:3773" });
  store.set("worker-gateway-seen", { at: "2026-10-25" });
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
  chat.adoptNativeMessage(
    nativeMessage("correction", {
      ...user,
      id: "correction",
      createdAt: "2026-10-19T01:00:02Z",
      text: "Fix the same bug",
    }),
  );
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
  t.mock.method(chat, "source", () => ({
    verify: async () => ({
      thread: { runtimeMode: "approval-required" },
      provenance: { environmentId: "tot" },
    }),
    assertCurrent() {},
  }));
  let sends = 0,
    sentMessage = "";
  t.mock.method(chat.worker, "call", async (name: string) =>
    name === "t3_project_read"
      ? { id: "project", workspaceRoot: "/project" }
      : {
          thread: {
            threadId: "worker",
            projectId: "project",
            latestRunId: "old-run",
            status: "running",
          },
        },
  );
  t.mock.method(
    chat.worker,
    "rpc",
    async (method: string, input: { arguments: { message: string } }) =>
      method === "tools/list"
        ? { tools: [{ name: "t3_thread_send" }] }
        : (sends++,
          (sentMessage = input.arguments.message),
          {
            structuredContent: {
              threadId: "worker",
              runId: "new-run",
              delivery: "queued",
              status: "queued",
            },
          }),
  );
  const bridge = new WorkerMcp(chat),
    binding = { workId: "correction", sourceWorkId: "correction", coordinatorRunId: "run" };
  const args = { threadId: "worker", message: prepared(chat, "correction", "Fix the same bug") };
  await bridge.call(binding, "t3_thread_send", args);
  await bridge.call(binding, "t3_thread_send", args);
  assert.equal(sends, 1);
  assert.equal(store.get("workers:user", [])[0].projectId, "project");
  assert.equal(store.get("workers:user", [])[0].runId, "new-run");
  assert.equal(store.get("workers:correction", [])[0].runId, "old-run");
  assert.equal(requestProgress(store, "user")?.ownerWorkId, "user");
  assert.equal(ownerRequestId(store, "correction"), "user");
  assert.equal(store.get("work-goal:correction"), null, "no mapping row is written");
  const token = sentMessage.match(/capability (totcap_[\w-]+)/)?.[1];
  assert.ok(token);
  assert.equal(workerForCapability(store, "regular", token, "worker").workId, "user");
});

test("notifications cannot launch new work or resume a stopped owner through native MCP", async (t) => {
  const { store, chat } = fixture(t);
  chat.adoptNativeMessage(user);
  store.set("work-kind:user", "provider-control");
  t.mock.method(chat, "source", () => ({
    verify: async () => ({ thread: { runtimeMode: "approval-required" }, provenance: {} }),
    assertCurrent() {},
  }));
  t.mock.method(chat.worker, "rpc", async () => ({
    tools: [{ name: "t3_thread_launch" }, { name: "t3_thread_send" }],
  }));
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
  t.mock.method(chat.worker, "call", async (name: string) =>
    name === "t3_project_read"
      ? { id: "project", workspaceRoot: "/project" }
      : {
          thread: {
            threadId: "worker",
            projectId: "project",
            latestRunId: "old-run",
            status: "interrupted",
          },
        },
  );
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
  assert.equal(store.get("pull-request-cards", [])[0].source, "t3_snapshot");
  assert.equal(store.get("chat-card-display:user"), null);
  const result = showResultCards(store, chat.worker, "ask-again", { kind: "all", url: pr.url });
  assert.equal(result.pullRequests.length, 1);
  assert.deepEqual(result.releases, []);
  assert.equal(
    store.get("chat-card-display:ask-again")?.pullRequests[0],
    "github.com/owner/repo#1",
  );
});

test("native browser transport requires its authorized cookie and observes device revocation", async (t) => {
  const { store, chat, session } = fixture(t);
  store.set("chat-t3-runtime", { environmentId: "tot" });
  let active = true;
  const device: PairedDevice = {
    instanceId: "tot",
    endpoint: "https://tot.example",
    origin: "https://tot.example",
    label: "Fixture",
    deviceLabel: "Fixture",
    createdAt: Date.now(),
    expiresAt: Date.now() + 60000,
    revokedAt: null,
    tokenHash: "fixture",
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
  t.mock.method(chat, "active", () => true);
  t.mock.method(chat, "refreshInstructions", async () => {});
  t.mock.method(chat.rpc, "browserSession", async () => ({
    cookies: ["native-cookie=opaque; HttpOnly; Path=/; SameSite=Lax"],
    expiresAt: new Date(Date.now() + 10000).toISOString(),
  }));
  const pairing = new Pairing(store, { endpoint: "https://tot.example", localOrigins: new Set() });
  t.mock.method(
    pairing,
    "active",
    (candidate: PairedDevice | null | undefined): candidate is PairedDevice =>
      active && !!candidate && candidate.deviceId === device.deviceId,
  );
  t.mock.method(pairing, "devices", () => [device]);
  const bridge = new NativeWebClient(store, chat, pairing, new Set(["https://tot.example"]));
  t.after(() => bridge.close());
  assert.throws(
    () => bridge.check({ headers: {} }),
    (error) =>
      error instanceof Error &&
      /authorized/.test(error.message) &&
      "status" in error &&
      error.status === 401,
  );
  const req = new IncomingMessage(new Socket());
  const res = Object.assign(new ServerResponse(req), { req });
  await assert.rejects(
    bridge.bootstrap(req, res, { device: { ...device, scopes: ["read"] } }),
    /permissions/,
  );
  const result = await bridge.bootstrap(req, res, { device });
  assert.equal(result.threadId, session.threadId);
  const cookies = res.getHeader("set-cookie");
  assert.ok(Array.isArray(cookies));
  assert.ok(cookies[0].includes("HttpOnly"));
  const request = { headers: { cookie: "native-cookie=opaque", origin: "https://tot.example" } };
  assert.ok(bridge.check(request));
  assert.throws(
    () => bridge.check({ headers: { ...request.headers, origin: "https://other.example" } }),
    /same-origin/,
  );
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now + 10001);
  assert.throws(
    () => bridge.check(request),
    (error) => error instanceof Error && "status" in error && error.status === 401,
  );
  clock.mock.restore();
  active = false;
  assert.throws(() => bridge.check(request), /authorized/);
});

test("interleaved projects route selected accepted feedback to independent owners and return to the earlier request", async (t) => {
  const { prepareDeveloperBrief } = await import("../src/chat/developer-brief.ts");
  const { store, chat } = fixture(t),
    calls: Record<string, unknown>[] = [];
  chat.adoptNativeMessage(user);
  chat.adoptNativeMessage(
    nativeMessage("hapstack", {
      ...user,
      id: "hapstack",
      text: "Change Hapstack version policy",
      createdAt: "2026-10-19T01:00:02Z",
    }),
  );
  store.set("discovery", {
    projects: [
      { id: "project", workspaceRoot: "/project" },
      { id: "hapstack-project", workspaceRoot: "/hapstack" },
    ],
  });
  t.mock.method(chat, "source", () => ({
    verify: async () => ({
      thread: { runtimeMode: "approval-required" },
      provenance: { environmentId: "tot" },
    }),
    assertCurrent() {},
  }));
  t.mock.method(chat.worker, "call", async (name: string, args: { projectId?: string }) =>
    name === "t3_project_read"
      ? {
          id: args.projectId,
          workspaceRoot: args.projectId === "hapstack-project" ? "/hapstack" : "/project",
        }
      : { runtimeMode: "approval-required" },
  );
  t.mock.method(chat.worker, "rpc", async (method: string, input: Record<string, unknown>) => {
    if (method === "tools/list") return { tools: [{ name: "t3_thread_launch" }] };
    assert.ok(isRecord(input.arguments) && typeof input.arguments.projectId === "string");
    calls.push(input.arguments);
    return {
      structuredContent: {
        threadId: `${input.arguments.projectId}-worker`,
        projectId: input.arguments.projectId,
        runId: `${input.arguments.projectId}-run`,
        status: "running",
      },
    };
  });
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
  assert.equal(requestProgress(store, "user")?.projectId, "project");
  assert.equal(requestProgress(store, "hapstack")?.projectId, "hapstack-project");
  assert.equal(store.get("workers:user", [])[0].threadId, "project-worker");
  assert.equal(store.get("workers:hapstack", [])[0].threadId, "hapstack-project-worker");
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
  t.mock.method(chat, "recover", () => {});
  t.mock.method(chat, "event", () => {});
  t.mock.method(chat, "refreshInstructions", async () => {});
  chat.receiveRun(
    nativeRun("run", "thread", "running", {
      id: "run",
      threadId: "thread",
      userMessageId: "user",
      status: "running",
    }),
  );
  chat.receiveMessage(user);
  chat.receiveRun(
    nativeRun("run", "thread", "running", {
      id: "run",
      threadId: "thread",
      userMessageId: "user",
      status: "running",
    }),
  );
  chat.receiveMessage(
    nativeMessage("steer", {
      ...user,
      id: "steer",
      text: "Also fix Hapstack",
      createdAt: "2026-10-19T01:00:02Z",
    }),
  );
  store.set("workers:steer", [{ threadId: "worker", runId: "worker-run", status: "running" }]);
  chat.receiveRun(
    nativeRun("run", "thread", "completed", {
      id: "run",
      threadId: "thread",
      userMessageId: "user",
      status: "completed",
    }),
  );
  assert.equal(chat.work("steer").status, "waiting_for_workers");
  // The first message was ordinary chat, not an accepted task, so its turn ending finishes it.
  assert.equal(chat.work("user").status, "completed");
});

test("shared task release metadata supplies launch and agent labels without duplicate or cross-project versions", async (t) => {
  const { prepareDeveloperBrief } = await import("../src/chat/developer-brief.ts");
  const { agents } = await import("../src/agents.ts");
  const { versionedTitle, taskTarget } = await import("../src/task-target.ts");
  const { store, chat } = fixture(t),
    calls: Record<string, unknown>[] = [];
  chat.adoptNativeMessage(
    nativeMessage("user", { ...user, text: "Fix Tot for 0.4.0-alpha.4. Keep it local." }),
  );
  const brief = prepareDeveloperBrief(store, chat.work("user"), {
    projectId: "project",
    targetVersion: "0.4.0-alpha.4",
    feedbackIds: ["user"],
    intendedBehavior: "Fix Tot",
    context: "Local alpha work.",
    acceptanceCriteria: ["Preserve gates."],
  });
  t.mock.method(chat, "source", () => ({
    verify: async () => ({
      thread: { runtimeMode: "approval-required" },
      provenance: { environmentId: "tot" },
    }),
    assertCurrent() {},
  }));
  t.mock.method(chat.worker, "call", async (name: string, args: { projectId?: string }) =>
    name === "t3_project_read"
      ? {
          id: args.projectId,
          workspaceRoot: args.projectId === "hapstack-project" ? "/hapstack" : "/project",
        }
      : { runtimeMode: "approval-required" },
  );
  t.mock.method(chat.worker, "rpc", async (method: string, input: Record<string, unknown>) => {
    if (method === "tools/list") return { tools: [{ name: "t3_thread_launch" }] };
    assert.ok(isRecord(input.arguments) && typeof input.arguments.projectId === "string");
    calls.push(input.arguments);
    return {
      structuredContent: {
        threadId: "worker",
        projectId: "project",
        runId: "worker-run",
        status: "running",
      },
    };
  });
  await new WorkerMcp(chat).call(
    { workId: "user", sourceWorkId: "user", coordinatorRunId: "run" },
    "t3_thread_launch",
    { projectId: "project", title: "Harness fix", message: brief.message },
  );
  assert.ok(typeof calls[0].title === "string");
  assert.equal(calls[0].title, "0.4.0-alpha.4 · Harness fix");
  store.set("discovery", {
    environmentId: "regular",
    checkedAt: new Date().toISOString(),
    projects: [
      { id: "project", title: "Tot", workspaceRoot: "/project" },
      { id: "other", title: "Other" },
    ],
  });
  const t3 = new T3(store);
  t.mock.method(t3, "call", async (name: string, input: { projectId: string }) => {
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
  });
  const first = await agents(t3, store),
    second = await agents(t3, store);
  assert.equal(first.agents.find((agent) => agent.threadId === "worker")?.title, calls[0].title);
  assert.equal(
    second.agents.find((agent) => agent.threadId === "worker")?.targetVersion,
    "0.4.0-alpha.4",
  );
  assert.equal(
    first.agents.find((agent) => agent.threadId === "other-worker"),
    undefined,
  );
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
  t.mock.method(chat, "source", () => ({
    verify: async () => ({ thread: { runtimeMode: "approval-required" }, provenance: {} }),
    assertCurrent() {},
  }));
  t.mock.method(chat.worker, "call", async (name: string) =>
    name === "t3_project_read"
      ? { id: "project", workspaceRoot: "/project" }
      : {
          thread: {
            threadId: "worker",
            projectId: "project",
            latestRunId: "worker-run",
            activeRunId: "worker-run",
            status: "running",
          },
        },
  );
  t.mock.method(chat.worker, "rpc", async (method: string) =>
    method === "tools/list"
      ? { tools: [{ name: "t3_thread_send" }] }
      : { structuredContent: { threadId: "worker", runId: "worker-run", status: "running" } },
  );
  const result = await new WorkerMcp(chat).call(
    { workId: "user", sourceWorkId: "user", coordinatorRunId: "run" },
    "t3_thread_send",
    { threadId: "worker", message: prepared(chat, "user", "Continue the exact task.") },
  );
  assert.ok(isRecord((result as any)?.structuredContent));
  assert.equal((result as any).structuredContent.threadId, "worker");
  assert.equal(requestProgress(store, "user")?.ownerWorkId, "user");
  assert.equal(chat.work("user").status, "waiting_for_workers");
});

test("an earlier accepted request can be assessed in the same live native turn without historical authority", async (t) => {
  const { store, chat } = fixture(t);
  t.mock.method(chat, "active", () => true);
  chat.synchronized = true;
  t.mock.method(chat, "recover", () => {});
  t.mock.method(chat, "event", () => {});
  chat.receiveRun(
    nativeRun("run", "thread", "running", {
      id: "run",
      threadId: "thread",
      userMessageId: "user",
      status: "running",
    }),
  );
  chat.receiveMessage(user);
  chat.receiveRun(
    nativeRun("run", "thread", "running", {
      id: "run",
      threadId: "thread",
      userMessageId: "user",
      status: "running",
    }),
  );
  chat.receiveMessage(
    nativeMessage("hapstack", {
      ...user,
      id: "hapstack",
      text: "Then update Hapstack",
      createdAt: "2026-10-19T01:00:02Z",
    }),
  );
  store.set("workers:user", [
    {
      threadId: "worker",
      runId: "worker-run",
      projectId: "project",
      environmentId: "regular",
      status: "completed",
    },
  ]);
  seedTaskEvidence(store, "user", store.get("workers:user")![0]);
  t.mock.method(chat.worker, "call", async (name: string) =>
    name === "t3_project_read"
      ? { id: "project", workspaceRoot: "/project" }
      : {
          thread: {
            threadId: "worker",
            projectId: "project",
            latestRunId: "worker-run",
            activeRunId: null,
            pendingRequestCount: 0,
          },
          recentRuns: [{ runId: "worker-run", status: "completed" }],
        },
  );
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
  assert.ok(outcome && typeof outcome === "object" && "status" in outcome);
  assert.equal(outcome.status, "completed");
  assert.equal(chat.work("user").status, "completed");
  assert.equal(chat.work("hapstack").status, "running");
  assert.throws(() => chat.source(binding), /ownership transfer/);
});

test("returning to a prior worker never reassigns the current request from another project", async (t) => {
  const { store, chat } = fixture(t);
  chat.adoptNativeMessage(user);
  chat.adoptNativeMessage(
    nativeMessage("hapstack", {
      ...user,
      id: "hapstack",
      text: "Update Hapstack",
      createdAt: "2026-10-19T01:00:02Z",
    }),
  );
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
  t.mock.method(chat, "source", () => ({
    verify: async () => ({ thread: { runtimeMode: "approval-required" }, provenance: {} }),
    assertCurrent() {},
  }));
  t.mock.method(chat.worker, "call", async (name: string) =>
    name === "t3_project_read"
      ? { id: "project", workspaceRoot: "/project" }
      : {
          thread: {
            threadId: "worker",
            projectId: "project",
            latestRunId: "worker-run",
            status: "running",
          },
        },
  );
  t.mock.method(chat.worker, "rpc", async (method: string) =>
    method === "tools/list"
      ? { tools: [{ name: "t3_thread_send" }] }
      : { structuredContent: { threadId: "worker", runId: "worker-run", status: "running" } },
  );
  await new WorkerMcp(chat).call(
    { workId: "hapstack", sourceWorkId: "hapstack", coordinatorRunId: "run" },
    "t3_thread_send",
    { threadId: "worker", message: prepared(chat, "user", "Continue the earlier Tot task.") },
  );
  assert.equal(store.get("work-goal:hapstack"), "hapstack");
  assert.equal(requestProgress(store, "hapstack")?.projectId, "hapstack-project");
  assert.equal(requestProgress(store, "user")?.projectId, "project");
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
  chat.adoptNativeMessage(
    nativeMessage("followup", {
      ...user,
      id: "followup",
      text: 'Keep the same fix scoped\n<tot-task-reference>{"taskId":"user"}</tot-task-reference>',
    }),
  );
  t.mock.method(chat, "source", () => ({
    verify: async () => ({
      thread: { runtimeMode: "approval-required" },
      provenance: { environmentId: "tot" },
    }),
    assertCurrent() {},
  }));
  const calls: Record<string, unknown>[] = [];
  t.mock.method(chat.worker, "call", async (name: string) =>
    name === "t3_project_read"
      ? { id: "project", workspaceRoot: "/project" }
      : {
          thread: {
            threadId: "worker",
            projectId: "project",
            latestRunId: "old-run",
            status: "running",
          },
        },
  );
  t.mock.method(chat.worker, "rpc", async (method: string, input: Record<string, unknown>) =>
    method === "tools/list"
      ? { tools: [{ name: "t3_thread_launch" }, { name: "t3_thread_send" }] }
      : (calls.push(input),
        { structuredContent: { threadId: "worker", runId: "new-run", status: "running" } }),
  );
  const bridge = new WorkerMcp(chat),
    binding = { workId: "followup", sourceWorkId: "followup", coordinatorRunId: "run" };
  await assert.rejects(
    bridge.call(binding, "t3_thread_launch", { projectId: "project", message: "Duplicate" }),
    /unfinished task.*accepted worker/,
  );
  await bridge.call(binding, "t3_thread_send", {
    threadId: "worker",
    message: prepared(chat, "followup", "Keep the same fix scoped"),
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "t3_thread_send");
  assert.ok(isRecord(calls[0].arguments) && typeof calls[0].arguments.clientRequestId === "string");
  assert.match(calls[0].arguments.clientRequestId, /^tot-send-/);
  assert.equal(ownerRequestId(store, "followup"), "user");
  assert.equal(store.get("work-goal:followup"), null, "no mapping row is written");
  assert.equal(chat.work("followup").request, "Keep the same fix scoped");
});

for (const invalid of [
  null,
  "epoch",
  "hold",
  "pending",
  "active",
  "foreign-item",
  "truncated",
  "stop",
  "changed",
  "permission",
  "later-completed",
  "later-failed",
  "later-foreign",
  "later-active",
  "later-pending",
  "later-queued",
  "later-unknown",
  "later-missing-original",
  "later-missing-latest",
])
  test(`a later user reconciles retained completion only (${invalid ?? "verified"})`, async (t) => {
    const { TaskLifecycle } = await import("../src/task-lifecycle.ts");
    const { store, chat } = fixture(t);
    t.mock.method(chat, "active", () => true);
    t.mock.method(chat, "recover", () => {});
    t.mock.method(chat, "event", () => {});
    chat.synchronized = true;
    const run = nativeRun("run", "thread", "running", { userMessageId: "user" });
    chat.receiveRun(run);
    chat.receiveMessage(user);
    chat.receiveRun(run);
    store.set("workers:user", [
      {
        threadId: "worker",
        runId: "worker-run",
        projectId: "project",
        environmentId: "regular",
        status: "completed",
      },
    ]);
    seedTaskEvidence(store, "user", store.get("workers:user")![0]);
    chat.receiveRun({ ...run, status: "completed" });
    const later = nativeMessage("later", {
      ...user,
      id: "later",
      runId: "later-run",
      text: "Reconcile completed work",
      createdAt: "2026-10-20T01:00:00Z",
    });
    const currentRun = nativeRun("later-run", "thread", "running", { userMessageId: "later" });
    chat.receiveRun(currentRun);
    chat.receiveMessage(later);
    chat.receiveRun(currentRun);
    chat.taskLifecycle = new TaskLifecycle(store, chat.worker);
    t.after(() => chat.taskLifecycle?.close());
    t.mock.method(chat.rpc, "request", async () => ({
      thread: { id: "thread" },
      runs: [currentRun],
    }));
    const accepted = store.get("workers:user");
    const source = store.get("work-source:user");
    if (invalid === "epoch") store.set("work-source:user", { ...source, epoch: "old" });
    if (invalid === "stop") store.set("stop:user", true);
    if (invalid === "hold")
      store.set("ordered-work", { items: [{ workId: "user", gate: "deferred" }] });
    t.mock.method(chat.worker, "call", async (name: string) => {
      if (name === "t3_pending_request_list")
        return { requestIds: ["pending", "later-pending"].includes(invalid ?? "") ? ["q"] : [] };
      if (name === "t3_queue_list") {
        if (invalid === "changed")
          store.set("workers:user", [{ ...accepted![0], runId: "changed" }]);
        return { items: invalid === "later-queued" ? [{}] : [], nextCursor: null };
      }
      return {
        thread: {
          threadId: "worker",
          projectId: "project",
          latestRunId: invalid?.startsWith("later-") ? "bootstrap-run" : "worker-run",
          activeRunId: ["active", "later-active"].includes(invalid ?? "") ? "worker-run" : null,
          pendingRequestCount: invalid === "permission" ? 1 : 0,
          settled: true,
        },
        recentRuns: [
          { runId: "worker-run", ordinal: 2, status: "completed" },
          ...(invalid?.startsWith("later-") && invalid !== "later-unknown"
            ? [
                {
                  runId: "bootstrap-run",
                  ordinal: 3,
                  status: invalid === "later-failed" ? "failed" : "completed",
                },
              ]
            : []),
        ],
        items: [
          {
            itemId: "bootstrap-result",
            runId: "bootstrap-run",
            sourceThreadId: invalid === "later-foreign" ? "foreign" : "worker",
            createdBy: "agent",
            type: "assistant_message",
            visibility: "local",
            text: "Completed authorized bootstrap",
            textTruncated: false,
            nextTextOffset: null,
          },
          {
            itemId: "result",
            runId: "worker-run",
            sourceThreadId: invalid === "foreign-item" ? "other" : "worker",
            createdBy: "agent",
            type: "assistant_message",
            visibility: "local",
            text: "Exact completed result",
            textTruncated: invalid === "truncated",
            nextTextOffset: null,
          },
        ],
      };
    });
    if (invalid === "later-completed")
      store.set("provider-outcome:user", {
        status: "completed",
        review: { kind: "decision", needs: "Old decision" },
      });
    const args = {
      workId: "user",
      status: "completed",
      evidence: "Inspected exact accepted terminal result",
      results: [{ threadId: "worker", runId: "worker-run", itemId: "result" }],
    };
    if (invalid?.startsWith("later-")) {
      if (invalid !== "later-missing-latest")
        args.results.push({
          threadId: "worker",
          runId: "bootstrap-run",
          itemId: "bootstrap-result",
        });
      if (invalid === "later-missing-original") args.results.shift();
    }
    if (invalid && invalid !== "later-completed") {
      await assert.rejects(chat.tool("session", "tot_outcome", args));
      assert.equal(store.get("provider-outcome:user"), null);
    } else {
      await assert.rejects(
        chat.tool("session", "tot_outcome", { ...args, results: undefined }),
        /ownership transfer/,
      );
      // An untyped caller may still send reconcileOutcome; the binding must reject it at runtime.
      const untypedBinding = {
        workId: "user",
        sourceWorkId: "later",
        coordinatorRunId: "later-run",
        reconcileOutcome: true,
      };
      assert.throws(() => chat.source(untypedBinding), /ownership transfer/);
      await chat.tool("session", "tot_outcome", args);
      assert.ok(store.get("provider-outcome:user")?.results?.[0].textHash);
      assert.equal(store.get("provider-outcome:user")?.review, null);
      assert.equal(chat.work("user").status, "completed");
      assert.deepEqual(store.get("workers:user"), accepted);
      assert.deepEqual(store.get("work-source:user"), source);
      assert.equal(chat.work("later").status, "running");
      assert.throws(
        () => chat.source({ workId: "user", sourceWorkId: "later", coordinatorRunId: "later-run" }),
        /ownership transfer/,
      );
    }
  });

for (const delivery of ["launch", "send"])
  test(`a paused README change can ${delivery} through its task and return to paused`, async (t) => {
    const { updateTaskActivity } = await import("../src/task-activity.ts");
    const { prepareDeveloperBrief } = await import("../src/chat/developer-brief.ts");
    const { workSummary } = await import("../src/work-summary.ts");
    const { TaskLifecycle } = await import("../src/task-lifecycle.ts");
    const { store, chat } = fixture(t);
    const request = "Change only the README logo and keep the rest paused";
    chat.receiveRun(nativeRun("run", "thread", "running", { userMessageId: "user" }));
    chat.receiveMessage(nativeMessage("user", { ...user, text: request }));
    chat.receiveRun(nativeRun("run", "thread", "running", { userMessageId: "user" }));
    store.put("work", {
      ...chat.work("user"),
      id: "readme",
      request: "Improve README",
      status: "blocked",
    });
    const changeThread = delivery === "send" ? "old-readme" : "readme-change";
    store.set("work-worker-environment:readme", "regular");
    const oldWorker = {
      threadId: "old-readme",
      runId: "old-run",
      projectId: "project",
      environmentId: "regular",
      status: "completed",
    };
    store.set("workers:readme", [oldWorker]);
    store.set("goal:readme", {
      workId: "readme",
      projectId: "project",
      title: "Improve README",
      version: 1,
      revisions: [],
      done: [],
      next: [],
    });
    store.set("ordered-work", {
      version: 1,
      items: [
        {
          id: "readme-hold",
          workId: "readme",
          title: "Improve README",
          gate: "deferred",
          revision: 1,
        },
      ],
    });
    const before = store.get("ordered-work");
    t.mock.method(chat, "source", () => ({
      verify: async () => ({
        thread: { runtimeMode: "approval-required" },
        provenance: { environmentId: "tot" },
      }),
      assertCurrent() {},
    }));
    const paused = {
      items: workSummary(store, [], Date.now(), true).items.filter((item) => item.id === "readme"),
    };
    assert.ok(paused && typeof paused === "object" && "items" in paused);
    assert.equal((paused.items as any).length, 1);
    assert.equal((paused.items as any)[0].id, "readme");
    assert.equal((paused.items as any)[0].state, "held");
    chat.worker.roles = { provider: chat } as never;
    await updateTaskActivity(
      store,
      chat.worker,
      { workId: "user", coordinatorRunId: "run" },
      {
        taskId: "readme",
        action: "amend",
        revision: 0,
        requestId: "amend-readme",
        evidence: request,
        reason: "Apply the logo change only.",
        changeScope: "Replace the obsolete README logo; leave all other README work paused.",
      },
    );
    chat.worker.roles = undefined;
    t.mock.method(chat.worker, "call", async (name: string) => {
      if (name === "t3_project_read") return { id: "project", workspaceRoot: "/project" };
      if (name === "t3_pending_request_list") return { requestIds: [] };
      if (name === "t3_queue_list") return { items: [], nextCursor: null };
      if (name === "t3_thread_read")
        return {
          thread: {
            threadId: "old-readme",
            projectId: "project",
            settled: delivery === "launch",
            latestRunId: "old-run",
            activeRunId: null,
            pendingRequestCount: 0,
            status: "completed",
          },
        };
      return { runtimeMode: "approval-required" };
    });
    let launches = 0;
    t.mock.method(chat.worker, "rpc", async (method: string) => {
      if (method === "tools/list")
        return { tools: [{ name: "t3_thread_launch" }, { name: "t3_thread_send" }] };
      launches++;
      return {
        structuredContent: {
          threadId: changeThread,
          runId: "change-run",
          projectId: "project",
          status: "running",
        },
      };
    });
    const brief = prepareDeveloperBrief(store, chat.work("user"), {
      projectId: "project",
      feedbackIds: ["user"],
      intendedBehavior: "Use the current README logo",
      context: "The existing README task remains paused.",
      acceptanceCriteria: ["Change only the requested logo."],
    });
    assert.match(brief.message, /Task readme remains paused/);
    const listed = {
      items: workSummary(store, [], Date.now(), true).items.filter((item) => item.id === "readme"),
    };
    assert.ok(listed && typeof listed === "object" && "items" in listed);
    assert.equal((listed.items as any)[0].id, "readme");
    assert.equal((listed.items as any)[0].label, "Applying change");
    const bridge = new WorkerMcp(chat),
      binding = { workId: "user", sourceWorkId: "user", coordinatorRunId: "run" };
    const args =
      delivery === "launch"
        ? { projectId: "project", title: "README logo correction", message: brief.message }
        : { threadId: "old-readme", message: brief.message };
    const tool = delivery === "launch" ? "t3_thread_launch" : "t3_thread_send";
    await bridge.call(binding, tool, args);
    await bridge.call(binding, tool, args);
    assert.equal(launches, 1);
    assert.equal(ownerRequestId(store, "user"), "readme");
    assert.equal(store.get("work-goal:user"), null, "no mapping row is written");
    assert.notEqual(requestProgress(store, "readme")?.ownerWorkId, "user");
    assert.deepEqual(store.get("workers:readme"), [oldWorker]);
    assert.equal(store.get("workers:user")?.[0].threadId, changeThread);
    assert.deepEqual(store.get("ordered-work"), before);
    assert.equal(
      workSummary(store).items.find((row) => row.id === "readme")?.label,
      "Applying change",
    );
    store.set("workers:user", [{ ...store.get("workers:user")![0], status: "completed" }]);
    const reads: string[] = [];
    t.mock.method(chat.worker, "call", async (name: string, input: { threadId: string }) => {
      if (name === "t3_project_read") return { id: "project", workspaceRoot: "/project" };
      if (name === "t3_pending_request_list") return { requestIds: [] };
      if (name === "t3_queue_list") return { items: [], nextCursor: null };
      reads.push(input.threadId);
      return {
        thread: {
          threadId: changeThread,
          projectId: "project",
          latestRunId: "change-run",
          pendingRequestCount: 0,
        },
        recentRuns: [{ runId: "change-run", status: "completed" }],
      };
    });
    const lifecycle = new TaskLifecycle(store, chat.worker);
    t.after(() => lifecycle.close());
    seedTaskEvidence(store, "user", store.get("workers:user")![0]);
    await lifecycle.verify("user", [], true);
    assert.deepEqual(reads, [changeThread]);
    await assert.rejects(lifecycle.verify("readme", [], true), /Retain task holds/);
    store.set("provider-outcome:user", {
      status: "completed",
      evidence: "Verified the requested logo correction.",
    });
    assert.equal(workSummary(store).items.find((row) => row.id === "readme")?.state, "held");
    const after = {
      items: workSummary(store, [], Date.now(), true).items.filter((item) => item.id === "readme"),
    };
    assert.ok(after && typeof after === "object" && "items" in after);
    assert.equal((after.items as any).length, 1);
    assert.equal((after.items as any)[0].id, "readme");
    assert.equal((after.items as any)[0].state, "held");
    assert.deepEqual(store.get("ordered-work"), before);
    assert.equal(store.get("task-lifecycle:readme"), null);
  });

test("PR cards preserve both exact asks across a second worker and repeated observations", (t) => {
  const { store, chat } = fixture(t);
  const pr = { host: "github.com", repository: "owner/repo", number: 42,
    url: "https://github.com/owner/repo/pull/42", state: "open" };
  for (const workId of ["first", "second", "second"])
    rememberNativePullRequests(store, chat.worker, workId, "worker-" + workId, {
      structuredContent: { pullRequests: [pr] },
    });
  assert.equal(store.get("pull-request-cards", []).length, 1);
  for (const workId of ["first", "second", "unrelated"]) {
    const result = showResultCards(store, chat.worker, "status", { assignmentWorkId: workId });
    assert.equal(result.pullRequests.length, workId === "unrelated" ? 0 : 1, workId);
  }
  assert.deepEqual(store.get("pull-request-cards", [])[0]!.associations?.map(item => item.workId), ["first", "second"]);
});

test("relinking an existing PR preserves live checks and keeps the host paired with the right ask", t => {
  const { store } = fixture(t);
  const pr = { host: "github.com", repository: "owner/repo", number: 8,
    url: "https://github.com/owner/repo/pull/8" };
  const original = { ...pr, id: "github.com/owner/repo#8", workId: "one", source: "github_live" as const,
    checkedAt: "2026-12-01", linkedEnvironmentId: "alpha", linkedThreadId: "same",
    state: "merged", checks: { passed: 2, total: 2, failed: 0, pending: 0 } };
  store.set("pull-request-cards", [original]);
  const connection = (environmentId: string) => ({ connection: () => ({ environmentId }) }) as never;
  rememberNativePullRequests(store, connection("beta"), "two", "same", {
    structuredContent: { pullRequests: [{ ...pr, state: "open" }, { ...pr, number: 9, source: "stack-dismissed" }] },
  });
  const cards = (host: string, workId: string) => showResultCards(store, connection(host), "display",
    { assignmentWorkId: workId }).pullRequests;
  assert.equal(cards("beta", "one").length + cards("alpha", "two").length, 0);
  assert.equal(cards("alpha", "one").length, 1);
  const current = cards("beta", "two");
  assert.equal(current.length, 1);
  assert.equal(current[0]!.state, "merged");
  assert.equal(current[0]!.checks?.passed, 2);
  assert.equal(current[0]!.checkedAt, original.checkedAt);
});
