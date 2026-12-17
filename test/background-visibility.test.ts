import test from "node:test";
import assert from "node:assert/strict";
import {
  internalBackgroundItem,
  mainConversationNotice,
} from "../native-viewers/src/lib/chat/background-visibility.ts";

test("main conversation shows gates and errors without inline work history", () => {
  for (const type of [
    "command_execution",
    "dynamic_tool",
    "file_change",
    "reasoning",
    "file_search",
    "web_search",
  ])
    assert.equal(mainConversationNotice({ type, status: "completed" }), false);
  for (const type of ["approval_request", "user_input_request", "error"])
    assert.equal(mainConversationNotice({ type, status: "waiting" }), true);
});

test("child reports and orchestration payloads stay internal while Tot answers and real gates remain visible", () => {
  for (const item of [
    { type: "subagent" },
    { type: "user_message", createdBy: "agent", creationSource: "server" },
    { type: "dynamic_tool", toolName: "mcp__t3_code__delegate_task" },
    { type: "dynamic_tool", toolName: "task_status" },
    { type: "dynamic_tool", toolName: "task_cancel" },
    {
      type: "dynamic_tool",
      toolName: "t3-code.tot_requests",
      status: "running",
      input: { action: "read" },
    },
    {
      type: "dynamic_tool",
      toolName: "t3-code.tot_requests",
      status: "completed",
      input: { action: "addressed" },
    },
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
  assert.equal(
    internalBackgroundItem({
      type: "dynamic_tool",
      toolName: "tot_requests",
      status: "failed",
      input: { action: "read" },
    }),
    false,
  );
  assert.equal(
    internalBackgroundItem({
      type: "dynamic_tool",
      toolName: "tot_requests",
      status: "completed",
      input: { action: "blocked" },
    }),
    false,
  );
});

test("routine progress does not add Worked rows; results, failures and approvals remain visible", () => {
  for (const [toolName, input] of [
    ["t3-code.tot_task_update", { kind: "no-change" }],
    ["tot_task_update", { kind: "progress" }],
    ["tot_task_activity", { action: "working" }],
    ["tot_task_activity", { action: "idle" }],
  ] as const) {
    assert.equal(
      internalBackgroundItem({ type: "dynamic_tool", toolName, input, status: "completed" }),
      true,
    );
    assert.equal(
      internalBackgroundItem({ type: "dynamic_tool", toolName, input, status: "failed" }),
      false,
    );
  }
  assert.equal(
    internalBackgroundItem({
      type: "dynamic_tool",
      toolName: "tot_task_update",
      input: { kind: "result" },
      status: "completed",
    }),
    false,
  );
  assert.equal(internalBackgroundItem({ type: "approval_request", status: "waiting" }), false);
});

test("routine memory reads and saves stay quiet while failures remain inspectable", () => {
  for (const [toolName, input] of [
    ["t3-code.tot_context", { kind: "memory" }],
    ["tot_remember", {}],
  ] as const) {
    assert.equal(
      internalBackgroundItem({ type: "dynamic_tool", toolName, input, status: "completed" }),
      true,
    );
    assert.equal(
      internalBackgroundItem({ type: "dynamic_tool", toolName, input, status: "failed" }),
      false,
    );
  }
});

test("recovered provider retries disappear but active retries and genuine failures remain notices", () => {
  const retry = { attempt: 5, maxAttempts: 5, retryDelayMs: null };
  assert.equal(mainConversationNotice({ type: "error", status: "completed", retry }), false);
  assert.equal(mainConversationNotice({ type: "error", status: "running", retry }), true);
  assert.equal(mainConversationNotice({ type: "error", status: "failed", retry }), true);
  assert.equal(mainConversationNotice({ type: "error", status: "failed" }), true);
  assert.equal(mainConversationNotice({ type: "error", status: "completed" }), true);
});
