import test from "node:test";
import assert from "node:assert/strict";
import { internalBackgroundItem } from "../web/src/lib/chat/background-visibility.ts";

test("child reports and orchestration payloads stay internal while Tot answers and real gates remain visible", () => {
  for (const item of [
    { type: "subagent" },
    { type: "user_message", createdBy: "agent", creationSource: "server" },
    { type: "dynamic_tool", toolName: "mcp__t3_code__delegate_task" },
    { type: "dynamic_tool", toolName: "task_status" },
    { type: "dynamic_tool", toolName: "task_cancel" },
    { type: "dynamic_tool", toolName: "t3-code.tot_requests", status: "running", input: { action: "read" } },
    { type: "dynamic_tool", toolName: "t3-code.tot_requests", status: "completed", input: { action: "addressed" } },
  ])
    assert.equal(internalBackgroundItem(item), true);
  for (const type of [
    "user_message",
    "assistant_message",
    "user_input_request",
    "approval_request",
  ])
    assert.equal(internalBackgroundItem({ type }), false);
  assert.equal(internalBackgroundItem({ type: "dynamic_tool", toolName: "preview_open" }), false);
  assert.equal(internalBackgroundItem({ type: "dynamic_tool", toolName: "tot_requests", status: "failed", input: { action: "read" } }), false);
  assert.equal(internalBackgroundItem({ type: "dynamic_tool", toolName: "tot_requests", status: "completed", input: { action: "blocked" } }), false);
});
