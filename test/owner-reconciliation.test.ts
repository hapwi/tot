import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-owner-")),
    store = new Store(dir),
    calls = [];
  const prior = {
    id: "prior",
    project_id: "__workspace__",
    coordinator_id: "coordinator",
    thread_id: "coordinator",
    run_id: "source-run",
    status: "waiting_for_workers",
    request: "Continue the Tot fixes.",
    prompt: "",
    created_at: "2026-10-18",
    updated_at: "2026-10-18",
  };
  store.put("work", prior);
  store.set("work-environment:prior", "fixture");
  store.set("workers:prior", [
    {
      threadId: "owner",
      runId: "owner-run",
      projectId: "project",
      environmentId: "fixture",
      status: "completed",
    },
  ]);
  const threads = new Map([
    [
      "owner",
      {
        threadId: "owner",
        projectId: "project",
        latestRunId: "owner-run",
        status: "running",
        settled: false,
        parentThreadId: null,
      },
    ],
  ]);
  const t3 = {
    connection: () => ({ environmentId: "fixture" }),
    async call(name, args: { threadId: string }) {
      calls.push({ name, args });
      return {
        thread: threads.get(args.threadId),
        recentRuns: threads.get(args.threadId).recentRuns ?? [],
        items: [],
      };
    },
  };
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { store, calls, t3, prior, threads };
}
const mutations = (f) => f.calls.filter((call: { name: string }) => call.name !== "t3_thread_read");

test("native user run starts reconcile an unfinished owner across a provider switch, without sending", async (t) => {
  const f = fixture(t);
  const { projectOwner } = await import("../src/project-routing.ts");
  const thread = f.threads.get("owner");
  Object.assign(thread, {
    latestRunId: "codex-run",
    activeRunId: "codex-run",
    providerInstanceId: "codex",
    recentRuns: [
      { runId: "owner-run", ordinal: 1, status: "completed", providerInstanceId: "claude" },
      {
        runId: "codex-run",
        ordinal: 2,
        status: "running",
        providerInstanceId: "codex",
        requestedAt: "2026-10-19T10:00:00Z",
      },
    ],
  });
  const item = {
    itemId: "native-user-start",
    messageId: "user-message",
    runId: "codex-run",
    type: "user_message",
    createdBy: "user",
    creationSource: "web",
    visibility: "local",
    sourceThreadId: "owner",
    updatedAt: thread.recentRuns[1].requestedAt,
  };
  const call = f.t3.call;
  f.t3.call = async (name, args) =>
    args.view === "messages" ? { thread, items: [item], hasMore: false } : call(name, args);
  const result = await projectOwner(f.store, f.t3, "prior", "owner");
  assert.equal(result.owner.runId, "codex-run");
  assert.equal(result.owner.previousRunId, "owner-run");
  assert.equal(f.store.get("workers:prior")[0].runId, "codex-run");
  assert.equal(mutations(f).length, 0);
  // An explicit stop still wins over saved reconciliation.
  f.store.set("stop:prior", true);
  await assert.rejects(projectOwner(f.store, f.t3, "prior", "owner"), /stopped/);
});

for (const invalid of [
  "agent",
  "wrong-thread",
  "later-steer",
  "missing-run",
  "stopped-run",
  "settled",
])
  test(`user continuation rejects ${invalid} evidence`, async (t) => {
    const f = fixture(t);
    const { projectOwner } = await import("../src/project-routing.ts");
    const thread = f.threads.get("owner");
    Object.assign(thread, {
      latestRunId: "new",
      providerInstanceId: "codex",
      recentRuns: [
        { runId: "owner-run", ordinal: 1, status: "completed", providerInstanceId: "claude" },
        {
          runId: "new",
          ordinal: 2,
          status: "running",
          providerInstanceId: "codex",
          requestedAt: "2026-10-19T10:00:00Z",
        },
      ],
    });
    const item = {
      itemId: "start",
      messageId: "msg",
      runId: "new",
      type: "user_message",
      createdBy: "user",
      creationSource: "mobile",
      visibility: "local",
      sourceThreadId: "owner",
      updatedAt: thread.recentRuns[1].requestedAt,
    };
    if (invalid === "agent") item.createdBy = "agent";
    if (invalid === "wrong-thread") item.sourceThreadId = "other";
    if (invalid === "later-steer") item.updatedAt = "2026-10-19T10:00:01Z";
    if (invalid === "missing-run") thread.recentRuns[1].ordinal = 3;
    if (invalid === "stopped-run") f.store.set("stopped-run:owner-run", true);
    if (invalid === "settled") thread.settled = true;
    const call = f.t3.call;
    f.t3.call = async (name, args) =>
      args.view === "messages" ? { thread, items: [item], hasMore: false } : call(name, args);
    await assert.rejects(projectOwner(f.store, f.t3, "prior", "owner"), /moved to another run/);
    assert.equal(f.store.get("workers:prior")[0].runId, "owner-run");
    assert.equal(mutations(f).length, 0);
  });

test("accepted MCP continuation followed by a user provider switch retains both links", async (t) => {
  const f = fixture(t);
  const { projectOwner } = await import("../src/project-routing.ts");
  const thread = f.threads.get("owner");
  const old = {
    runId: "owner-run",
    ordinal: 1,
    status: "completed",
    providerInstanceId: "claude",
    model: "model",
  };
  const middle = { ...old, runId: "accepted", ordinal: 2 };
  const latest = {
    ...old,
    runId: "user-run",
    ordinal: 3,
    providerInstanceId: "codex",
    requestedAt: "2026-10-19T10:00:00Z",
  };
  Object.assign(thread, {
    latestRunId: latest.runId,
    providerInstanceId: "codex",
    recentRuns: [latest, middle, old],
  });
  const key = "project-route:related:continue-00000000001";
  f.store.put("work", { ...f.prior, id: "related" });
  f.store.set("work-environment:related", "fixture");
  f.store.set(key, {
    phase: "accepted",
    intent: "continue",
    assignmentWorkId: "prior",
    threadId: "owner",
    projectId: "project",
    accepted: { threadId: "owner", runId: "accepted", messageId: "mcp-message" },
  });
  f.store.set("workers:related", [
    {
      threadId: "owner",
      runId: "accepted",
      routingReceipt: key,
      environmentId: "fixture",
      projectId: "project",
    },
  ]);
  const mcp = {
    itemId: "turn-item:message:mcp-message",
    messageId: "mcp-message",
    runId: "accepted",
    type: "user_message",
    createdBy: "agent",
    creationSource: "mcp",
    sourceThreadId: "owner",
    visibility: "local",
  };
  const user = {
    ...mcp,
    itemId: "user-item",
    messageId: "user-message",
    runId: "user-run",
    createdBy: "user",
    creationSource: "web",
    updatedAt: latest.requestedAt,
  };
  f.t3.call = async (_, args) => ({
    thread,
    recentRuns: thread.recentRuns,
    items: args.itemId ? [mcp] : args.view ? [user] : [],
    hasMore: false,
  });
  const result = await projectOwner(f.store, f.t3, "prior", "owner");
  assert.equal(result.owner.runId, "user-run");
  assert.equal(result.owner.acceptedContinuations[0].from, "owner-run");
  assert.equal(result.owner.userContinuations[0].from, "accepted");
});
