import test from "node:test";
import assert from "node:assert/strict";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import type { ChatCommand } from "../src/chat/contracts.ts";

const runId = "coordinator-run";
function fixture(t: test.TestContext, optedIn = true) {
  const f = coordinatorFixture(t, T3ChatCoordinator);
  f.store.set("chat-current-session", "chat");
  f.store.set("chat-session:chat", {
    id: "chat",
    backend: "tot-t3",
    epoch: "epoch",
    environmentId: "tot",
    projectId: "project",
    threadId: "chat-thread",
    state: "idle",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    selection: { providerId: "codex", modelId: "m", providerTitle: "C", modelTitle: "M" },
  } as never);
  let projection: Record<string, unknown> = {};
  const commands: ChatCommand[] = [];
  t.mock.method(f.coordinator, "active", () => true);
  t.mock.method(f.coordinator.rpc, "request", async (method: string) => (method === "server.getSettings" ? { autoResumeLimitedThreads: optedIn } : projection) as never);
  t.mock.method(f.coordinator, "command", async (command: ChatCommand) => {
    commands.push(command);
    return { sequence: 1 } as never;
  });
  const failed = (resetAt?: string, extra: Record<string, unknown> = {}) => {
    projection = {
      thread: { limitRecovery: null },
      runs: [{ id: runId, ordinal: 1, status: "failed" }],
      turnItems: [
        {
          runId,
          type: "error",
          status: "failed",
          failure: { class: "usage_limit", ...(resetAt ? { resetAt } : {}) },
        },
      ],
      ...extra,
    };
  };
  const state = () => f.store.get("coordinator-budget:chat")!;
  const due = () => f.store.set("coordinator-budget:chat", { ...state(), nextProbeAt: undefined });
  return {
    ...f,
    commands,
    failed,
    state,
    due,
    set: (value: Record<string, unknown>) => (projection = value),
  };
}
const later = () => new Date(Date.now() + 3600000).toISOString();

test("a coordinator usage limit with a verified reset arms T3's own resume control once", async (t) => {
  const f = fixture(t);
  const resetAt = later();
  f.failed(resetAt);
  f.coordinator.receiveActivity(
    {
      type: "error",
      threadId: "chat-thread",
      runId,
      failure: { class: "usage_limit", message: "Usage limit reached", resetAt },
    } as never,
    1,
  );
  await f.coordinator.pumpBudget();
  await f.coordinator.pumpBudget();
  assert.deepEqual(f.commands, [
    {
      type: "thread.metadata.update",
      commandId: `tot-limit:${runId}:${resetAt}`,
      threadId: "chat-thread",
      limitRecovery: { runId, resetAt, autoResume: true, snooze: true },
    },
  ]);
  assert.deepEqual([f.state().phase, f.state().resetAt], ["armed", resetAt]);
  assert.equal(f.coordinator.view().session?.budgetWait?.phase, "armed");
});

test("a coordinator with default settings stays stopped at its reset", async (t) => {
  const f = fixture(t, false);
  const resetAt = later();
  f.failed(resetAt);
  f.coordinator.recordBudget(runId, { resetAt });
  await f.coordinator.pumpBudget();
  assert.deepEqual([f.state().phase, f.commands.length], ["held", 0]);
});

test("a stopped coordinator run, a newer run or a passed reset arms nothing", async (t) => {
  const resetAt = later();
  const stopped = fixture(t);
  stopped.failed(resetAt);
  stopped.store.set(`stopped-run:${runId}`, true);
  stopped.coordinator.recordBudget(runId, { resetAt });
  await stopped.coordinator.pumpBudget();
  assert.deepEqual([stopped.state().phase, stopped.commands.length], ["held", 0]);

  const newer = fixture(t);
  newer.failed(resetAt, {
    runs: [
      { id: runId, ordinal: 1, status: "failed" },
      { id: "newer", ordinal: 2, status: "running" },
    ],
  });
  newer.coordinator.recordBudget(runId, { resetAt });
  await newer.coordinator.pumpBudget();
  assert.deepEqual([newer.state().phase, newer.commands.length], ["superseded", 0]);
});

test("a reset that has already passed is armed so T3's own recovery resumes it, unless it had expired when the run failed", async (t) => {
  const earlier = new Date(Date.now() - 1000).toISOString();
  const passed = fixture(t);
  passed.failed(earlier, {
    runs: [
      {
        id: runId,
        ordinal: 1,
        status: "failed",
        completedAt: new Date(Date.now() - 60000).toISOString(),
      },
    ],
  });
  passed.coordinator.recordBudget(runId, { resetAt: earlier });
  await passed.coordinator.pumpBudget();
  assert.deepEqual(
    [passed.state().phase, passed.commands.map((command) => command.type)],
    ["armed", ["thread.metadata.update"]],
    "T3's sweep sends the continuation once an armed reset is due",
  );

  const expired = fixture(t);
  expired.failed(earlier, {
    runs: [{ id: runId, ordinal: 1, status: "failed", completedAt: new Date().toISOString() }],
  });
  expired.coordinator.recordBudget(runId, { resetAt: earlier });
  await expired.coordinator.pumpBudget();
  assert.deepEqual([expired.state().phase, expired.commands.length], ["reset-passed", 0]);

  const held = fixture(t);
  held.failed(earlier);
  held.store.put("work", {
    id: "authorized",
    project_id: "project",
    coordinator_id: "tot-t3:chat",
    request: "Keep going",
    prompt: "",
    status: "failed",
    run_id: runId,
    activity: "[]",
    created_at: "2026-10-20",
    updated_at: "2026-10-20",
  });
  held.store.set("ordered-work", {
    version: 1,
    items: [{ id: "hold", workId: "authorized", gate: "deferred", title: "On hold" }],
  });
  held.coordinator.recordBudget(runId, { resetAt: earlier });
  await held.coordinator.pumpBudget();
  assert.deepEqual([held.state().phase, held.commands.length], ["held", 0]);
});

test("arming the native control fails a bounded number of times and then stops asking", async (t) => {
  const f = fixture(t);
  f.failed(later());
  f.coordinator.recordBudget(runId, { resetAt: later() });
  t.mock.method(f.coordinator, "command", async () => {
    throw new Error("The provider limit changed before recovery could be configured.");
  });
  for (let attempt = 0; attempt < 8 && f.state().phase === "waiting"; attempt++) {
    f.due();
    await f.coordinator.pumpBudget();
  }
  assert.deepEqual([f.state().phase, f.state().failures], ["unknown", 5]);
  assert.match(String(f.state().error), /provider limit changed/);
});

test("a coordinator limit with no reset time probes a bounded number of times and arms the reset when it appears", async (t) => {
  const f = fixture(t);
  f.failed();
  f.coordinator.recordBudget(runId, {});
  await f.coordinator.pumpBudget();
  assert.deepEqual([f.state().phase, f.state().probes], ["waiting", 1]);
  assert.equal(f.commands.length, 0);
  await f.coordinator.pumpBudget();
  assert.equal(f.state().probes, 1, "not due yet");
  const resetAt = later();
  f.failed(resetAt);
  f.due();
  await f.coordinator.pumpBudget();
  assert.equal(f.state().phase, "armed");
  assert.equal(f.commands.length, 1);

  const g = fixture(t);
  g.failed();
  g.coordinator.recordBudget(runId, {});
  for (let probe = 0; probe < 8 && g.state().phase === "waiting"; probe++) {
    g.due();
    await g.coordinator.pumpBudget();
  }
  assert.deepEqual([g.state().phase, g.state().probes, g.commands.length], ["unknown", 5, 0]);
});
