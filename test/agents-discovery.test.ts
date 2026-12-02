import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { agents } from "../src/agents.ts";
import type { T3 } from "../src/t3.ts";

test("one shared inventory refresh covers many projects with exact run metadata and scoped membership", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-shared-inventory-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const projects = Array.from({ length: 44 }, (_, i) => ({ id: `p${i}`, title: `Project ${i}` }));
  store.set("discovery", {
    environmentId: "env",
    checkedAt: new Date().toISOString(),
    projects,
    providers: [],
  } as never);
  store.put("work", {
    id: "assignment",
    project_id: "p0",
    coordinator_id: "tot",
    request: "Work",
    prompt: "",
    status: "running",
    created_at: "2026-10-25",
    updated_at: "2026-10-25",
  });
  store.set("workers:assignment", [
    { environmentId: "env", threadId: "worker", projectId: "p0", runId: "run" },
    { environmentId: "another-environment", threadId: "other", projectId: "p43", runId: "run" },
  ]);
  store.set("chat-current-session", "main");
  store.set("chat-session:main", { environmentId: "env", threadId: "main" } as never);
  store.set("chat-background-session", "background");
  store.set("chat-session:background", { environmentId: "env", threadId: "background" } as never);
  store.set("chat-t3-runtime", { environmentId: "env" } as never);
  store.set("act-as-thread-project:tot-project-bot:p0", "p0");
  store.set("paused-agents", [
    { environmentId: "env", threadId: "other", projectId: "p43", runId: "run" },
  ] as never);
  let inventoryReads = 0;
  let environmentId = "env";
  const t3 = {
    connection: () => ({ environmentId }),
    call: async () => {
      throw Error("Per-project RPC must not run");
    },
  } as unknown as T3;
  const thread = {
    id: "worker",
    projectId: "p0",
    title: "Working",
    providerInstanceId: "codex",
    modelSelection: { model: "selected" },
    status: "running",
    updatedAt: "2026-10-25",
    lineage: { parentThreadId: null },
    latestRunId: "run",
    activeRunId: "run",
    latestRunStartedAt: "2026-10-25T10:00:01Z",
    latestRunRequestedAt: "2026-10-25T10:00:00Z",
    itemCount: 3,
    archivedAt: null,
    deletedAt: null,
  };
  const result = await agents(t3, store, [], async () => {
    inventoryReads++;
    return {
      threads: [
        thread,
        {
          ...thread,
          id: "child",
          lineage: { parentThreadId: "worker" },
          pendingRuntimeRequest: { kind: "command" },
        },
        { ...thread, id: "grandchild", lineage: { parentThreadId: "child" } },
        { ...thread, id: "main" },
        { ...thread, id: "background" },
        { ...thread, id: "research", lineage: { parentThreadId: "main" } },
        { ...thread, id: "tot-project-bot:p0", status: "completed", activeRunId: null, updatedAt: "2026-10-26" },
        { ...thread, id: "project-bot-worker", lineage: { parentThreadId: "tot-project-bot:p0" } },
        { ...thread, id: "tot-project-bot:unbound" },
        { ...thread, id: "unbound-child", lineage: { parentThreadId: "tot-project-bot:unbound" } },
        { ...thread, id: "unrelated" },
        { ...thread, id: "other", projectId: "p43" },
        { ...thread, id: "foreign", projectId: "unregistered" },
        { ...thread, id: "archived", archivedAt: "2026-10-25" },
      ],
      archivedThreads: [],
    } as never;
  });
  assert.equal(inventoryReads, 1);
  assert.equal(result.projectActivity.latestByProject.p0, "2026-10-26");
  assert.deepEqual(result.agents.map((row) => row.threadId).sort(), [
    "child",
    "grandchild",
    "project-bot-worker",
    "research",
    "worker",
  ]);
  assert.deepEqual(result.paused, []);
  assert.equal(result.agents.find((row) => row.threadId === "child")?.attention, "approval");
  for (const row of result.agents) {
    assert.equal(row.environmentId, "env");
    assert.equal(row.runId, "run");
    assert.equal(row.model, "selected");
    assert.equal(row.startedAt, thread.latestRunStartedAt);
    assert.equal(row.ownedByTot, true);
  }
  await assert.rejects(
    agents(t3, store, [], async () => {
      environmentId = "changed";
      return { threads: [], archivedThreads: [] } as never;
    }),
    /inventory environment changed/,
  );
});

test("agent refresh updates changed project icons without another discovery request", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-project-discovery-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const old = { id: "tot", title: "Tot", faviconPath: "/project/old.png" };
  const current = { ...old, faviconPath: "/project/public/favicon.png" };
  const discovery = {
    environmentId: "regular",
    checkedAt: "2020-01-01T00:00:00Z",
    projects: [old],
    providers: [],
  };
  store.set("discovery", discovery as never);
  let environmentId = "regular",
    switchDuringRead = false;
  const calls: string[] = [];
  const t3 = {
    connection: () => ({ environmentId }),
    call: async (name: string) => {
      calls.push(name);
      if (name === "t3_project_list") {
        if (switchDuringRead) environmentId = "other";
        return { projects: [current], nextCursor: null };
      }
      if (name === "t3_thread_list") return { threads: [], nextCursor: null };
      throw Error(name);
    },
  } as unknown as T3;
  await agents(t3, store);
  assert.deepEqual(store.get("discovery")?.projects, [current]);
  assert.deepEqual(calls, ["t3_project_list", "t3_thread_list"]);
  assert.equal(
    store.get("discovery")?.checkedAt,
    discovery.checkedAt,
    "project reads do not claim to refresh providers",
  );
  calls.length = 0;
  await agents(t3, store, [], async () => {
    throw Error("Shell grant unavailable");
  });
  assert.deepEqual(
    calls,
    ["t3_project_list", "t3_thread_list"],
    "scoped MCP remains usable without a shell grant",
  );
  store.set("discovery", discovery as never);
  switchDuringRead = true;
  await agents(t3, store);
  assert.deepEqual(
    store.get("discovery")?.projects,
    [old],
    "late old-environment data is not written after switching",
  );
});

import { currentAgents } from "../src/agents.ts";
import {
  backgroundActivity,
  groupBackgroundActivity,
} from "../web/src/lib/chat/background-activity.ts";
import { StateFeed, StateProjector } from "../src/state-feed.ts";

test("accepted dispatch publishes its project card immediately, before inventory or a run start timestamp", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-dispatch-card-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.put("work", {
    id: "assignment",
    project_id: "tot",
    coordinator_id: "chat",
    request: "Fix",
    prompt: "",
    status: "running",
    created_at: "2026-11-02T10:00:00Z",
    updated_at: "2026-11-02T10:00:00Z",
  });
  const other = {
    threadId: "other",
    environmentId: "remote",
    projectId: "other",
    projectTitle: "Other",
    title: "Other work",
    status: "running",
    startedAt: "2026-11-02T09:00:00Z",
    runId: "other-run",
    ownedByTot: true,
  };
  const cached = {
    agents: [other],
    paused: [],
    errors: [],
    checkedAt: "",
    projectActivity: { environmentId: "native", latestByProject: {} },
  };
  const projector = new StateProjector({ store, agents: () => cached } as never);
  const frames: unknown[] = [];
  const feed = new StateFeed(
    {
      store,
      read: (topics: string[] = ["agents"]) =>
        topics.includes("agents") ? projector.read(["agents"]) : {},
    } as never,
    (frame) => frames.push(frame),
  );
  t.after(() => feed.close());
  store.set("workers:assignment", [
    {
      threadId: "worker",
      environmentId: "native",
      projectId: "tot",
      projectTitle: "Tot",
      status: "preparing",
    },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(frames.some((frame) => (frame as { topics: string[] }).topics.includes("agents")));
  let agents = currentAgents(store, cached.agents as never);
  assert.deepEqual(agents.map((agent) => agent.threadId).sort(), ["other", "worker"]);
  assert.equal(
    agents.find((agent) => agent.threadId === "worker")!.startedAt,
    null,
    "dispatch time never masquerades as provider start time",
  );
  const cards = backgroundActivity({
    children: [],
    agents,
    chatStatus: "live" as const,
    agentsLive: true,
  });
  assert.deepEqual(
    groupBackgroundActivity(cards)
      .map((group) => group.row.label)
      .sort(),
    ["Working in Other", "Working in Tot"],
  );
  store.set("workers:assignment", [
    {
      ...store.get("workers:assignment")![0],
      runId: "run",
      status: "running",
      startedAt: "2026-11-02T10:00:27Z",
    },
  ]);
  agents = currentAgents(store, cached.agents as never);
  assert.equal(
    agents.find((agent) => agent.threadId === "worker")!.startedAt,
    "2026-11-02T10:00:27Z",
  );
});

test("worker timing retains the run start while completion and stop remove activity", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-card-state-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.put("work", {
    id: "owner",
    project_id: "tot",
    coordinator_id: "chat",
    request: "Fix",
    prompt: "",
    status: "running",
    created_at: "2026-11-02",
    updated_at: "2026-11-02",
  });
  const worker = {
    threadId: "worker",
    runId: "run",
    environmentId: "native",
    projectId: "tot",
    status: "running",
    startedAt: "2026-11-02T10:00:27Z",
  };
  store.set("workers:owner", [worker]);
  const cards = () =>
    backgroundActivity({
      children: [],
      agents: currentAgents(store, []),
      chatStatus: "live" as const,
      agentsLive: true,
    });
  assert.equal(cards()[0]?.startedAt, worker.startedAt);
  store.set("workers:owner", [{ ...worker, status: "completed" }]);
  assert.deepEqual(cards(), []);
  store.set("workers:owner", [worker]);
  store.set("stop:owner", { requestedAt: "2026-11-02" });
  assert.deepEqual(cards(), []);
});

test("a natively launched worker names its provider, model and project from discovery", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-native-worker-card-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("discovery", {
    providers: [{ providerInstanceId: "claudeAgent", driverKind: "claudeAgent" }],
    projects: [{ id: "pickem", title: "nfl-pickem" }],
  } as never);
  store.put("work", {
    id: "landing",
    project_id: "pickem",
    coordinator_id: "chat",
    request: "Keep improving the landing page",
    prompt: "",
    status: "running",
    created_at: "2026-11-15T23:04:08Z",
    updated_at: "2026-11-15T23:04:08Z",
  });
  // The shape Tot's native launch records: a model selection, no flat provider fields.
  store.set("workers:landing", [
    {
      threadId: "tot-worker:landing",
      runId: "run-1",
      environmentId: "env",
      projectId: "pickem",
      status: "running",
      title: "Continue improving the signed-out landing page",
      modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
    },
  ] as never);
  const [agent] = currentAgents(store, []);
  assert.equal(agent!.providerInstanceId, "claudeAgent");
  assert.equal(agent!.driverKind, "claudeAgent");
  assert.equal(agent!.model, "claude-opus-5-5");
  assert.equal(agent!.projectTitle, "nfl-pickem");
});
