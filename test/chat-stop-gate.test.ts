import test from "node:test";
import assert from "node:assert/strict";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { automationPaused, observeAutomationControl } from "../src/chat/automation-pause.ts";
import { RoutineChatRunner } from "../src/chat/routines.ts";
import { WorkerStream } from "../src/provider/worker-stream.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import type { ChatCommand, ChatTurnItem } from "../src/chat/contracts.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { nativeMessage, nativeRun } from "./fixtures/native-projection.ts";

const before = "2026-10-23T10:00:00.000Z";
const stopped = "2026-10-23T10:01:00.000Z";
const after = "2026-10-23T10:02:00.000Z";

function fixture(t: test.TestContext) {
  const f = coordinatorFixture(t, T3ChatCoordinator);
  const chat = f.coordinator;
  const session: ChatProviderSession = {
    id: "session",
    epoch: "epoch",
    backend: "tot-t3",
    environmentId: "tot",
    threadId: "thread",
    projectId: "project",
    state: "idle",
    createdAt: before,
    updatedAt: before,
    selection: {
      providerId: "provider",
      providerTitle: "Provider",
      modelId: "old",
      modelTitle: "Old",
      runtimeMode: "approval-required",
      options: {},
    },
  };
  f.store.set("coordinator-backend", "tot-t3");
  f.store.set("chat-current-session", session.id);
  f.store.set("chat-native-client-since", before);
  chat.saveSession(session);
  chat.synchronized = true;
  t.mock.method(chat, "recover", () => {});
  t.mock.method(chat, "refreshInstructions", async () => {});
  const commands: ChatCommand[] = [];
  t.mock.method(chat, "command", async (command: ChatCommand) => {
    commands.push(command);
    return { sequence: 1 };
  });
  const stop = () =>
    chat.receiveActivity(
      {
        type: "run_interrupt_request",
        threadId: "thread",
        runId: "run",
        startedAt: stopped,
        updatedAt: stopped,
      } as ChatTurnItem,
      2,
    );
  const work = {
    id: "wake",
    project_id: "project",
    coordinator_id: "tot",
    request: "",
    prompt: "",
    status: "queued",
    thread_id: "thread",
    run_id: null,
    message_id: null,
    credential_id: null,
    result: null,
    error: null,
    activity: "[]",
    created_at: before,
    updated_at: before,
  };
  return { ...f, chat, session, commands, stop, work };
}

test("stop blocks request reviews, routines and worker wakes before the provider finishes", async (t) => {
  const f = fixture(t);
  f.stop();
  assert.equal(automationPaused(f.store, f.session), true);
  assert.equal(f.store.get("stopped-run:run"), true);
  f.store.set("chat-request-review:session:older", {
    sessionId: "session",
    epoch: "epoch",
    runId: "older",
    workIds: ["unfinished"],
    phase: "pending",
  });
  assert.equal(f.chat.recoverRequests(), false);
  assert.equal(f.store.get("chat-request-review:session:older")?.phase, "pending");
  assert.equal(new RoutineChatRunner(f.chat).ready(), false);
  await assert.rejects(f.chat.send(f.session, f.work, [{ kind: "worker-result" }]), /stopped/);
  const stream = new WorkerStream(f.store, f.worker, f.chat, () => {});
  t.after(() => stream.close());
  t.mock.method(stream, "settleResults", async () => {});
  // Reaching pending input reads would mean the wake dispatch path passed its stop gate.
  stream.pendingInputs = {
    view: () => {
      throw Error("wake path continued");
    },
    refresh: async () => {},
  };
  await stream.flush();
  assert.deepEqual(f.commands, []);
});

test("stop arriving during instruction refresh prevents an automatic dispatch", async (t) => {
  const f = fixture(t);
  t.mock.method(f.chat, "refreshInstructions", async () => {
    f.stop();
  });
  await assert.rejects(f.chat.send(f.session, f.work, [{ kind: "worker-result" }]), /stopped/);
  assert.deepEqual(f.commands, []);
  assert.equal(f.store.get("provider-input:wake"), null);
});

test("stop survives coordinator replacement; only newer genuine user input reopens automation", (t) => {
  const f = fixture(t);
  f.stop();
  const replacement = new T3ChatCoordinator(
    f.store,
    f.worker,
    f.directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  t.after(() => replacement.close());
  assert.equal(automationPaused(f.store, replacement.session()), true);
  const message = nativeMessage("old", {
    role: "user",
    createdBy: "user",
    creationSource: "web",
    createdAt: before,
  });
  f.chat.receiveMessage(message);
  f.chat.receiveMessage({
    ...message,
    id: "notification",
    createdBy: "agent",
    creationSource: "server",
    createdAt: after,
  });
  assert.equal(automationPaused(f.store, f.session), true);
  f.chat.receiveMessage({ ...message, id: "new", createdAt: after });
  assert.equal(automationPaused(f.store, f.session), false);
  // Replaying an old interrupt after the newer message cannot pause it again.
  f.stop();
  assert.equal(automationPaused(f.store, f.session), false);
  assert.equal(f.store.get("stopped-run:run"), true);
});

test("only a stop request pauses automation; a cut-off run and queue cancellation do not", (t) => {
  const f = fixture(t);
  f.chat.receiveRun(nativeRun("queued", "thread", "cancelled", { completedAt: stopped }));
  assert.equal(automationPaused(f.store, f.session), false);
  // A restart, update or provider failure can end a run interrupted with no one asking to stop.
  f.chat.receiveRun(nativeRun("run", "thread", "interrupted", { completedAt: stopped }));
  assert.equal(automationPaused(f.store, f.session), false);
  assert.equal(f.store.get("stopped-run:run"), null);
  f.stop();
  assert.equal(automationPaused(f.store, f.session), true);
  observeAutomationControl(f.store, f.session, stopped, false);
  assert.equal(automationPaused(f.store, f.session), true);
});

test("existing message receipts establish the stop watermark on first upgrade replay", (t) => {
  const f = fixture(t);
  f.store.set("chat-message-work:session:known", "known");
  f.chat.receiveMessage(
    nativeMessage("known", {
      role: "user",
      createdBy: "user",
      creationSource: "web",
      createdAt: after,
    }),
  );
  f.stop();
  assert.equal(automationPaused(f.store, f.session), false);
});

test("model changes wait for idle and preserve exact options and concurrent run updates", async (t) => {
  const f = fixture(t);
  f.chat.saveSession({
    ...f.session,
    state: "running",
    activeRunId: "run",
    activeInputId: "input",
  });
  f.store.set("chat-access-ceiling", "full-access");
  t.mock.method(f.chat, "discover", async () => ({
    environmentId: "tot",
    providers: [
      {
        instanceId: "provider",
        enabled: true,
        models: [
          {
            slug: "new",
            capabilities: {
              optionDescriptors: [{ id: "effort", type: "select", options: [{ id: "max" }] }],
            },
          },
        ],
      },
    ],
  }));
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    f.commands.push(command);
    f.chat.saveSession({
      ...f.chat.requireSession(),
      state: "running",
      activeRunId: "new-run",
      activeInputId: "new-input",
    });
    return { sequence: 3 };
  });
  await f.chat.select({ providerId: "provider", modelId: "new", options: { effort: "max" } });
  assert.deepEqual(f.commands, []);
  assert.equal(f.chat.session()?.selection.modelId, "old");
  assert.equal(f.store.get("chat-selection")?.modelId, "new");
  assert.ok(f.store.get("chat-pending-selection:session"));
  f.chat.saveSession({
    ...f.chat.requireSession(),
    state: "idle",
    activeRunId: null,
    activeInputId: null,
  });
  await f.chat.applyPendingSelection();
  assert.equal(f.chat.session()?.state, "running");
  assert.equal(f.chat.session()?.activeRunId, "new-run");
  assert.equal(f.store.get("chat-pending-selection:session"), null);
  assert.equal(f.commands.length, 1);
  assert.equal((f.commands[0] as any).type, "thread.model-selection.set");
  assert.deepEqual((f.commands[0] as any).modelSelection, {
    instanceId: "provider",
    model: "new",
    options: [{ id: "effort", value: "max" }],
  });
  f.chat.saveSession({ ...f.chat.requireSession(), state: "running" });
  await assert.rejects(
    f.chat.select({ providerId: "provider", modelId: "new", runtimeMode: "full-access" }),
    /access policy/,
  );
  assert.equal(f.commands.length, 1);
});

test("an uncertain model switch retains the exact command for idempotent reconciliation", async (t) => {
  const f = fixture(t);
  f.store.set("chat-pending-selection:session", {
    selection: { ...f.session.selection, modelId: "next" },
    commandId: "switch",
  });
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    f.commands.push(command);
    if (f.commands.length === 1) throw Error("Lost acknowledgement");
    return { sequence: 4 };
  });
  await assert.rejects(f.chat.applyPendingSelection(), /Lost acknowledgement/);
  assert.ok(f.store.get("chat-pending-selection:session"));
  await f.chat.applyPendingSelection();
  assert.deepEqual(f.commands[0], f.commands[1]);
  assert.equal(f.chat.session()?.selection.modelId, "next");
  assert.equal(f.store.get("chat-pending-selection:session"), null);
});

test("composer option clicks reuse a fresh same-environment catalog without provider rediscovery", async (t) => {
  const f = fixture(t);
  f.store.set("chat-catalog", {
    environmentId: "tot",
    checkedAt: new Date().toISOString(),
    sourceError: null,
    hostSetupNotice: null,
    providers: [
      {
        instanceId: "provider",
        enabled: true,
        models: [
          {
            slug: "old",
            capabilities: {
              optionDescriptors: [
                { id: "effort", type: "select", options: [{ id: "high" }, { id: "low" }] },
              ],
            },
          },
        ],
      },
    ],
  } as never);
  t.mock.method(f.chat, "discover", async () =>
    assert.fail("Option clicks rediscovered the provider"),
  );
  await f.chat.select({ providerId: "provider", modelId: "old", options: { effort: "low" } });
  assert.equal(f.store.get("chat-selection")?.options?.effort, "low");
  await assert.rejects(
    f.chat.select({ providerId: "provider", modelId: "old", options: { effort: "invented" } }),
    /exact Tot Chat model catalog/,
  );
  assert.equal(f.store.get("chat-selection")?.options?.effort, "low");
});

for (const invalid of ["expired", "other environment"])
  test(`composer choices refresh a catalog from ${invalid}`, async (t) => {
    const f = fixture(t);
    const catalog = {
      environmentId: "tot",
      checkedAt: new Date().toISOString(),
      sourceError: null,
      hostSetupNotice: null,
      providers: [{ instanceId: "provider", enabled: true, models: [{ slug: "old" }] }],
    };
    f.store.set("chat-catalog", {
      ...catalog,
      ...(invalid === "expired" ? { checkedAt: "2026-01-01" } : { environmentId: "foreign" }),
    } as never);
    const discover = t.mock.method(f.chat, "discover", async () => catalog);
    await f.chat.select({ providerId: "provider", modelId: "old", options: {} });
    assert.equal(discover.mock.callCount(), 1);
  });

test("fresh model selection defaults to full access and respects a saved lower grant", async (t) => {
  const f = fixture(t);
  f.store.delete("chat-current-session");
  t.mock.method(f.chat, "discover", async () => ({
    environmentId: "tot",
    providers: [{ instanceId: "provider", enabled: true, models: [{ slug: "old" }] }],
  } as never));
  const input = { providerId: "provider", modelId: "old" };
  assert.equal((await f.chat.select(input)).runtimeMode, "full-access");
  assert.equal(f.store.get("chat-access-ceiling"), "full-access");
  await f.chat.select({ ...input, runtimeMode: "approval-required" }, { authorizeRuntimeMode: true });
  assert.equal((await f.chat.select(input)).runtimeMode, "approval-required");
});

test("explicit authenticated access selection updates the ceiling while programmatic escalation stays gated", async (t) => {
  const f = fixture(t);
  f.store.set("chat-catalog", {
    environmentId: "tot",
    checkedAt: new Date().toISOString(),
    sourceError: null,
    hostSetupNotice: null,
    providers: [
      {
        instanceId: "provider",
        enabled: true,
        supportedRuntimeModes: ["approval-required", "full-access"],
        models: [{ slug: "old" }],
      },
    ],
  } as never);
  const input = {
    providerId: "provider",
    modelId: "old",
    options: {},
    runtimeMode: "full-access" as const,
  };
  await assert.rejects(f.chat.select(input), /explicitly authorized/);
  assert.equal(f.store.get("chat-access-ceiling", "approval-required"), "approval-required");
  await f.chat.select(input, { authorizeRuntimeMode: true });
  assert.equal(f.store.get("chat-access-ceiling"), "full-access");
  assert.equal(f.chat.session()?.selection.runtimeMode, "full-access");
  assert.ok(
    f.commands.some(
      (command) =>
        command.type === "thread.runtime-mode.set" && command.runtimeMode === "full-access",
    ),
  );
  await f.chat.select(
    { ...input, runtimeMode: "approval-required" },
    { authorizeRuntimeMode: true },
  );
  assert.equal(f.store.get("chat-access-ceiling"), "approval-required");
  await assert.rejects(f.chat.select(input), /explicitly authorized/);
});

test("explicit access authorization cannot bypass pending decisions or provider mode support", async (t) => {
  const f = fixture(t);
  f.store.set("chat-catalog", {
    environmentId: "tot",
    checkedAt: new Date().toISOString(),
    sourceError: null,
    hostSetupNotice: null,
    providers: [
      {
        instanceId: "provider",
        enabled: true,
        supportedRuntimeModes: ["approval-required"],
        models: [{ slug: "old" }],
      },
    ],
  } as never);
  const input = { providerId: "provider", modelId: "old", runtimeMode: "full-access" as const };
  await assert.rejects(
    f.chat.select(input, { authorizeRuntimeMode: true }),
    /explicitly authorized/,
  );
  assert.equal(f.store.get("chat-access-ceiling", "approval-required"), "approval-required");
  f.chat.saveSession({ ...f.chat.requireSession(), state: "running" });
  await assert.rejects(f.chat.select(input, { authorizeRuntimeMode: true }), /access policy/);
  assert.equal(f.store.get("chat-access-ceiling", "approval-required"), "approval-required");
});
