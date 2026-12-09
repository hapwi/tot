import assert from "node:assert/strict";
import test from "node:test";
import { chatStep } from "../src/chat/activity.ts";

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
