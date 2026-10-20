import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
const rejection = "Notifications must be server- or provider-created queued messages.";
function fixture() {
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
  const input = {
    id: `worker:${hash}`,
    messageId: `tot-event:${hash}`,
    commandId: `tot-chat:tot-event:${hash}`,
    sessionId: "chat",
    workId: "work",
    kind: "tool-result",
    phase: "uncertain",
  };
  let session = {
    id: "chat",
    threadId: "chat-thread",
    state: "unverified",
    activeInputId: input.id,
  };
  const work = { id: "work", request: "Hi", error: rejection };
  const values = new Map([
    [`provider-input:${input.id}`, input],
    ["wake", { ...event, inputId: input.id, phase: "uncertain" }],
  ]);
  const coordinator = Object.create(T3ChatCoordinator.prototype);
  const commands = [];
  Object.assign(coordinator, {
    synchronized: true,
    session: () => session,
    saveSession: (s: { id: string; threadId: string; state: string; activeInputId: string }) => {
      session = s;
    },
    work: () => work,
    update: (_, patch) => Object.assign(work, patch),
    refreshInstructions: async () => {},
    notify: () => {},
    store: {
      get: (k: string, d) => (values.has(k) ? values.get(k) : d),
      set: (
        k: string,
        v: {
          id: string;
          messageId: string;
          commandId: string;
          sessionId: string;
          workId: string;
          kind: string;
          phase: string;
        },
      ) => values.set(k, v),
      transaction: (fn) => fn(),
      db: {
        prepare: () => ({
          get: () => ({ key: "wake", value: JSON.stringify(values.get("wake")) }),
        }),
      },
    },
    command: async (c) => {
      commands.push(c);
      return { sequence: 2 };
    },
  });
  return { coordinator, values, input, event, work, commands };
}
test("worker updates queue; ordinary messages start immediately", async () => {
  for (const notification of [true, false]) {
    const f = fixture();
    f.values.delete(`provider-input:${f.input.id}`);
    f.coordinator.saveSession({ id: "chat", threadId: "chat-thread", state: "idle" });
    await f.coordinator.send(f.coordinator.session(), f.work, notification ? [f.event] : null);
    assert.equal(
      f.commands[0].dispatchMode.type,
      notification ? "queue_after_active" : "start_immediately",
    );
    assert.ok(f.commands[0].text.trim());
    if (notification) assert.ok(f.commands[0].text.includes(f.event.runId));
  }
});
test("recover only a confirmed notification rejection and retain its receipt on retry", async () => {
  const f = fixture();
  f.coordinator.command = async (command) => {
    f.commands.push(command);
    throw Object.assign(
      new Error(
        `Command ${f.input.commandId} was previously rejected: Failed to dispatch orchestration command.`,
      ),
      { publicTag: "OrchestrationV2DispatchCommandError" },
    );
  };
  await f.coordinator.recoverRejectedNotification({ messages: [], runs: [] });
  assert.equal(f.commands[0].commandId, f.input.commandId);
  assert.equal(f.values.get(`provider-input:${f.input.id}`).phase, "rejected");
  assert.equal(f.values.get("wake").phase, "rejected");
  f.coordinator.saveSession({ id: "chat", threadId: "chat-thread", state: "idle" });
  f.coordinator.command = async (c) => {
    f.commands.push(c);
    return { sequence: 3 };
  };
  await f.coordinator.send(f.coordinator.session(), f.work, [f.event]);
  assert.notEqual(f.commands[1].commandId, f.input.commandId);
  assert.match(f.commands[1].commandId, /:retry-/);
  assert.equal(f.commands[1].dispatchMode.type, "queue_after_active");
  assert.equal(
    f.values.get(`provider-input:${f.input.id}`).rejectedAttempt.commandId,
    f.input.commandId,
  );
  await assert.rejects(f.coordinator.send(f.coordinator.session(), f.work, [f.event]), /Reconcile/);
});
test("lost receipt leaves delivery uncertain and does not queue a retry", async () => {
  const f = fixture();
  f.coordinator.command = async () => {
    throw new Error("Disconnected");
  };
  await assert.rejects(
    f.coordinator.recoverRejectedNotification({ messages: [], runs: [] }),
    /Disconnected/,
  );
  assert.equal(f.values.get(`provider-input:${f.input.id}`).phase, "uncertain");
  assert.equal(f.values.get("wake").phase, "uncertain");
});
test("repair an empty notification only when every provider attempt failed before starting", () => {
  for (const providerTurnId of [null, "already-started"]) {
    const f = fixture();
    const input = {
      ...f.input,
      phase: "terminal",
      status: "failed",
      runId: "failed-run",
      commandId: f.input.commandId + ":queued-v1",
      rejectedAttempt: { rejection },
    };
    f.values.set(`provider-input:${input.id}`, input);
    f.coordinator.store.db.prepare = () => ({
      all: () => [
        {
          key: "wake",
          value: JSON.stringify({ ...f.event, inputId: input.id, phase: "accepted" }),
        },
      ],
    });
    f.coordinator.recoverEmptyNotification({
      turnItems: [],
      messages: [{ id: input.messageId, notification: {}, text: "", attachments: [] }],
      attempts: [{ runId: "failed-run", status: "failed", providerTurnId }],
    });
    assert.equal(
      f.values.get(`provider-input:${input.id}`).phase,
      providerTurnId ? "terminal" : "rejected",
    );
    if (!providerTurnId)
      assert.equal(
        f.values.get(`provider-input:${input.id}`).rejection,
        "empty-worker-notification",
      );
  }
});
