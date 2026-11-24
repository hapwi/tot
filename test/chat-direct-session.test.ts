import test from "node:test";
import {
  awaitAttachments,
  localAttachment,
  attachmentRecovery,
  completeAttachment,
} from "../web/src/lib/chat/attachment-draft.ts";
import assert from "node:assert/strict";
import {
  ChatSession,
  chatMessageCommand,
  chatWorking,
  foregroundChatRun,
  type MessageCommand,
} from "../web/src/lib/chat/session.ts";
import { ChatAcceptanceUnknown, type ChatRpc } from "../web/src/lib/chat/rpc.ts";
import {
  nativeMessage,
  nativeProjection,
  nativeThread,
  nativeRun,
} from "./fixtures/native-projection.ts";
import type { ChatCommand, ChatProjection } from "../src/chat/contracts.ts";

test("an internal project follow-through does not appear as foreground work", () => {
  const run = nativeRun("check", "thread", "running");
  const input = nativeMessage(run.userMessageId!, {
    runId: run.id,
    role: "user",
    createdBy: "agent",
    notification: {
      source: { kind: "background_task" },
      outcome: "updated",
      summary: "Calendar follow-through",
    },
  });
  const projection = nativeProjection({ runs: [run], messages: [input] });
  assert.equal(foregroundChatRun(projection), null);
  const followup = nativeMessage("steered", { runId: run.id, role: "user", createdBy: "user" });
  assert.equal(foregroundChatRun({ ...projection, messages: [input, followup] }), run);
});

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
  let connectionChanged: ((connected: boolean) => void) | undefined;
  const rpc = {
    subscribeConnection: (listener: (connected: boolean) => void) => {
      connectionChanged = listener;
      return () => {
        connectionChanged = undefined;
      };
    },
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
    connected: (value: boolean) => connectionChanged?.(value),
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

test("bookkeeping events retain the conversation list inputs while advancing the transport cursor", async () => {
  const f = setup();
  const tick = (sequence: number) =>
    f.session.thread.receive({
      kind: "event",
      sequence,
      event: {
        id: `event-${sequence}`,
        type: "checkpoint.captured",
        threadId: "thread",
        occurredAt: "2026-10-25",
        payload: { id: `checkpoint-${sequence}` },
      },
    } as never);
  const initial = f.session.getState();
  tick(2);
  assert.equal(f.session.getState().sequence, 2);
  assert.equal(
    f.session.getState().projection?.visibleTurnItems,
    initial.projection?.visibleTurnItems,
  );
  assert.equal(f.session.getState().optimistic, initial.optimistic);
  f.request(async () => {
    throw new ChatAcceptanceUnknown();
  });
  await assert.rejects(f.session.send(f.command()), ChatAcceptanceUnknown);
  const pending = f.session.getState().optimistic;
  for (let sequence = 3; sequence < 10; sequence++) tick(sequence);
  assert.equal(
    f.session.getState().optimistic,
    pending,
    "a retained uncertain send does not rebuild rows on each checkpoint",
  );
  assert.equal(f.session.getState().pending?.phase, "unconfirmed");
  assert.equal(f.calls.length, 1, "bookkeeping never resends a pending message");
  f.session.close();
});

test("native dispatch steers available active work and preserves the exact custom model and options", () => {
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
    projection: nativeProjection({ runs: [nativeRun("active", "thread", "running")] }),
  });
  const idle = chatMessageCommand({
    thread,
    text: "Next",
    attachments: [],
  });
  assert.equal(steer.modelSelection, thread.modelSelection);
  assert.deepEqual(steer.dispatchMode, { type: "steer_active", targetRunId: "active" });
  assert.deepEqual(idle.dispatchMode, { type: "start_immediately" });
  assert.equal(steer.deliveryIntent, "auto");
  assert.equal(steer.preserveActiveModel, true);
  assert.equal(
    idle.deliveryIntent,
    "auto",
    "let the backend resolve a run not yet in local history",
  );
  assert.notEqual(steer.commandId, idle.commandId);
});

test("three consecutive user messages stay in one active turn before the assistant responds", async () => {
  const f = setup();
  let sequence = 2;
  const projection = nativeProjection({
    runs: [nativeRun("active", "thread", "running", { userMessageId: "first" })],
    messages: [nativeMessage("first", { role: "user", text: "hi", runId: "active" })],
  });
  f.session.thread.receive({ kind: "snapshot", snapshotSequence: sequence++, projection });
  f.session.thread.receive({ kind: "synchronized" });
  const messages = [...projection.messages];
  for (const text of ["are you fixed?", "hello?"]) {
    const command = chatMessageCommand({
      thread: projection.thread,
      projection,
      text,
      attachments: [],
    });
    await f.session.send(command);
    messages.push(nativeMessage(command.messageId, { role: "user", text, runId: "active" }));
    f.session.thread.receive({
      kind: "snapshot",
      snapshotSequence: sequence++,
      projection: { ...projection, messages: [...messages] },
    });
    f.session.thread.receive({ kind: "synchronized" });
    assert.equal(f.session.getState().pending, null);
  }
  assert.deepEqual(
    f.calls.map((call) => (call.input as MessageCommand).dispatchMode),
    [
      { type: "steer_active", targetRunId: "active" },
      { type: "steer_active", targetRunId: "active" },
    ],
  );
  assert.deepEqual(
    f.session.getState().projection?.messages.map((message) => message.text),
    ["hi", "are you fixed?", "hello?"],
  );
  assert.equal(f.session.getState().projection?.runs.length, 1);
  assert.equal(f.calls.length, 2);
  f.session.close();
});

function compactionProjection(status: "running" | "completed" = "running"): ChatProjection {
  return nativeProjection({
    runs: [nativeRun("active", "thread", "running")],
    messages: [nativeMessage("user:active", { runId: "active" })],
    turnItems: [
      {
        id: "compaction",
        threadId: "thread",
        runId: "active",
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 2,
        status,
        title: "Compacting context",
        startedAt: "2026-10-25T00:00:00Z",
        completedAt: null,
        updatedAt: "2026-10-25T00:00:00Z",
        type: "compaction",
        driver: "codex",
      },
    ],
  });
}

test("compaction accepts a queued follow-up without waiting for the refresh or clearing the next draft", async (t) => {
  const f = setup();
  t.after(() => f.session.close());
  const projection = compactionProjection();
  f.session.thread.receive({ kind: "snapshot", snapshotSequence: 2, projection });
  f.session.thread.receive({ kind: "synchronized" });
  const command = chatMessageCommand({
    thread: projection.thread,
    projection,
    text: "Keep this follow-up",
    attachments: [],
  });
  t.diagnostic(
    JSON.stringify({ stage: "dispatch-during-compaction", mode: command.dispatchMode.type }),
  );
  assert.deepEqual(command.dispatchMode, { type: "queue_after_active" });
  const draft = { text: command.text, photoIds: [], taskId: "retained-task", context: "[]" };
  let acknowledge!: () => void;
  f.request(
    () =>
      new Promise<void>((resolve) => {
        acknowledge = resolve;
      }),
  );
  const delivery = f.session.send(command, draft, {
    onStaged: () => f.storage.setItem("next-draft", "New input during refresh"),
  });
  const saved = JSON.parse([...f.values.values()].find((value) => value.startsWith("["))!)[0];
  assert.deepEqual(saved.command, command);
  assert.deepEqual(saved.draft, draft);
  f.session.thread.receive({
    kind: "event",
    sequence: 3,
    event: {
      id: "queued-follow-up",
      type: "message.updated",
      threadId: "thread",
      occurredAt: "2026-10-25T00:00:01Z",
      payload: nativeMessage(command.messageId, { text: command.text }),
    },
  });
  assert.equal(f.session.getState().pending, null);
  assert.equal(f.session.getState().status, "live");
  assert.equal(f.session.getState().projection?.turnItems, projection.turnItems);
  assert.equal(f.session.getState().projection?.runs[0].status, "running");
  assert.equal(f.session.getState().accepted?.messageId, command.messageId);
  assert.equal(f.storage.getItem("next-draft"), "New input during refresh");
  assert.equal(f.calls.length, 1, "acceptance needs no retry or context rebuild");
  acknowledge();
  await delivery;
  t.diagnostic(
    JSON.stringify({
      stage: "accepted-before-compaction-finishes",
      dispatches: f.calls.length,
      status: f.session.getState().status,
    }),
  );
});

test("compaction dispatch guards only the active refresh and queues compact requests before their first event", () => {
  const projection = compactionProjection();
  const dispatch = (state: ChatProjection, text = "Follow-up") =>
    chatMessageCommand({
      thread: state.thread,
      projection: state,
      text,
      attachments: [],
    }).dispatchMode;
  assert.deepEqual(dispatch(compactionProjection("completed")), {
    type: "steer_active",
    targetRunId: "active",
  });
  assert.deepEqual(
    dispatch({
      ...projection,
      turnItems: projection.turnItems.map((item) => ({ ...item, runId: "older" })),
    }),
    { type: "steer_active", targetRunId: "active" },
  );
  assert.deepEqual(dispatch({ ...projection, runs: [] }), { type: "start_immediately" });
  assert.deepEqual(
    dispatch({
      ...projection,
      turnItems: [],
      messages: [nativeMessage("user:active", { text: " /COMPACT " })],
    }),
    { type: "queue_after_active" },
  );
  assert.deepEqual(dispatch({ ...projection, turnItems: [] }, "/compact"), {
    type: "queue_after_active",
  });
  for (const status of ["preparing", "starting", "waiting"] as const)
    assert.deepEqual(
      dispatch({ ...projection, turnItems: [], runs: [nativeRun("active", "thread", status)] }),
      { type: "queue_after_active" },
    );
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
  fixture.request(async () => ({ sequence: 3 }));
  await restored.send(fixture.command());
  assert.equal(fixture.calls.length, 2);
  assert.equal(restored.getState().pendingSends[0].command.commandId, command.commandId);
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

test("an uncertain send is confirmed automatically while history is replaying", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = setup(),
    command = f.command();
  t.after(() => f.session.close());
  f.connected(true);
  f.session.thread.receive({
    kind: "snapshot",
    snapshotSequence: 2,
    projection: nativeProjection(),
  });
  f.request(async (tag) => {
    if (tag === "orchestration.dispatchCommand") throw new ChatAcceptanceUnknown();
    return nativeProjection({ messages: [nativeMessage(command.messageId)] });
  });
  await assert.rejects(f.session.send(command), ChatAcceptanceUnknown);
  t.mock.timers.tick(0);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.session.getState().status, "synchronizing");
  assert.equal(f.session.getState().pending, null);
  assert.equal(f.session.getState().accepted?.messageId, command.messageId);
  assert.equal(f.values.size, 0);
  assert.deepEqual(
    f.calls.map((call) => call.tag),
    ["orchestration.dispatchCommand", "orchestration.getThreadProjection"],
  );
});

test("a restored receipt is checked once on reconnection despite repeated stream updates", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = setup(),
    command = f.command();
  f.request(async () => {
    throw new ChatAcceptanceUnknown();
  });
  await assert.rejects(f.session.send(command));
  f.session.close();
  const restored = new ChatSession("environment", "thread", f.rpc, f.storage);
  t.after(() => restored.close());
  let finish!: (projection: ChatProjection) => void;
  f.request(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  f.connected(true);
  f.live(restored);
  t.mock.timers.tick(0);
  await new Promise((resolve) => setImmediate(resolve));
  for (let sequence = 2; sequence < 8; sequence++) {
    restored.thread.receive({
      kind: "snapshot",
      snapshotSequence: sequence,
      projection: nativeProjection(),
    });
  }
  t.mock.timers.tick(15000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    f.calls.filter((call) => call.tag === "orchestration.getThreadProjection").length,
    1,
  );
  finish(nativeProjection({ messages: [nativeMessage(command.messageId)] }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(restored.getState().pending, null);
  assert.equal(restored.getState().accepted?.messageId, command.messageId);
  assert.equal(f.calls.filter((call) => call.tag === "orchestration.dispatchCommand").length, 1);
});

test("delivery observation retries read failures and absence without resending, and stops on close", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = setup(),
    command = f.command();
  t.after(() => f.session.close());
  f.connected(true);
  let reads = 0;
  f.request(async (tag) => {
    if (tag === "orchestration.dispatchCommand") throw new ChatAcceptanceUnknown();
    if (++reads === 1) throw new Error("Temporary read failure");
    return nativeProjection();
  });
  await assert.rejects(f.session.send(command), ChatAcceptanceUnknown);
  for (const delay of [0, 1000, 2000]) {
    t.mock.timers.tick(delay);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(reads, 3);
  assert.equal(f.session.getState().pending?.command.commandId, command.commandId);
  assert.equal(f.calls.filter((call) => call.tag === "orchestration.dispatchCommand").length, 1);
  f.session.close();
  t.mock.timers.tick(30000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 3);
});

test("an absent message stays saved quietly; explicit retry retains its original command and attachments", async () => {
  const f = setup();
  const command = {
    ...f.command(),
    attachments: [
      {
        type: "file" as const,
        id: "uploaded",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 12,
      },
    ],
  };
  f.request(async () => {
    throw new ChatAcceptanceUnknown();
  });
  await assert.rejects(f.session.send(command));
  f.request(async (tag) =>
    tag === "orchestration.getThreadProjection" ? nativeProjection() : { sequence: 3 },
  );
  assert.equal(await f.session.reconcile(), false);
  assert.equal(f.session.getState().pending?.phase, "unconfirmed");
  assert.equal(f.calls.filter((call) => call.tag === "orchestration.dispatchCommand").length, 1);
  await Promise.all([f.session.retryPending(), f.session.retryPending()]);
  const sends = f.calls.filter((call) => call.tag === "orchestration.dispatchCommand");
  assert.equal(sends.length, 2, "concurrent retry clicks must share the original send");
  assert.deepEqual(
    sends[1].input,
    command,
    "no new message, command, model, attachment or steering identity",
  );
  assert.equal(f.session.getState().pending, null);
  f.session.close();
});

test("retry checks streamed visible messages too and does not resend an already delivered input", async () => {
  const f = setup(),
    command = f.command();
  f.request(async () => {
    throw new ChatAcceptanceUnknown();
  });
  await assert.rejects(f.session.send(command));
  f.request(async () =>
    nativeProjection({
      visibleTurnItems: [
        {
          position: 0,
          sourceThreadId: "thread",
          sourceItemId: "item",
          visibility: "local",
          item: {
            id: "item",
            type: "user_message",
            messageId: command.messageId,
            text: command.text,
            threadId: "thread",
            runId: null,
            nodeId: null,
            ordinal: 1,
            status: "completed",
            createdAt: "2026-10-26",
            updatedAt: "2026-10-26",
            attachments: [],
            inputIntent: "normal",
          },
        },
      ],
    }),
  );
  await f.session.retryPending();
  assert.equal(f.calls.filter((call) => call.tag === "orchestration.dispatchCommand").length, 1);
  assert.equal(f.session.getState().pending, null);
  assert.equal(f.session.getState().accepted?.messageId, command.messageId);
  f.session.close();
});

test("a failed delivery check never resends; a second lost acknowledgement retains the same receipt", async () => {
  const f = setup(),
    command = f.command();
  f.request(async () => {
    throw new ChatAcceptanceUnknown();
  });
  await assert.rejects(f.session.send(command));
  f.request(async () => {
    throw new Error("Disconnected");
  });
  await assert.rejects(f.session.retryPending(), /Disconnected/);
  assert.equal(f.calls.filter((call) => call.tag === "orchestration.dispatchCommand").length, 1);
  f.request(async (tag) => {
    if (tag === "orchestration.getThreadProjection") return nativeProjection();
    throw new ChatAcceptanceUnknown();
  });
  await assert.rejects(f.session.retryPending(), ChatAcceptanceUnknown);
  assert.equal(f.session.getState().pending?.phase, "unconfirmed");
  assert.deepEqual(JSON.parse([...f.values.values()][0])[0].command, command);
  f.session.close();
});

test("a late delivery check cannot clear a newer pending message", async () => {
  const f = setup(),
    first = f.command();
  f.request(async () => {
    throw new ChatAcceptanceUnknown();
  });
  await assert.rejects(f.session.send(first));
  let complete!: (value: ChatProjection) => void;
  f.request(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const check = f.session.reconcile();
  f.session.thread.receive({
    kind: "snapshot",
    snapshotSequence: 3,
    projection: nativeProjection({ messages: [nativeMessage(first.messageId)] }),
  });
  f.session.thread.receive({ kind: "synchronized" });
  const next = f.command();
  f.request(async () => {
    throw new ChatAcceptanceUnknown();
  });
  await assert.rejects(f.session.send(next));
  complete(nativeProjection({ messages: [nativeMessage(first.messageId)] }));
  await check;
  assert.equal(f.session.getState().pending?.command.commandId, next.commandId);
  assert.equal(JSON.parse([...f.values.values()][0])[0].command.commandId, next.commandId);
  f.session.close();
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
  assert.equal((fixture.calls.at(-1)!.input as ChatCommand).commandId, corrected.commandId);
  fixture.session.close();
});

test("acknowledged optimism stays intact while a follow-up can be sent", async () => {
  const f = setup();
  const command = f.command();
  const draft = { text: "Fixture request", photoIds: ["local-photo"], taskId: "task" };
  await f.session.send(command, draft);
  const first = f.session.getState().optimistic[0];
  assert.deepEqual(f.session.getState().acceptedDraft, draft);
  await f.session.send(f.command());
  assert.equal(f.calls.length, 2);
  assert.equal(f.session.getState().optimistic[0], first);
  assert.deepEqual(first.draft, draft);
  assert.equal(first.phase, "accepted");
  f.session.close();
});

test("a message is visible synchronously; response activity starts when it is sent and ends with its run", async () => {
  const f = setup();
  const command = f.command();
  let acknowledge!: () => void;
  const observed: boolean[] = [];
  f.session.subscribe(() => observed.push(chatWorking(f.session.getState())));
  f.request(
    () =>
      new Promise((resolve) => {
        acknowledge = () => resolve({ sequence: 2 });
      }),
  );
  const sent = f.session.send(command);
  assert.equal(f.session.getState().optimistic[0].command.messageId, command.messageId);
  assert.equal(chatWorking(f.session.getState()), true);
  assert.equal(observed.at(-1), true, "a sent message shows Tot working before acceptance returns");
  acknowledge();
  await sent;
  assert.equal(
    chatWorking(f.session.getState()),
    true,
    "acknowledged input waits for its response",
  );
  f.session.thread.receive({
    kind: "snapshot",
    snapshotSequence: 3,
    projection: nativeProjection({ messages: [nativeMessage(command.messageId)] }),
  });
  assert.equal(f.session.getState().pending, null);
  assert.equal(f.session.getState().optimistic.length, 1);
  assert.equal(f.session.getState().optimistic[0].phase, "accepted");
  const item = {
    type: "user_message" as const,
    id: "turn",
    messageId: command.messageId,
    threadId: "thread",
    runId: null,
    nodeId: null,
    ordinal: 1,
    status: "completed" as const,
    text: command.text,
    attachments: [],
    createdAt: "2026-10-23T00:00:00Z",
    updatedAt: "2026-10-23T00:00:00Z",
  };
  f.session.thread.receive({
    kind: "snapshot",
    snapshotSequence: 4,
    projection: nativeProjection({
      messages: [nativeMessage(command.messageId)],
      visibleTurnItems: [
        { position: 0, sourceThreadId: "thread", sourceItemId: "turn", visibility: "local", item },
      ],
      runs: [nativeRun("run", "thread", "completed", { userMessageId: command.messageId })],
    }),
  });
  assert.equal(f.session.getState().optimistic.length, 0);
  assert.equal(chatWorking(f.session.getState()), false);
  f.session.thread.receive({
    kind: "snapshot",
    snapshotSequence: 5,
    projection: nativeProjection(),
  });
  assert.equal(
    chatWorking(f.session.getState()),
    false,
    "bounded history cannot revive work from an old accepted receipt",
  );
  f.session.close();
});

test("rejected and uncertain sends do not show false ongoing work", async () => {
  const f = setup();
  f.request(async () => {
    throw new Error("Rejected");
  });
  await assert.rejects(f.session.send(f.command()));
  assert.equal(f.session.getState().optimistic.length, 0);
  assert.equal(chatWorking(f.session.getState()), false);
  f.request(async () => {
    throw new ChatAcceptanceUnknown();
  });
  await assert.rejects(f.session.send(f.command()));
  assert.equal(f.session.getState().optimistic.length, 1);
  assert.equal(chatWorking(f.session.getState()), false);
  f.session.close();
});

const localImage = {
  id: "local-photo",
  type: "image" as const,
  name: "fixture.png",
  mimeType: "image/png",
  sizeBytes: 68,
  url: "data:image/png;base64,fixture",
};

test("uploading stages the long message and local image before upload or acceptance, without duplicate dispatch", async () => {
  const f = setup();
  const command = { ...f.command(), text: "Long fixture. ".repeat(2000) };
  let finishUpload!: (value: { attachments: MessageCommand["attachments"] }) => void;
  let acknowledge!: () => void;
  f.request(
    () =>
      new Promise((resolve) => {
        acknowledge = () => resolve({ sequence: 2 });
      }),
  );
  let staged = 0;
  const sent = f.session.send(
    command,
    { text: command.text, photoIds: ["local-photo"] },
    {
      localAttachments: [localImage],
      prepare: () =>
        new Promise((resolve) => {
          finishUpload = resolve;
        }),
      onStaged: () => {
        staged++;
      },
    },
  );
  assert.equal(f.session.getState().pending?.phase, "uploading");
  assert.equal(
    chatWorking(f.session.getState()),
    false,
    "upload progress belongs beside attachments",
  );
  assert.equal(f.session.getState().optimistic[0].command.text.length, 28000);
  assert.deepEqual(f.session.getState().optimistic[0].localAttachments, [localImage]);
  assert.equal(f.session.getState().accepted, null);
  assert.equal(staged, 0, "native dispatch waits until the attachments are ready");
  assert.equal(f.values.size, 1, "the draft is saved before the composer hands off its images");
  const restored = new ChatSession("environment", "thread", f.rpc, f.storage);
  assert.equal(restored.getState().pending?.phase, "uploading");
  await restored.retryPending();
  assert.equal(
    f.calls.length,
    0,
    "an unfinished upload cannot retry as a message without attachments",
  );
  assert.deepEqual(restored.recoverPreparing()?.draft, {
    text: command.text,
    photoIds: ["local-photo"],
  });
  assert.equal(restored.getState().pending, null);
  assert.equal(
    restored.recoverPreparing(),
    null,
    "upload recovery runs only once and never dispatches",
  );
  restored.close();
  assert.equal(f.calls.length, 0);
  await assert.rejects(f.session.send(command), /already has a delivery receipt/);
  const attachment = {
    type: "image",
    id: "native-image",
    name: "fixture.png",
    mimeType: "image/png",
    sizeBytes: 68,
  };
  finishUpload({ attachments: [attachment] });
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  assert.equal(f.session.getState().pending?.phase, "sending");
  assert.equal(chatWorking(f.session.getState()), true, "a dispatched message shows Tot working");
  assert.equal(f.session.getState().accepted, null);
  assert.equal(staged, 1);
  assert.equal(f.values.size, 1);
  assert.deepEqual(f.calls, [
    { tag: "orchestration.dispatchCommand", input: { ...command, attachments: [attachment] } },
  ]);
  acknowledge();
  await sent;
  assert.equal(f.session.getState().pending, null);
  assert.equal(chatWorking(f.session.getState()), true);
  assert.equal(f.session.getState().accepted?.messageId, command.messageId);
  assert.equal(f.calls.length, 1);
  f.session.close();
});

test("closing during attachment preparation retains the recovery receipt and prevents late dispatch", async () => {
  const f = setup();
  let finish!: (value: { attachments: MessageCommand["attachments"] }) => void;
  const sent = f.session.send(
    f.command(),
    { text: "Retain image draft", photoIds: ["image"] },
    {
      prepare: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    },
  );
  const failed = assert.rejects(sent, /closed while preparing/);
  f.session.close();
  finish({
    attachments: [
      { type: "image", id: "uploaded", name: "fixture.png", mimeType: "image/png", sizeBytes: 68 },
    ],
  });
  await failed;
  assert.equal(f.calls.length, 0);
  assert.equal(f.values.size, 1);
  const restored = new ChatSession("environment", "thread", f.rpc, f.storage);
  assert.equal(restored.recoverPreparing()?.draft?.text, "Retain image draft");
  restored.close();
});

test("upload failure retains the draft and image for retry and never becomes uncertain message acceptance", async () => {
  const f = setup();
  const draft = { text: "Keep this draft", photoIds: ["local-photo"] };
  let staged = 0;
  const options = {
    localAttachments: [localImage],
    prepare: async () => {
      throw new ChatAcceptanceUnknown();
    },
    onStaged: () => {
      staged++;
    },
  };
  await assert.rejects(
    f.session.send(f.command(), draft, options),
    /attachment upload.*draft and attachments are retained/,
  );
  assert.equal(staged, 0);
  assert.equal(f.session.getState().pending, null);
  assert.equal(f.session.getState().optimistic.length, 0);
  assert.equal(f.session.getState().accepted, null);
  assert.equal(f.calls.length, 0);
  const retry = f.command();
  await f.session.send(retry, draft, {
    ...options,
    prepare: async () => ({ attachments: [{ ...localImage, id: "native-image" }] }),
  });
  assert.equal(staged, 1);
  assert.equal(f.calls.length, 1);
  assert.equal(f.session.getState().accepted?.messageId, retry.messageId);
  assert.deepEqual(f.session.getState().acceptedDraft, draft);
  f.session.close();
});

test("a send stages before the first attachment upload and joins that queue without a duplicate", async () => {
  const f = setup();
  let photos = [
    { id: "local", name: "photo.png", url: "blob:local", file: { type: "image/png", size: 68 } },
  ];
  const listeners = new Set<() => void>();
  const local = localAttachment(photos[0]);
  const recovery = attachmentRecovery(photos[0]);
  assert.equal(recovery.needsReattach, true);
  assert.equal(recovery.name, "photo.png");
  assert.equal(recovery.url, "", "expired blob handles must never look like saved uploads");
  const command = f.command();
  let acknowledged!: () => void;
  f.request(
    () =>
      new Promise((resolve) => {
        acknowledged = () => resolve({ sequence: 2 });
      }),
  );
  const sent = f.session.send(
    command,
    { text: command.text, photoIds: ["local"] },
    {
      localAttachments: [local],
      prepare: async () =>
        ({
          attachments: await awaitAttachments(["local"], {
            current: () => photos,
            subscribe: (listener) => {
              listeners.add(listener);
              return () => {
                listeners.delete(listener);
              };
            },
          }),
        }) as never,
    },
  );
  assert.equal(f.session.getState().pending?.phase, "uploading");
  assert.deepEqual(f.session.getState().optimistic[0].localAttachments, [local]);
  assert.equal(f.calls.length, 0);
  assert.equal(chatWorking(f.session.getState()), false);
  await assert.rejects(f.session.send(command), /already has a delivery receipt/);
  const photo = { ...local, id: "native", url: "/saved.png" };
  photos = [{ ...photos[0], photo }] as unknown as typeof photos;
  for (const listener of listeners) listener();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(listeners.size, 0);
  assert.equal(f.calls.length, 1);
  acknowledged();
  await sent;
  assert.equal(f.session.getState().accepted?.messageId, command.messageId);
  f.session.close();
});

test("first-upload failure or removal rejects preparation and preserves the draft for retry", async () => {
  let items = [
    { id: "local", name: "photo.png", url: "blob:local", error: undefined as string | undefined },
  ];
  const listeners = new Set<() => void>();
  const wait = () =>
    awaitAttachments(["local"], {
      current: () => items,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    });
  const failed = wait();
  items = [{ ...items[0], error: "Upload failed. Retry." }];
  for (const listener of listeners) listener();
  await assert.rejects(failed, /Upload failed/);
  assert.equal(listeners.size, 0);
  items = [];
  await assert.rejects(wait(), /removed.*draft is retained/);
  assert.equal(listeners.size, 0);
});

test("an acknowledged send releases follow-ups before streamed history arrives", async () => {
  const f = setup();
  const first = f.command();
  await f.session.send(first);
  assert.equal(f.session.getState().pending, null);
  assert.equal(f.values.size, 0, "confirmed delivery no longer needs an uncertain receipt");
  assert.equal(
    f.session.getState().projection?.messages.some((m) => m.id === first.messageId),
    false,
  );
  assert.equal(f.session.getState().optimistic[0].phase, "accepted");
  const next = f.command();
  await f.session.send(next);
  assert.equal(f.calls.filter((c) => c.tag === "orchestration.dispatchCommand").length, 2);
  assert.deepEqual(
    f.session.getState().optimistic.map((m) => m.command.messageId),
    [first.messageId, next.messageId],
  );
  f.session.close();
});

test("a late older acknowledgement cannot clear a newer follow-up receipt", async () => {
  const f = setup();
  const first = f.command();
  let acknowledgeFirst!: () => void;
  f.request(
    () =>
      new Promise((resolve) => {
        acknowledgeFirst = () => resolve({ sequence: 2 });
      }),
  );
  const sendingFirst = f.session.send(first);
  f.session.thread.receive({
    kind: "snapshot",
    snapshotSequence: 3,
    projection: nativeProjection({ messages: [nativeMessage(first.messageId)] }),
  });
  f.session.thread.receive({ kind: "synchronized" });
  const next = f.command();
  let acknowledgeNext!: () => void;
  f.request(
    () =>
      new Promise((resolve) => {
        acknowledgeNext = () => resolve({ sequence: 4 });
      }),
  );
  const sendingNext = f.session.send(next);
  acknowledgeFirst();
  await sendingFirst;
  assert.equal(f.session.getState().pending?.command.commandId, next.commandId);
  assert.equal(JSON.parse([...f.values.values()][0])[0].command.commandId, next.commandId);
  acknowledgeNext();
  await sendingNext;
  assert.equal(f.session.getState().pending, null);
  assert.equal(f.session.getState().accepted?.commandId, next.commandId);
  f.session.close();
});

test("upload completion preserves the pasted preview and draft id while persisting server content", () => {
  const file = new File(["original screenshot bytes"], "Screenshot.png", { type: "image/png" });
  const item = { id: "local", name: file.name, url: "blob:local-preview", file, uploading: true };
  const photo = {
    id: "host-upload",
    name: file.name,
    url: "/api/photo?id=host-upload",
    type: "image" as const,
    mimeType: file.type,
    sizeBytes: file.size,
  };
  const completed = completeAttachment(item, photo);
  assert.equal(completed.id, "local");
  assert.equal(completed.url, "blob:local-preview");
  assert.equal(completed.file, file);
  assert.equal(completed.uploading, false);
  assert.equal(completed.photo, photo);
  assert.equal(
    localAttachment({ ...completed, photo: { ...photo, url: "" } }).url,
    "blob:local-preview",
    "optimistic images keep their local preview when the server preview is unavailable",
  );
  assert.deepEqual(
    attachmentRecovery(completed),
    photo,
    "reload keeps the host upload, never a dead blob URL",
  );
});

test("rapid follow-ups stage and dispatch before any earlier acknowledgement", async (t) => {
  const f = setup();
  t.after(() => f.session.close());
  const acknowledgements: (() => void)[] = [];
  f.request(() => new Promise((resolve) => acknowledgements.push(() => resolve({ sequence: 2 }))));
  const commands = [f.command(), f.command(), f.command()];
  const staged: string[] = [];
  const sends = commands.map((command) =>
    f.session.send(
      command,
      { text: command.text, photoIds: [] },
      {
        onStaged: () => staged.push(command.messageId),
      },
    ),
  );
  assert.deepEqual(
    staged,
    commands.map((command) => command.messageId),
  );
  assert.equal(f.calls.length, 3);
  assert.equal(f.session.getState().pendingSends.length, 3);
  await assert.rejects(f.session.send(commands[1]), /already has a delivery receipt/);
  acknowledgements[2]();
  await sends[2];
  assert.equal(f.session.getState().pendingSends.length, 2);
  assert.equal(f.session.getState().accepted?.messageId, commands[2].messageId);
  acknowledgements[0]();
  acknowledgements[1]();
  await Promise.all(sends);
  assert.equal(
    f.session.getState().accepted?.messageId,
    commands[2].messageId,
    "late receipts cannot replace the newest acceptance",
  );
  assert.equal(f.values.size, 0);
});

test("multiple uncertain receipts survive reload and reconcile independently without resending", async (t) => {
  const f = setup();
  t.after(() => f.session.close());
  const commands = [f.command(), f.command()];
  f.request(async () => {
    throw new ChatAcceptanceUnknown();
  });
  for (const command of commands)
    await assert.rejects(f.session.send(command), ChatAcceptanceUnknown);
  const restored = new ChatSession("environment", "thread", f.rpc, f.storage);
  t.after(() => restored.close());
  f.live(restored);
  assert.deepEqual(
    restored.getState().pendingSends.map((item) => item.command),
    commands,
  );
  f.request(async () => nativeProjection({ messages: [nativeMessage(commands[1].messageId)] }));
  await restored.reconcile();
  assert.deepEqual(
    restored.getState().pendingSends.map((item) => item.command),
    [commands[0]],
  );
  assert.equal(f.calls.filter((call) => call.tag === "orchestration.dispatchCommand").length, 2);
  f.request(async () => ({ sequence: 4 }));
  await restored.send(f.command());
  assert.equal(
    restored.getState().pendingSends.length,
    1,
    "the next message does not erase the unresolved older receipt",
  );
});

test("native upload recovery keeps the draft file key separate from the server attachment identity", () => {
  const uploaded = {
    id: "server-image",
    nativeAttachmentId: "server-image",
    name: "image.png",
    url: "",
    mimeType: "image/png",
    sizeBytes: 12,
  };
  const recovered = attachmentRecovery({
    id: "local-draft",
    name: uploaded.name,
    url: "blob:preview",
    photo: uploaded,
  });
  assert.equal(recovered.id, "local-draft");
  assert.equal((recovered as typeof uploaded).nativeAttachmentId, "server-image");
});

test("message staging remains immediate during connected history replay, without bypassing uncertainty", async () => {
  const f = setup();
  f.session.thread.receive({
    kind: "snapshot",
    snapshotSequence: 2,
    projection: nativeProjection(),
  });
  f.connected(true);
  assert.equal(f.session.getState().status, "synchronizing");
  const command = f.command();
  const sent = f.session.send(command);
  assert.equal(f.session.getState().optimistic.at(-1)?.command.messageId, command.messageId);
  await sent;
  assert.equal(f.calls.filter((call) => call.tag === "orchestration.dispatchCommand").length, 1);
  f.request(async () => {
    throw new ChatAcceptanceUnknown();
  });
  await assert.rejects(f.session.send(f.command()), ChatAcceptanceUnknown);
  assert.equal(f.session.getState().pending?.phase, "unconfirmed");
  const previous = f.session.getState().pending!.command;
  f.request(async () => ({ sequence: 4 }));
  await f.session.send(f.command());
  assert.equal(
    f.session.getState().pending?.command.commandId,
    previous.commandId,
    "new sends preserve the older uncertain identity",
  );
  f.session.close();
});

test("device provenance is ready before native tools start while the next draft stays sendable", async (t) => {
  const f = setup();
  t.after(() => f.session.close());
  let connected!: () => void;
  const sources = new Set<string>();
  f.session.prepareInput(
    (command) =>
      new Promise((resolve) => {
        connected = () => {
          sources.add(command.messageId);
          resolve();
        };
      }),
  );
  let staged = false;
  const command = f.command();
  f.request(async (_tag, input) => {
    assert.ok(
      sources.has((input as MessageCommand).messageId),
      "the provider cannot run before the request's device is attached",
    );
    return { sequence: 2 };
  });
  const sending = f.session.send(command, undefined, {
    onStaged: () => {
      staged = true;
    },
  });
  assert.equal(staged, true);
  assert.equal(f.calls.length, 0);
  connected();
  await sending;
  assert.equal(f.calls.length, 1);
});

test("one message's preparation failure cannot discard a newer receipt", async (t) => {
  const f = setup();
  t.after(() => f.session.close());
  const first = f.command(),
    second = f.command();
  let fail!: (error: Error) => void;
  f.session.prepareInput((command) =>
    command.messageId === first.messageId
      ? new Promise((_, reject) => {
          fail = reject;
        })
      : Promise.resolve(),
  );
  f.request(async () => {
    throw new ChatAcceptanceUnknown();
  });
  const firstSend = f.session.send(first);
  const rejected = assert.rejects(firstSend, /Device unavailable/);
  await assert.rejects(f.session.send(second), ChatAcceptanceUnknown);
  fail(new Error("Device unavailable"));
  await rejected;
  assert.deepEqual(
    f.session.getState().pendingSends.map((item) => item.command),
    [second],
  );
  assert.deepEqual(
    f.session.getState().optimistic.map((item) => item.command),
    [second],
  );
});

test("a legacy receipt migrates without resending or preventing a new message", async (t) => {
  const f = setup();
  f.session.close();
  const original = f.command();
  f.storage.setItem(
    "tot:chat-pending:environment:thread",
    JSON.stringify({ command: original, phase: "sending" }),
  );
  const restored = new ChatSession("environment", "thread", f.rpc, f.storage);
  t.after(() => restored.close());
  f.live(restored);
  await restored.send(f.command());
  assert.equal(f.values.has("tot:chat-pending:environment:thread"), false);
  assert.equal(restored.getState().pending?.command.commandId, original.commandId);
  assert.equal(f.calls.length, 1);
});

test("a rejected voice turn remains retryable while later voice turns enter the same chat", async () => {
  const fixture = setup();
  fixture.request(async () => { throw new Error("Command rejected"); });
  await assert.rejects(fixture.session.sendVoiceTurn("voice-first", "First spoken request"), /rejected/);
  const saved = fixture.session.getState().pending;
  assert.equal(saved?.phase, "unconfirmed");
  assert.equal(saved?.command.messageId, "voice-first");
  assert.equal(saved?.command.threadId, "thread");
  assert.deepEqual(saved?.command.dispatchMode, { type: "queue_after_active" });
  assert.equal(saved?.draft?.text, "First spoken request");
  fixture.request(async (tag) =>
    tag === "orchestration.getThreadProjection" ? nativeProjection() : { sequence: 3 },
  );
  await fixture.session.sendVoiceTurn("voice-next", "Next spoken request");
  assert.equal(fixture.session.getState().accepted?.messageId, "voice-next");
  await fixture.session.retryPending("voice-first");
  const writes = fixture.calls.filter((call) => call.tag === "orchestration.dispatchCommand");
  assert.deepEqual(writes.map((call) => (call.input as MessageCommand).messageId),
    ["voice-first", "voice-next", "voice-first"]);
  assert.deepEqual(writes.at(-1)?.input, saved?.command);
  await fixture.session.sendVoiceTurn("voice-auth-stopped", "Wait for access", { defer: true });
  assert.equal(fixture.session.getState().pending?.command.messageId, "voice-auth-stopped");
  assert.equal(fixture.calls.filter((call) => call.tag === "orchestration.dispatchCommand").length, 3);
  fixture.session.close();
});
