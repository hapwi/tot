import test from "node:test";
import assert from "node:assert/strict";
import {
  knownThreadAgent,
  nativeThreadModel,
  personaThreadAgent,
} from "../web/src/lib/native-thread-agent.ts";
import type { WorkSummaryItem } from "../web/src/lib/api.ts";
import { nativeProviderThread, nativeRun, nativeThread } from "./fixtures/native-projection.ts";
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

test("a persona uses its thread selection on open and its actual provider and model while running", () => {
  const agent = personaThreadAgent({ threadId: "persona", name: "Planner" }, "native")!;
  const thread = nativeThread("persona", {
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-6.1" },
    activeProviderThreadId: "codex-thread",
  });
  const run = nativeRun("run", "persona", "running", {
    providerInstanceId: "claude-work",
    providerThreadId: "claude-thread",
    modelSelection: { instanceId: "claude-work", model: "claude-opus" },
  });
  const projection = {
    thread,
    providerThreads: [
      nativeProviderThread("codex-thread", { providerInstanceId: "codex" }),
      nativeProviderThread("claude-thread", {
        driver: "claudeAgent",
        providerInstanceId: "claude-work",
        nativeMetadata: { modelSelection: { instanceId: "claude-work", model: "claude-opus-5-5" } },
      }),
    ],
  };
  assert.deepEqual(nativeThreadModel(projection, null, agent), {
    providerInstanceId: "codex",
    driverKind: "codex",
    model: "gpt-6.1",
  });
  assert.deepEqual(nativeThreadModel(projection, run, agent), {
    providerInstanceId: "claude-work",
    driverKind: "claudeAgent",
    model: "claude-opus-5-5",
  });
});
