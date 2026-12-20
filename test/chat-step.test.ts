import assert from "node:assert/strict";
import test from "node:test";
import { chatStep, projectStep } from "../src/chat/activity.ts";

test("the status line names the coordinator's current step from its recorded activity", () => {
  assert.equal(chatStep([]), "Thinking…");
  assert.equal(chatStep([{ type: "reasoning", title: "Thinking", status: "running" }]), "Thinking…");
  assert.equal(chatStep([{ type: "dynamic_tool", title: "tot project status", status: "running" }]), "Looking into it…");
  assert.equal(chatStep([{ type: "dynamic_tool", title: "tot worker thread launch", status: "running" }]), "Starting a worker…");
  assert.equal(chatStep([{ type: "dynamic_tool", title: "tot act as", status: "running" }]), "Asking a teammate…");
  assert.equal(chatStep([{ type: "mcp_tool_call", title: "web search", status: "running" }]), "Searching the web…");
  assert.equal(chatStep([{ type: "command_execution", title: "Run command", status: "running" }]), "Running a command…");
  assert.equal(chatStep([{ type: "dynamic_tool", title: "frobnicate", status: "running" }]), "Working on it…");
  // Between steps the model is deciding what to do next.
  assert.equal(chatStep([{ type: "dynamic_tool", title: "tot act as", status: "completed" }]), "Thinking…");
});

test("project activity follows only the current run and distinguishes dispatch from a running worker", () => {
  const tool = { id: "1", runId: "r", type: "mcp_tool_call", toolName: "mcp__tot__delegate_task", status: "running", input: "private" };
  const queued = { runId: "r", origin: "app_owned", completionDelivery: { state: "claimed", observedByRunId: null } };
  const message = { runId: "r", type: "assistant_message" };
  assert.equal(projectStep([message], "r", [queued]), "Worker result queued");
  assert.equal(projectStep([message], "review", [queued]), "Waiting for first reply…");
  assert.equal(projectStep([message], "r", [{ ...queued, completionDelivery: { state: "claimed", observedByRunId: "r" } }]), "Responding…");
  assert.equal(projectStep([tool], "new"), "Waiting for first reply…");
  assert.equal(projectStep([tool], "r"), "Starting a worker…");
  assert.equal(projectStep([{ ...tool, toolName: "t3_thread_send" }], "r"), "Updating a worker…");
  assert.equal(projectStep([{ ...tool, status: "completed" }], "r"), "Thinking…");
  assert.equal(projectStep([{ ...tool, type: "command_execution" }], "r"), "Running a command…");
});
