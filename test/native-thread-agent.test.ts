import test from "node:test";
import assert from "node:assert/strict";
import { knownThreadAgent, personaThreadAgent } from "../web/src/lib/native-thread-agent.ts";
import type { WorkSummaryItem } from "../web/src/lib/api.ts";
const task = {
  title: "Demo",
  projectId: "project",
  project: "Local demo",
  updatedAt: "now",
  threads: [
    {
      threadId: "worker",
      environmentId: "native",
      title: "Review demo",
      status: "completed",
      provider: { instanceId: "codex", driverKind: "codex" },
      model: "test-model",
    },
  ],
} as WorkSummaryItem;
test("registered personas open their native conversation without granting repository access", () => {
  const agent = personaThreadAgent(
    { threadId: "tot-persona:day-planner", name: "Day Planner", attention: "approval" },
    "native",
  );
  assert.equal(agent?.threadId, "tot-persona:day-planner");
  assert.equal(agent?.environmentId, "native");
  assert.equal(agent?.projectId, null);
  assert.equal(agent?.status, "waiting");
  assert.equal(personaThreadAgent({ name: "Not started" }, "native"), undefined);
});
test("settled task metadata opens its exact native thread without needing an active agent", () => {
  const agent = knownThreadAgent("worker", undefined, "native", [], [task]);
  assert.equal(agent?.threadId, "worker");
  assert.equal(agent?.environmentId, "native");
  assert.equal(agent?.projectId, "project");
  assert.equal(agent?.model, "test-model");
  assert.equal(agent?.status, "completed");
  assert.equal(knownThreadAgent("worker", "other", "native", [], [task]), undefined);
  assert.equal(knownThreadAgent("unknown", "native", "native", [], [task]), undefined);
});
