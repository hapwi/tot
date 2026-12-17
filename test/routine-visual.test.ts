import test from "node:test";
import assert from "node:assert/strict";
import { isRoutineVisualItem, routineVisualSnapshot } from "../native-viewers/src/lib/chat/routine-visual.ts";
import { routineTools } from "../src/routines.ts";

const routine = (id: string, enabled = true) => ({
  id,
  title: `Routine ${id}`,
  prompt: "Check the build",
  timeZone: "America/Phoenix",
  schedule: { type: "fixed_time", timeOfDay: "09:00" },
  enabled,
  nextRunAt: "2026-11-18T16:00:00.000Z",
  lastRunAt: null,
  lastRunStatus: "never",
  lastError: null,
});
const list = {
  owner: "tot",
  checkedAt: "2026-11-17T12:00:00.000Z",
  timezone: "America/Phoenix",
  total: 3,
  routines: [routine("a"), routine("b", false), { id: "broken" }],
};

test("only a completed routine list the user asked to see becomes a visual", () => {
  const item = {
    type: "dynamic_tool",
    toolName: "mcp__tot__tot_routine",
    status: "completed",
    input: { action: "list", show: true },
  };
  assert.equal(isRoutineVisualItem(item), true);
  assert.equal(isRoutineVisualItem({ ...item, input: { action: "list" } }), false);
  assert.equal(isRoutineVisualItem({ ...item, input: { action: "history", show: true } }), false);
  assert.equal(isRoutineVisualItem({ ...item, status: "running" }), false);
  assert.equal(isRoutineVisualItem({ ...item, toolName: "tot_routine_other" }), false);
});

test("the visual reads the host's list from any provider envelope and drops malformed rows", () => {
  for (const output of [
    list,
    JSON.stringify(list),
    { content: [{ type: "text", text: JSON.stringify(list) }] },
    { structuredContent: list },
  ]) {
    const found = routineVisualSnapshot(output);
    assert.ok(found);
    assert.equal(found.total, 3);
    assert.deepEqual(
      found.data.routines.map((entry) => [entry.id, entry.enabled]),
      [
        ["a", true],
        ["b", false],
      ],
    );
  }
  assert.equal(routineVisualSnapshot({ ...list, owner: "t3" }), undefined);
  assert.equal(routineVisualSnapshot({ ...list, checkedAt: "soon" }), undefined);
  assert.equal(routineVisualSnapshot("not JSON"), undefined);
});

test("tot_routine accepts show and tells the model the chat renders the list", () => {
  const [tool] = routineTools;
  const properties = tool.inputSchema.properties as Record<string, { type?: string }>;
  assert.equal(properties.show?.type, "boolean");
  assert.match(tool.description, /list with show:true/);
});
