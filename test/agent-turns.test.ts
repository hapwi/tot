import test from "node:test";
import assert from "node:assert/strict";
import { agentTurns } from "../web/src/lib/agent-turns.ts";

test("published worker visuals stay visible between collapsed work and the reply", () => {
  const items = ["user_message", "command_execution", "dynamic_tool", "assistant_message"].map(
    (type, position) => ({
      type,
      position,
      itemId: String(position),
      runId: "a",
      status: "completed",
      text: type,
    }),
  );
  const artifact = { id: "chart", itemId: "2", title: "Usage", height: 400 };
  const rows = agentTurns(items, [artifact], [{ runId: "a", status: "completed" }]);
  assert.deepEqual(
    rows.map((row) => row.kind),
    ["message", "turn", "visual", "message"],
  );
  assert.deepEqual(rows[2], { kind: "visual", key: "chart", artifact });
});

test("T3-style turn folds keep one work section, source messages, final replies and truthful historical status", () => {
  const item = (id: string, type: string, extra = {}) => ({
    itemId: id,
    position: Number(id),
    type,
    runId: "a",
    text: id,
    status: "completed",
    ...extra,
  });
  const input = [
    item("0", "user_message", { createdBy: "agent", creationSource: "mcp" }),
    item("1", "command_execution", { status: "running" }),
    item("2", "assistant_message"),
    item("3", "dynamic_tool", { status: "failed" }),
    item("4", "assistant_message"),
    item("5", "user_message", { createdBy: "user" }),
    item("6", "dynamic_tool", { status: "running" }),
  ];
  const rows = agentTurns(input, [], [{ runId: "a", status: "running" }], "a");
  assert.deepEqual(
    rows.map((row) => row.kind),
    ["message", "turn", "message", "message", "turn"],
  );
  assert.ok(rows[1].kind === "turn" && rows[2].kind === "message" && rows[4].kind === "turn");
  assert.equal(rows[1].items.length, 3);
  assert.equal(rows[1].items[0].status, "completed");
  assert.equal(rows[1].failed, true);
  assert.equal(rows[1].active, false);
  assert.equal(rows[2].item.itemId, "4");
  assert.equal(rows[4].active, true);
  const stopped = agentTurns(input, [], [{ runId: "a", status: "interrupted" }], null);
  const last = stopped.at(-1);
  assert.ok(last?.kind === "turn");
  assert.equal(last.items[0].status, "interrupted");
  assert.equal(last.label, "Stopped");
  assert.equal(input[1].status, "running", "source records remain unchanged");
});

test("keeps routine bot replies in activity while preserving the user answer and failed evidence", () => {
  const coordination = {
    itemId: "logistics", runId: "internal", type: "assistant_message", projectActivityOnly: true,
    text: "I reserved the merge slot.", status: "completed",
  } as const;
  const failure = { itemId: "failed", runId: "internal", type: "error", text: "Registry unavailable.", status: "failed" };
  const question = { itemId: "question", runId: "input", type: "user_message", text: "What did the checks show?" };
  const answer = { itemId: "answer", runId: "input", type: "assistant_message", text: "The sync test passed." };
  const rows = agentTurns([coordination, failure, question, answer], [], []);
  assert.deepEqual(rows.map((row) => row.kind === "message" ? row.item.text : row.kind),
    ["turn", "What did the checks show?", "The sync test passed."]);
  const activity = rows[0];
  assert.ok(activity?.kind === "turn");
  assert.deepEqual(activity.items, [coordination, failure]);
  assert.equal(activity.failed, true);
});
