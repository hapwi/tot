import test from "node:test";
import assert from "node:assert/strict";
import { workerActivity } from "../web/src/lib/chat/worker-activity.ts";
import { nativeProjection, nativeRun } from "./fixtures/native-projection.ts";
import type { ChatRun } from "../src/chat/contracts.ts";

type ThreadState = Parameters<typeof workerActivity>[0];
const state = (
  status: ChatRun["status"] = "running",
  type = "",
  itemStatus = "running",
): ThreadState => ({
  status: "live" as const,
  projection: nativeProjection({
    runs: [nativeRun("run", "thread", status)],
    visibleTurnItems: type
      ? ([
          {
            sourceThreadId: "thread",
            sourceItemId: "item",
            item: {
              id: "item",
              runId: "run",
              type,
              status: itemStatus,
              text: "PRIVATE REASONING",
            },
          },
        ] as never)
      : [],
  }) as unknown as ThreadState["projection"],
});

test("worker activity persists between events and ends for every terminal run state", () => {
  assert.deepEqual(workerActivity(state()), { label: "Working…", spinning: true });
  assert.deepEqual(workerActivity(state("running", "command_execution", "completed")), {
    label: "Working…",
    spinning: true,
  });
  for (const status of ["completed", "failed", "interrupted", "cancelled", "rolled_back"] as const)
    assert.equal(workerActivity(state(status, "reasoning")), null);
  assert.equal(workerActivity({ status: "live", projection: null }), null);
});

test("worker activity labels actual live events without exposing reasoning contents", () => {
  for (const [type, label] of [
    ["reasoning", "Thinking…"],
    ["command_execution", "Running command…"],
    ["file_search", "Searching files…"],
    ["file_change", "Editing files…"],
    ["web_search", "Searching the web…"],
    ["dynamic_tool", "Using tool…"],
    ["assistant_message", "Responding…"],
  ])
    assert.deepEqual(workerActivity(state("running", type)), { label, spinning: true });
});

test("waiting, queueing, setup and disconnected snapshots have truthful activity", () => {
  for (const [status, label, spinning] of [
    ["waiting", "Waiting for input", false],
    ["queued", "Queued", false],
    ["preparing", "Preparing workspace…", true],
    ["starting", "Starting…", true],
  ] as const)
    assert.deepEqual(workerActivity(state(status, "reasoning")), { label, spinning });
  assert.deepEqual(workerActivity({ ...state(), status: "synchronizing" }), {
    label: "Syncing activity…",
    spinning: false,
  });
});

test("activity ignores prior runs and linked threads", () => {
  for (const field of ["runId", "sourceThreadId"]) {
    const current = state("running", "reasoning");
    const row = current.projection!.visibleTurnItems[0]!;
    if (field === "runId") row.item.runId = "old";
    else row.sourceThreadId = "other";
    assert.deepEqual(workerActivity(current), { label: "Working…", spinning: true });
  }
});
