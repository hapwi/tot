import test from "node:test";
import assert from "node:assert/strict";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import type { NativeProviderSession, InputReceipt } from "../src/shared/settings.ts";
import type { T3ToolName } from "../src/shared/t3-contracts.ts";
import { ProviderCoordinator } from "../src/provider/coordinator.ts";

test("worker activity uses the supported T3 read arguments and retains exact-run filtering", async (t) => {
  const { coordinator: c, store, worker } = coordinatorFixture(t, ProviderCoordinator);
  const settings: [string, unknown][] = [
    [
      "provider-input:input",
      {
        id: "input",
        sessionId: "session",
        phase: "accepted",
        kind: "request",
        createdAt: "2026-10-20",
        workId: "work",
      } satisfies InputReceipt,
    ],
    [
      "workers:work",
      [{ threadId: "thread", runId: "run", environmentId: "env", projectId: "project" }],
    ],
    ["work-worker-environment:work", "env"],
  ];
  for (const [key, value] of settings) store.set(key, value);
  store.set("provider-session:session", {
    id: "session",
    backend: "tot-provider",
    epoch: "fixture",
    state: "running",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    activeInputId: "input",
    selection: {
      profileId: "fixture",
      modelId: "fixture",
      serviceTier: "auto",
      runtimeMode: "approval-required",
      selectionHash: "fixture",
    },
  } satisfies NativeProviderSession);
  store.put("work", {
    id: "work",
    project_id: "project",
    coordinator_id: "tot",
    request: "Inspect",
    prompt: "",
    status: "running",
    created_at: "2026-10-20",
    updated_at: "2026-10-20",
    run_id: "coordinator-run",
  });
  t.mock.method(c, "source", () => ({ assertCurrent() {}, verify: async () => {} }));
  t.mock.method(worker, "connection", () => ({ environmentId: "env" }));
  t.mock.method(worker, "call", async (name: unknown, args: unknown) => {
    assert.equal(name, "t3_thread_read");
    assert.deepEqual(args, {
      threadId: "thread",
      view: "activity",
      limit: 5,
      runLimit: 1,
      maxCharsPerItem: 1200,
    });
    return {
      thread: { projectId: "project" },
      items: [
        { type: "assistant_message", runId: "run", text: "Done" },
        { type: "assistant_message", runId: "other", text: "Unrelated" },
      ],
      nextPosition: 2,
      hasMore: false,
    };
  });
  const result = await c.tool("session", "tot_worker_activity", {
    workId: "work",
    threadId: "thread",
    runId: "run",
  });
  assert.ok(result && "items" in result && Array.isArray(result.items));
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].text, "Done");
});

test("accepted thread read includes newer provider runs without changing the accepted owner", async (t) => {
  const { coordinator: c, store, worker } = coordinatorFixture(t, ProviderCoordinator);
  const settings: [string, unknown][] = [
    [
      "provider-input:input",
      {
        id: "input",
        sessionId: "session",
        phase: "accepted",
        kind: "request",
        createdAt: "2026-10-20",
        workId: "work",
      } satisfies InputReceipt,
    ],
    [
      "workers:work",
      [{ threadId: "thread", runId: "original", environmentId: "env", projectId: "project" }],
    ],
    ["work-worker-environment:work", "env"],
  ];
  for (const [key, value] of settings) store.set(key, value);
  store.set("provider-session:session", {
    id: "session",
    backend: "tot-provider",
    epoch: "fixture",
    state: "running",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    activeInputId: "input",
    selection: {
      profileId: "fixture",
      modelId: "fixture",
      serviceTier: "auto",
      runtimeMode: "approval-required",
      selectionHash: "fixture",
    },
  } satisfies NativeProviderSession);
  store.put("work", {
    id: "work",
    project_id: "project",
    coordinator_id: "tot",
    request: "Inspect",
    prompt: "",
    status: "running",
    created_at: "2026-10-20",
    updated_at: "2026-10-20",
    run_id: "coordinator-run",
  });
  const calls: { maxCharsPerItem: number; afterPosition?: number }[] = [];
  t.mock.method(c, "source", () => ({ assertCurrent() {}, verify: async () => {} }));
  t.mock.method(worker, "connection", () => ({ environmentId: "env" }));
  t.mock.method(
    worker,
    "call",
    async (_name: T3ToolName, args: { maxCharsPerItem: number; afterPosition?: number }) => {
      calls.push(args);
      if (args.maxCharsPerItem === 1) return { thread: { itemCount: 42 } };
      return {
        thread: {
          projectId: "project",
          latestRunId: "new-provider",
          activeRunId: "new-provider",
        },
        recentRuns: [{ runId: "new-provider", providerInstanceId: "claudeAgent" }],
        items: [
          {
            itemId: "reply",
            position: 41,
            type: "assistant_message",
            runId: "new-provider",
            text: "Continued here",
          },
          { type: "reasoning", runId: "new-provider", text: "private" },
        ],
        nextPosition: 41,
        hasMore: false,
      };
    },
  );
  const result = await c.tool("session", "tot_worker_activity", {
    workId: "work",
    threadId: "thread",
    runId: "original",
    scope: "thread",
    recent: true,
  });
  assert.equal(calls[1].afterPosition, 21);
  assert.ok(result && "items" in result && Array.isArray(result.items));
  assert.ok("runId" in result && "latestRunId" in result);
  assert.equal(result.runId, "original");
  assert.equal(result.latestRunId, "new-provider");
  assert.ok(result && "items" in result && Array.isArray(result.items));
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].text, "Continued here");
  await assert.rejects(
    c.tool("session", "tot_worker_activity", {
      workId: "work",
      threadId: "other-thread",
      runId: "original",
      scope: "thread",
    }),
    /exact accepted worker/,
  );
});
