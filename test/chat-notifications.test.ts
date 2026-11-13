import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { InputReceipt, ChatProviderSession } from "../src/shared/settings.ts";
import type { ChatCommand } from "../src/chat/contracts.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import {
  nativeProjection,
  nativeMessage,
  nativeAttempt,
  nativeRun,
} from "./fixtures/native-projection.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { Store } from "../src/store.ts";
const rejection = "Notifications must be server- or provider-created queued messages.";
function fixture(t: test.TestContext) {
  const { store, coordinator } = coordinatorFixture(t, T3ChatCoordinator);
  const event = {
    key: "wake",
    environmentId: "worker-env",
    threadId: "worker",
    runId: "worker-run",
    workId: "work",
    sequence: 1,
    status: "completed",
    observedAt: "today",
  };
  const hash = createHash("sha256")
    .update(JSON.stringify([event]))
    .digest("hex");
  const input: InputReceipt = {
    id: `worker:${hash}`,
    messageId: `tot-event:${hash}`,
    commandId: `tot-chat:tot-event:${hash}`,
    sessionId: "chat",
    workId: "work",
    kind: "tool-result",
    phase: "uncertain",
    createdAt: "2026-10-20",
  };
  const session: ChatProviderSession = {
    id: "chat",
    backend: "tot-t3",
    epoch: "fixture",
    environmentId: "tot",
    projectId: "project",
    threadId: "chat-thread",
    state: "unverified",
    activeInputId: input.id,
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    selection: {
      providerId: "fixture",
      providerTitle: "Fixture",
      modelId: "fixture",
      modelTitle: "Fixture",
    },
  };
  store.set("chat-current-session", session.id);
  coordinator.saveSession(session);
  store.put("work", {
    id: "work",
    project_id: "project",
    coordinator_id: "tot",
    request: "Hi",
    prompt: "",
    status: "unverified",
    error: rejection,
    created_at: "2026-10-20",
    updated_at: "2026-10-20",
  });
  store.set(`provider-input:${input.id}`, input);
  store.set("worker-wake:wake", { ...event, inputId: input.id, phase: "uncertain" });
  const commands: Extract<ChatCommand, { type: "message.dispatch" }>[] = [];
  coordinator.synchronized = true;
  t.mock.method(coordinator, "refreshInstructions", async () => {});
  t.mock.method(coordinator, "command", async (command: ChatCommand) => {
    assert.equal(command.type, "message.dispatch");
    commands.push(command);
    return { sequence: 2 };
  });
  return {
    coordinator,
    values: store,
    input,
    event,
    get work() {
      return coordinator.work("work");
    },
    commands,
  };
}
test("worker updates queue; ordinary messages start immediately", async (t) => {
  for (const notification of [true, false]) {
    const f = fixture(t);
    f.values.set(`provider-input:${f.input.id}`, null);
    f.coordinator.saveSession({
      ...f.coordinator.requireSession(),
      activeInputId: null,
      state: "idle",
    });
    await f.coordinator.send(
      f.coordinator.requireSession(),
      f.work,
      notification ? [f.event] : null,
    );
    assert.equal(
      f.commands[0].dispatchMode?.type,
      notification ? "queue_after_active" : "start_immediately",
    );
    assert.ok(f.commands[0].text.trim());
    if (notification) assert.ok(f.commands[0].text.includes(f.event.runId));
  }
});
async function dispatchedPromise(t: test.TestContext) {
  const f = fixture(t);
  t.mock.method(f.coordinator, "recover", () => {});
  f.values.set(`provider-input:${f.input.id}`, null);
  f.coordinator.saveSession({
    ...f.coordinator.requireSession(),
    activeInputId: null,
    state: "idle",
  });
  // eslint-disable-next-line unicorn/no-thenable -- `then` is the task-then record's follow-up step string, not a promise method
  const promise = {
    // Persisted follow-through text, never a Promise callback.
    // oxlint-disable-next-line unicorn/no-thenable
    then: "Open the combined demo preview",
    sourceWorkId: "work",
    recordedAt: "2026-10-31",
  };
  // Persisted follow-through text, never a Promise callback.
  // oxlint-disable-next-line unicorn/no-thenable
  f.values.set("task-then:work", promise);
  await f.coordinator.send(f.coordinator.requireSession(), f.work, [f.event]);
  assert.deepEqual(
    // Persisted follow-through text, never a Promise callback.
    // oxlint-disable-next-line unicorn/no-thenable
    f.values.get("task-then:work"),
    promise,
    "accepting the model turn is not execution",
  );
  assert.match(f.commands[0].text, /Open the combined demo preview/);
  assert.deepEqual(f.values.get(`provider-input:${f.input.id}`)?.promisedSteps, [
    { taskId: "work", receipt: promise },
  ]);
  return { ...f, promise };
}

for (const status of ["failed", "interrupted", "completed"] as const)
  test(`promised preview steps survive acceptance and restart until a successful exact turn (${status})`, async (t) => {
    const f = await dispatchedPromise(t);
    f.coordinator.close();
    const reopened = new Store(f.coordinator.dataDir);
    const recovered = new T3ChatCoordinator(
      reopened,
      f.coordinator.worker,
      f.coordinator.dataDir,
      "http://127.0.0.1:4317",
      () => {},
    );
    t.mock.method(recovered, "refreshInstructions", async () => {});
    t.mock.method(recovered, "recover", () => {});
    try {
      recovered.receiveRun(
        nativeRun("follow-through", "chat-thread", status, {
          userMessageId: f.commands[0].messageId,
        }),
      );
      // Persisted follow-through text, never a Promise callback.
      // oxlint-disable-next-line unicorn/no-thenable
      assert.deepEqual(reopened.get("task-then:work"), status === "completed" ? null : f.promise);
      assert.equal(f.commands.length, 1, "recovery never replays the browser action or message");
    } finally {
      recovered.close();
      reopened.close();
    }
  });

test("a successful earlier turn cannot consume a new promise or a held task", async (t) => {
  for (const kind of ["new-promise", "hold"]) {
    const f = await dispatchedPromise(t);
    // eslint-disable-next-line unicorn/no-thenable -- `then` is the task-then record's follow-up step string, not a promise method
    const current =
      kind === "new-promise"
        ? // Persisted follow-through text, never a Promise callback.
          // oxlint-disable-next-line unicorn/no-thenable
          { ...f.promise, then: "Open the revised preview", recordedAt: "later" }
        : f.promise;
    // Persisted follow-through text, never a Promise callback.
    // oxlint-disable-next-line unicorn/no-thenable
    f.values.set("task-then:work", current);
    if (kind === "hold")
      f.values.set("ordered-work", {
        version: 1,
        items: [
          { id: "demo", workId: "work", title: "Demo", gate: "deferred", completion: "outcome" },
        ],
      });
    f.coordinator.receiveRun(
      nativeRun("follow-through", "chat-thread", "completed", {
        userMessageId: f.commands[0].messageId,
      }),
    );
    // Persisted follow-through text, never a Promise callback.
    // oxlint-disable-next-line unicorn/no-thenable
    assert.deepEqual(f.values.get("task-then:work"), current);
  }
});

test("recover only a confirmed notification rejection and retain its receipt on retry", async (t) => {
  const f = fixture(t);
  t.mock.method(f.coordinator, "command", async (command: ChatCommand) => {
    assert.equal(command.type, "message.dispatch");
    f.commands.push(command);
    throw Object.assign(
      new Error(
        `Command ${f.input.commandId} was previously rejected: Failed to dispatch orchestration command.`,
      ),
      { publicTag: "OrchestrationV2DispatchCommandError" },
    );
  });
  await f.coordinator.recoverRejectedNotification(nativeProjection());
  assert.equal(f.commands[0].commandId, f.input.commandId);
  assert.equal(f.values.get(`provider-input:${f.input.id}`)?.phase, "rejected");
  assert.equal(f.values.get("worker-wake:wake")?.phase, "rejected");
  f.coordinator.saveSession({
    ...f.coordinator.requireSession(),
    activeInputId: null,
    state: "idle",
  });
  t.mock.method(f.coordinator, "command", async (c: ChatCommand) => {
    assert.equal(c.type, "message.dispatch");
    f.commands.push(c);
    return { sequence: 3 };
  });
  await f.coordinator.send(f.coordinator.requireSession(), f.work, [f.event]);
  assert.notEqual(f.commands[1].commandId, f.input.commandId);
  assert.match(f.commands[1].commandId, /:retry-/);
  assert.equal(f.commands[1].dispatchMode?.type, "queue_after_active");
  assert.equal(
    f.values.get(`provider-input:${f.input.id}`)?.rejectedAttempt?.commandId,
    f.input.commandId,
  );
  await assert.rejects(
    f.coordinator.send(f.coordinator.requireSession(), f.work, [f.event]),
    /Reconcile/,
  );
});
test("lost receipt leaves delivery uncertain and does not queue a retry", async (t) => {
  const f = fixture(t);
  t.mock.method(f.coordinator, "command", async () => {
    throw new Error("Disconnected");
  });
  await assert.rejects(
    f.coordinator.recoverRejectedNotification(nativeProjection()),
    /Disconnected/,
  );
  assert.equal(f.values.get(`provider-input:${f.input.id}`)?.phase, "uncertain");
  assert.equal(f.values.get("worker-wake:wake")?.phase, "uncertain");
});
test("repair an empty notification only when every provider attempt failed before starting", (t) => {
  for (const providerTurnId of [null, "already-started"]) {
    const f = fixture(t);
    const input = {
      ...f.input,
      phase: "terminal",
      status: "failed",
      runId: "failed-run",
      commandId: f.input.commandId + ":queued-v1",
      rejectedAttempt: { rejection },
    };
    f.values.set(`provider-input:${input.id}`, input);
    f.values.set("worker-wake:wake", { ...f.event, inputId: input.id, phase: "accepted" });
    assert.ok(input.messageId);
    f.coordinator.recoverEmptyNotification(
      nativeProjection({
        messages: [
          nativeMessage(input.messageId, {
            notification: {
              source: { kind: "background_task" },
              outcome: "updated",
              summary: "Worker update",
            },
            text: "",
          }),
        ],
        attempts: [nativeAttempt("attempt", "failed-run", { status: "failed", providerTurnId })],
      }),
    );
    assert.equal(
      f.values.get(`provider-input:${input.id}`)?.phase,
      providerTurnId ? "terminal" : "rejected",
    );
    if (!providerTurnId)
      assert.equal(
        f.values.get(`provider-input:${input.id}`)?.rejection,
        "empty-worker-notification",
      );
  }
});
