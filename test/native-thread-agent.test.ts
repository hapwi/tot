import test from "node:test";
import assert from "node:assert/strict";
import {
  knownThreadAgent,
  nativeThreadModel,
  nativeThreadStatus,
  personaThreadAgent,
} from "../web/src/lib/native-thread-agent.ts";
import type { Agent } from "../web/src/lib/api.ts";
import { nativeProviderThread, nativeRun, nativeThread } from "./fixtures/native-projection.ts";
test("a known live thread opens from shell metadata; an unknown one is left to the host", () => {
  const agent = { threadId: "worker", environmentId: null, title: "Review demo" } as Agent;
  assert.equal(knownThreadAgent("worker", undefined, "native", [agent])?.environmentId, "native");
  assert.equal(knownThreadAgent("worker", "other", "native", [agent]), undefined);
  assert.equal(knownThreadAgent("settled", "native", "native", [agent]), undefined);
});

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
test("a persona uses its active run model even when reused provider metadata names an older model", () => {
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
        nativeMetadata: { modelSelection: { instanceId: "claude-work", model: "previous-model" } },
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
    model: "claude-opus",
  });
});

test("a reopened worker paints saved history with the host's live status, never 'Syncing'", () => {
  const agent = { status: "completed", runId: "run-1", attention: null };
  const stale = { status: "running" };
  assert.equal(nativeThreadStatus({ stream: "live", loaded: true, run: null, agent,
    lastRunStatus: "completed", lastReply: "Blocked before implementation." }).label, "Blocked");
  for (const stream of ["connecting", "synchronizing"] as const)
    assert.deepEqual(nativeThreadStatus({ stream, loaded: true, run: stale, agent }), {
      label: "Finished",
      running: false,
    });
  assert.deepEqual(
    nativeThreadStatus({
      stream: "synchronizing",
      loaded: true,
      run: null,
      agent: { status: "running", runId: "run-2", attention: null },
    }),
    { label: "Working", running: true },
  );
  assert.equal(
    nativeThreadStatus({
      stream: "synchronizing",
      loaded: true,
      run: null,
      agent: { ...agent, attention: "question" },
    }).label,
    "Waiting for input",
  );
  assert.equal(
    nativeThreadStatus({ stream: "connecting", loaded: false, run: null, agent }).label,
    "Loading…",
  );
  assert.equal(
    nativeThreadStatus({ stream: "disconnected", loaded: true, run: null, agent }).label,
    "Reconnecting…",
  );
  assert.deepEqual(
    nativeThreadStatus({ stream: "live", loaded: true, run: { status: "waiting" }, agent }),
    {
      label: "Waiting for input",
      running: true,
    },
  );
  assert.equal(
    nativeThreadStatus({ stream: "live", loaded: true, run: null, agent }).label,
    "Finished",
  );
});
