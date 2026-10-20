import test from "node:test";
import assert from "node:assert/strict";
import { ProviderCoordinator } from "../src/provider/coordinator.ts";

test("worker activity uses the supported T3 read arguments and retains exact-run filtering", async () => {
  const c = Object.create(ProviderCoordinator.prototype);
  const settings = new Map([
    ["provider-input:input", { workId: "work" }],
    [
      "workers:work",
      [{ threadId: "thread", runId: "run", environmentId: "env", projectId: "project" }],
    ],
    ["work-worker-environment:work", "env"],
  ]);
  Object.assign(c, {
    session: () => ({ activeInputId: "input" }),
    work: () => ({ id: "work", run_id: "coordinator-run" }),
    source: () => ({ assertCurrent() {} }),
    store: { get: (key: string, fallback) => settings.get(key) ?? fallback },
    worker: {
      connection: () => ({ environmentId: "env" }),
      call: async (name: unknown, args: unknown) => {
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
      },
    },
  });
  const result = await c.tool("session", "tot_worker_activity", {
    workId: "work",
    threadId: "thread",
    runId: "run",
  });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].text, "Done");
});

test("accepted thread read includes newer provider runs without changing the accepted owner", async () => {
  const c = Object.create(ProviderCoordinator.prototype);
  const settings = new Map([
    ["provider-input:input", { workId: "work" }],
    [
      "workers:work",
      [{ threadId: "thread", runId: "original", environmentId: "env", projectId: "project" }],
    ],
    ["work-worker-environment:work", "env"],
  ]);
  const calls = [];
  Object.assign(c, {
    session: () => ({ activeInputId: "input" }),
    work: () => ({ id: "work", run_id: "coordinator-run" }),
    source: () => ({ assertCurrent() {} }),
    store: { get: (key: string, fallback) => settings.get(key) ?? fallback },
    worker: {
      connection: () => ({ environmentId: "env" }),
      call: async (name, args: { maxCharsPerItem: number }) => {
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
    },
  });
  const result = await c.tool("session", "tot_worker_activity", {
    workId: "work",
    threadId: "thread",
    runId: "original",
    scope: "thread",
    recent: true,
  });
  assert.equal(calls[1].afterPosition, 21);
  assert.equal(result.runId, "original");
  assert.equal(result.latestRunId, "new-provider");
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
