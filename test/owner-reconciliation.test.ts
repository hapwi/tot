import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { T3 } from "../src/t3.ts";
import type { T3ToolName, T3ToolOutput } from "../src/shared/t3-contracts.ts";
import { Store } from "../src/store.ts";
function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-owner-")),
    store = new Store(dir),
    calls: { name: T3ToolName; args: Record<string, unknown> }[] = [];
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
  type Page = T3ToolOutput<"t3_thread_read">;
  type Thread = Partial<Page["thread"]> & {
    threadId: string;
    recentRuns: (Partial<Page["recentRuns"][number]> & {
      runId: string;
      ordinal: number;
      status: string;
      providerInstanceId: string;
    })[];
  };
  const threads = new Map<string, Thread>([
    [
      "owner",
      {
        recentRuns: [],
        threadId: "owner",
        projectId: "project",
        latestRunId: "owner-run",
        status: "running",
        settled: false,
        parentThreadId: null,
      },
    ],
  ]);
  const t3 = new T3(store);
  store.set("connection", { environmentId: "fixture" });
  type Call = (name: T3ToolName, args: Record<string, unknown>) => Promise<unknown>;
  let handler: Call = async (name, args) => {
    calls.push({ name, args });
    assert.ok(typeof args.threadId === "string");
    const thread = threads.get(args.threadId);
    assert.ok(thread);
    return { thread, recentRuns: thread.recentRuns, items: [] };
  };
  t.mock.method(t3, "call", (name: T3ToolName, args: Record<string, unknown>) =>
    handler(name, args),
  );
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    store,
    calls,
    t3,
    prior,
    threads,
    get call() {
      return handler;
    },
    setCall(next: Call) {
      handler = next;
    },
  };
}
const mutations = (f: ReturnType<typeof fixture>) =>
  f.calls.filter((call: { name: string }) => call.name !== "t3_thread_read");

for (const invalid of [
  null,
  "client-forged",
  "wrong-run",
  "early-reset",
  "future-reset",
  "changed-text",
  "provider-switch",
  "stopped",
])
  test(`native usage-reset continuation retains ownership (${invalid ?? "valid"})`, async (t) => {
    const f = fixture(t);
    const { projectOwner } = await import("../src/project-routing.ts");
    const thread = f.threads.get("owner")!;
    const original = {
      runId: "owner-run",
      ordinal: 1,
      status: "failed",
      providerInstanceId: "claudeAgent",
      model: "claude-sonnet-5-5",
      completedAt: "2026-10-21T04:36:36.683Z",
    };
    const resumed = {
      ...original,
      runId: "resumed-run",
      ordinal: 2,
      status: "completed",
      requestedAt: "2026-10-21T04:40:04.088Z",
      ...(invalid === "provider-switch" ? { providerInstanceId: "codex" } : {}),
    };
    Object.assign(thread, {
      latestRunId: resumed.runId,
      activeRunId: null,
      status: "completed",
      providerInstanceId: resumed.providerInstanceId,
      recentRuns: [resumed, original],
    });
    const resetAt =
      invalid === "early-reset"
        ? 1792557000000
        : invalid === "future-reset"
          ? 1792557900000
          : 1792557600000;
    const messageId = `limit-resume:owner:${invalid === "wrong-run" ? "other-run" : original.runId}:${resetAt}:request-1`;
    const item = {
      itemId: `turn-item:message:${encodeURIComponent(messageId)}`,
      runId: resumed.runId,
      messageId,
      visibility: "local",
      sourceThreadId: "owner",
      type: "user_message",
      createdBy: "user",
      creationSource: invalid === "client-forged" ? "mcp" : "server",
      text:
        invalid === "changed-text" ? "Start another assignment." : "Continue where you left off.",
      updatedAt: resumed.requestedAt,
    };
    if (invalid === "stopped") f.store.set("stop:prior", { reason: "User stop" });
    f.setCall(async (_, args) => ({
      thread,
      recentRuns: thread.recentRuns,
      items: args.view === "messages" ? [item] : [],
      hasMore: false,
    }));
    if (invalid) {
      await assert.rejects(projectOwner(f.store, f.t3, "prior", "owner"));
    } else {
      const result = await projectOwner(f.store, f.t3, "prior", "owner");
      assert.equal(result.owner.runId, resumed.runId);
      assert.equal(result.owner.userContinuations?.[0].itemId, item.itemId);
    }
    assert.equal(
      f.store.get("workers:prior", [])[0].runId,
      invalid ? original.runId : resumed.runId,
    );
    assert.equal(mutations(f).length, 0);
  });

for (const invalid of [null, "missing-restart", "wrong-project", "stopped-run"])
  test(`restart then user continuation preserves exact ownership (${invalid ?? "valid"})`, async (t) => {
    const f = fixture(t);
    const { projectOwner } = await import("../src/project-routing.ts");
    const thread = f.threads.get("owner")!;
    const old = {
      runId: "owner-run",
      ordinal: 1,
      status: "cancelled",
      providerInstanceId: "codex",
      model: "sol",
    };
    const middle = { ...old, runId: "restarted", ordinal: 2, status: "completed" };
    const latest = {
      ...old,
      runId: "user-run",
      ordinal: 3,
      status: "running",
      requestedAt: "2026-10-20T13:38:00Z",
    };
    Object.assign(thread, {
      latestRunId: latest.runId,
      activeRunId: latest.runId,
      providerInstanceId: "codex",
      recentRuns: [latest, middle, old],
    });
    const itemId = `turn-item:message:${encodeURIComponent("message:restart-continuation:owner-run")}`;
    const restart = {
      itemId,
      runId: middle.runId,
      visibility: "local",
      sourceThreadId: "owner",
      type: "notification",
      text: "T3 Code restarted and resumed this turn\nContinue the existing work.",
    };
    const user = {
      itemId: "resume",
      runId: latest.runId,
      messageId: "resume",
      visibility: "local",
      sourceThreadId: "owner",
      type: "user_message",
      createdBy: "user",
      creationSource: "web",
      updatedAt: latest.requestedAt,
    };
    if (invalid === "stopped-run") f.store.set("stopped-run:owner-run", true);
    f.setCall(async (_, args) => ({
      thread:
        args.itemId === itemId && invalid === "wrong-project"
          ? { ...thread, projectId: "another-project" }
          : thread,
      recentRuns: thread.recentRuns,
      items:
        args.itemId === itemId
          ? invalid === "missing-restart"
            ? []
            : [restart]
          : args.view === "messages"
            ? [user]
            : [],
      hasMore: false,
    }));
    if (invalid) {
      await assert.rejects(projectOwner(f.store, f.t3, "prior", "owner"), /moved to another run/);
      assert.equal(f.store.get("workers:prior", [])[0].runId, old.runId);
    } else {
      const result = await projectOwner(f.store, f.t3, "prior", "owner");
      assert.equal(result.owner.runId, latest.runId);
      assert.deepEqual(result.owner.continuations, [{ from: old.runId, to: middle.runId, itemId }]);
      assert.equal(result.owner.userContinuations?.[0].from, middle.runId);
    }
    assert.equal(mutations(f).length, 0);
  });

test("native user run starts reconcile an unfinished owner across a provider switch, without sending", async (t) => {
  const f = fixture(t);
  const { projectOwner } = await import("../src/project-routing.ts");
  const thread = f.threads.get("owner");
  assert.ok(thread);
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
  const call = f.call;
  f.setCall(async (name, args) =>
    args.view === "messages" ? { thread, items: [item], hasMore: false } : call(name, args),
  );
  const result = await projectOwner(f.store, f.t3, "prior", "owner");
  assert.equal(result.owner.runId, "codex-run");
  assert.equal(result.owner.previousRunId, "owner-run");
  assert.equal(f.store.get("workers:prior", [])[0].runId, "codex-run");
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
    assert.ok(thread);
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
    const call = f.call;
    f.setCall(async (name, args) =>
      args.view === "messages" ? { thread, items: [item], hasMore: false } : call(name, args),
    );
    await assert.rejects(projectOwner(f.store, f.t3, "prior", "owner"), /moved to another run/);
    assert.equal(f.store.get("workers:prior", [])[0].runId, "owner-run");
    assert.equal(mutations(f).length, 0);
  });

test("accepted MCP continuation followed by a user provider switch retains both links", async (t) => {
  const f = fixture(t);
  const { projectOwner } = await import("../src/project-routing.ts");
  const thread = f.threads.get("owner");
  assert.ok(thread);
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
  f.setCall(async (_, args) => ({
    thread,
    recentRuns: thread.recentRuns,
    items: args.itemId ? [mcp] : args.view ? [user] : [],
    hasMore: false,
  }));
  const result = await projectOwner(f.store, f.t3, "prior", "owner");
  assert.equal(result.owner.runId, "user-run");
  assert.equal(result.owner.acceptedContinuations?.[0].from, "owner-run");
  assert.equal(result.owner.userContinuations?.[0].from, "accepted");
});
