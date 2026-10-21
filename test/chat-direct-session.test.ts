import test from "node:test";
import assert from "node:assert/strict";
import { ChatSession, chatMessageCommand } from "../web/src/lib/chat/session.ts";
import { ChatAcceptanceUnknown, type ChatRpc } from "../web/src/lib/chat/rpc.ts";
import { nativeMessage, nativeProjection, nativeThread } from "./fixtures/native-projection.ts";
import type { ChatCommand } from "../src/chat/contracts.ts";

function setup() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  const calls: { tag: string; input: unknown }[] = [];
  let request: (tag: string, input: unknown) => Promise<unknown> = async () => ({ sequence: 2 });
  const rpc = {
    request: (tag: string, input: unknown) => {
      calls.push({ tag, input });
      return request(tag, input);
    },
    close() {},
  } as unknown as ChatRpc;
  const session = new ChatSession("environment", "thread", rpc, storage);
  const live = (target = session) => {
    target.thread.receive({
      kind: "snapshot",
      snapshotSequence: 1,
      projection: nativeProjection(),
    });
    target.thread.receive({ kind: "synchronized" });
  };
  live();
  const command = () =>
    chatMessageCommand({
      thread: nativeThread("thread"),
      text: "Fixture request",
      attachments: [],
    });
  return {
    session,
    rpc,
    storage,
    values,
    calls,
    live,
    command,
    request: (handler: typeof request) => {
      request = handler;
    },
  };
}

test("native dispatch preserves the exact custom model and options for steering or queued work", () => {
  const thread = nativeThread("thread", {
    modelSelection: {
      instanceId: "custom-provider",
      model: "custom-model",
      options: [
        { id: "reasoningEffort", value: "max" },
        { id: "fastMode", value: true },
      ],
    },
  });
  const steer = chatMessageCommand({
    thread,
    text: "Keep the exact options",
    attachments: [],
    activeRunId: "active",
  });
  const queued = chatMessageCommand({
    thread,
    text: "Next",
    attachments: [],
    activeRunId: "active",
    queue: true,
  });
  assert.equal(steer.modelSelection, thread.modelSelection);
  assert.deepEqual(steer.dispatchMode, { type: "steer_active", targetRunId: "active" });
  assert.deepEqual(queued.dispatchMode, { type: "queue_after_active" });
  assert.notEqual(steer.commandId, queued.commandId);
});

test("the pending command is saved before sending and survives an uncertain acknowledgement and reload", async () => {
  const fixture = setup();
  const command = fixture.command();
  fixture.request(async () => {
    assert.equal(fixture.values.size, 1);
    throw new ChatAcceptanceUnknown();
  });
  await assert.rejects(fixture.session.send(command), ChatAcceptanceUnknown);
  assert.equal(fixture.session.getState().pending?.phase, "unconfirmed");
  const restored = new ChatSession("environment", "thread", fixture.rpc, fixture.storage);
  assert.equal(restored.getState().pending?.command.commandId, command.commandId);
  fixture.live(restored);
  assert.equal(fixture.calls.length, 1);
  await assert.rejects(restored.send(fixture.command()), /previous message/);
  assert.equal(fixture.calls.length, 1);
  fixture.session.close();
  restored.close();
});

test("a native message event confirms the same message even if the command reply is lost", async () => {
  const fixture = setup();
  const command = fixture.command();
  fixture.request(async () => {
    fixture.session.thread.receive({
      kind: "event",
      sequence: 3,
      event: {
        id: "accepted",
        threadId: "thread",
        occurredAt: "2026-10-21T00:00:00Z",
        type: "message.updated",
        payload: nativeMessage(command.messageId),
      },
    });
    throw new ChatAcceptanceUnknown();
  });
  await fixture.session.send(command);
  assert.equal(fixture.session.getState().accepted?.messageId, command.messageId);
  assert.equal(fixture.session.getState().pending, null);
  assert.equal(fixture.values.size, 0);
  fixture.session.close();
});

test("reconciliation reads the saved message identity without redispatching it", async () => {
  const fixture = setup();
  const command = fixture.command();
  fixture.request(async () => {
    throw new ChatAcceptanceUnknown();
  });
  await assert.rejects(fixture.session.send(command));
  fixture.request(async () => nativeProjection({ messages: [nativeMessage(command.messageId)] }));
  await fixture.session.reconcile();
  assert.deepEqual(
    fixture.calls.map((call) => call.tag),
    ["orchestration.dispatchCommand", "orchestration.getThreadProjection"],
  );
  assert.equal(fixture.session.getState().pending, null);
  assert.equal(fixture.session.getState().accepted?.messageId, command.messageId);
  fixture.session.close();
});

test("a definitive rejection retains no false accepted receipt and permits a corrected command", async () => {
  const fixture = setup();
  fixture.request(async () => {
    throw new Error("Command rejected");
  });
  await assert.rejects(fixture.session.send(fixture.command()), /rejected/);
  assert.equal(fixture.session.getState().pending, null);
  assert.equal(fixture.values.size, 0);
  fixture.request(async () => ({ sequence: 3 }));
  const corrected = fixture.command();
  await fixture.session.send(corrected);
  assert.equal(fixture.session.getState().accepted?.commandId, corrected.commandId);
  assert.equal((fixture.calls.at(-1)?.input as ChatCommand).commandId, corrected.commandId);
  fixture.session.close();
});

test("acknowledged optimism cannot be overwritten before its native message arrives", async () => {
  const f = setup();
  const command = f.command();
  await f.session.send(command, {
    text: "Fixture request",
    photoIds: ["local-photo"],
    taskId: "task",
  });
  await assert.rejects(f.session.send(f.command()), /previous message/);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.session.getState().acceptedDraft, {
    text: "Fixture request",
    photoIds: ["local-photo"],
    taskId: "task",
  });
  const restored = new ChatSession("environment", "thread", f.rpc, f.storage);
  f.live(restored);
  restored.thread.receive({
    kind: "event",
    sequence: 3,
    event: {
      id: "accepted",
      threadId: "thread",
      occurredAt: "2026-10-21T00:00:00Z",
      type: "message.updated",
      payload: nativeMessage(command.messageId),
    },
  });
  assert.equal(restored.getState().pending, null);
  assert.deepEqual(restored.getState().acceptedDraft, {
    text: "Fixture request",
    photoIds: ["local-photo"],
    taskId: "task",
  });
  f.session.close();
  restored.close();
});
