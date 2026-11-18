import test from "node:test";
import assert from "node:assert/strict";
import { groupedProjectTools, projectThreadCall } from "../src/chat/project-thread-tools.ts";

const operations = [
  "t3_queue_list",
  "t3_queue_read",
  "t3_queue_edit",
  "t3_queue_cancel",
  "t3_queue_reorder",
  "t3_queue_promote_to_steer",
  "t3_pending_request_list",
  "t3_pending_request_read",
  "t3_pending_request_respond",
  "t3_thread_fork",
  "t3_thread_merge_back",
  "t3_thread_transfers",
];
test("project tools present twelve existing operations as three and preserve incomplete and native groups", () => {
  const catalog = operations.map((name) => ({
    name,
    inputSchema: { type: "object", properties: { threadId: { type: "string" } } },
  }));
  const grouped = groupedProjectTools(catalog);
  assert.deepEqual(
    grouped.tools.map((t) => t.name),
    ["t3_queue", "t3_pending_request", "t3_thread_transfer"],
  );
  assert.equal(grouped.aliases.size, 3);
  assert.equal(groupedProjectTools(catalog.slice(1)).aliases.has("t3_queue"), false);
  assert.equal(
    groupedProjectTools([
      ...catalog,
      { name: "t3_queue", inputSchema: catalog[0]!.inputSchema },
    ]).aliases.has("t3_queue"),
    false,
  );
});
test("grouped actions use their exact native operation, run and workspace authority", () => {
  const call = (name: string, args: Record<string, unknown>) =>
    projectThreadCall(name, args, "env");
  assert.deepEqual(
    call("t3_queue", { action: "promote_to_steer", queuedRunId: "q", targetRunId: "live" }),
    { name: "t3_queue_promote_to_steer", arguments: { queuedRunId: "q", targetRunId: "live" } },
  );
  assert.deepEqual(
    call("t3_pending_request", { action: "respond", requestId: "q", answers: { x: "a" } }),
    { name: "t3_pending_request_respond", arguments: { requestId: "q", answers: { x: "a" } } },
  );
  assert.deepEqual(
    call("t3_thread_transfer", {
      action: "merge_back",
      threadId: "source",
      targetThreadId: "target",
    }),
    {
      name: "t3_thread_merge_back",
      arguments: {
        sourceThreadId: "source",
        targetThreadId: "target",
        sourcePoint: { type: "latest_stable" },
      },
    },
  );
  assert.throws(
    () => call("t3_queue", { action: "cancel", environmentId: "other" }),
    /bound environment/,
  );
  assert.throws(() => call("t3_queue", { action: "toString" }), /Unknown/);
});
