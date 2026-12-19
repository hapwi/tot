import test from "node:test";
import assert from "node:assert/strict";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";

function setupCoordinator(t: test.TestContext) {
  const { store, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  const session: ChatProviderSession = {
    backend: "tot-t3",
    projectId: "project",
    createdAt: "2026-10-22T00:00:00Z",
    updatedAt: "2026-10-22T00:00:00Z",
    id: "session",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "thread-coord",
    state: "idle",
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelTitle: "Model",
      modelId: "model",
      runtimeMode: "approval-required",
      options: {},
    },
  };
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", session.id);
  store.set("chat-session:session", session);
  store.set("chat-native-client-since", "2026-10-19T00:00:00Z");
  t.mock.method(chat, "recover", () => {});
  t.mock.method(chat, "refreshInstructions", async () => {});
  chat.synchronized = true;
  return { store, chat, session };
}

test("pending() reports uncertain and rejected receipts accurately and never auto-retries uncertain", async (t) => {
  const { store, chat } = setupCoordinator(t);
  let dispatchedCommands = 0;
  t.mock.method(chat, "command", async () => {
    dispatchedCommands += 1;
    return {};
  });

  for (const id of ["req-pending", "req-dispatching", "req-accepted", "req-uncertain", "req-rejected"]) {
    chat.receiveRequest({
      id,
      threadId: "thread-coord",
      kind: "user_input",
      status: "pending",
      responseCapability: { type: "resumable" },
      questions: [
        {
          id: "q1",
          header: "Confirm",
          question: "Continue?",
          options: [{ label: "yes" }, { label: "no" }],
        },
      ],
    } as any);
  }
  store.set("chat-decision:req-dispatching", {
    phase: "dispatching",
    requestId: "req-dispatching",
    sessionId: "session",
  });
  store.set("chat-decision:req-accepted", {
    phase: "accepted",
    requestId: "req-accepted",
    sessionId: "session",
  });
  store.set("chat-decision:req-uncertain", {
    phase: "uncertain",
    requestId: "req-uncertain",
    sessionId: "session",
  });
  store.set("chat-decision:req-rejected", {
    phase: "rejected",
    requestId: "req-rejected",
    sessionId: "session",
  });

  const byKey = new Map(chat.pending().map((item) => [item.key, item.status]));
  assert.equal(byKey.get("req-pending"), "pending");
  assert.equal(byKey.get("req-dispatching"), "responding");
  assert.equal(byKey.get("req-accepted"), "responding");
  assert.equal(byKey.get("req-uncertain"), "uncertain");
  assert.equal(byKey.get("req-rejected"), "rejected");

  await assert.rejects(
    () =>
      chat.answer({
        key: "req-uncertain",
        answers: { q1: { answers: ["yes"] } },
      }),
    /already sent or its acceptance is uncertain/i,
  );
  assert.equal(dispatchedCommands, 0, "must never auto-retry an uncertain decision");
});

test("compact bounded snapshot restores local visible and retained out-of-window question prompts and accepts verified answer", async (t) => {
  const { chat } = setupCoordinator(t);
  const sentCommands: any[] = [];
  t.mock.method(chat, "command", async (cmd: any) => {
    sentCommands.push(cmd);
    return {};
  });

  const visibleQuestionItem = {
    id: "item-visible-q",
    threadId: "thread-coord",
    runId: "run-2",
    ordinal: 20,
    type: "user_input_request",
    requestId: "req-visible",
    prompt: "Pick deployment mode",
    questions: [
      {
        id: "q-mode",
        header: "Mode",
        question: "Which deployment mode?",
        options: [
          { label: "Canary", description: "Roll out gradually" },
          { label: "Full", description: "Roll out everywhere" },
        ],
      },
    ],
  };

  const outOfWindowQuestionItem = {
    id: "item-older-q",
    threadId: "thread-coord",
    runId: "run-1",
    ordinal: 2,
    type: "user_input_request",
    requestId: "req-older",
    prompt: "Confirm migration window",
    questions: [
      {
        id: "q-window",
        header: "Window",
        question: "Run migration now or tonight?",
        options: [
          { label: "Now", description: "Run immediately" },
          { label: "Tonight", description: "Defer to off-hours" },
        ],
      },
    ],
  };

  // Compact bounded snapshot: local visible items moved into visibleTurnItems,
  // while out-of-window pending dependency turnItem stays in turnItems.
  chat.receive({
    kind: "snapshot",
    snapshotSequence: 12,
    turnItemsOmitLocalVisible: true,
    projection: {
      thread: { id: "thread-coord" },
      runs: [],
      attempts: [],
      messages: [],
      providerTurns: [],
      subagents: [],
      runtimeRequests: [
        {
          id: "req-visible",
          threadId: "thread-coord",
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "resumable" },
        },
        {
          id: "req-older",
          threadId: "thread-coord",
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "resumable" },
        },
      ],
      visibleTurnItems: [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: "thread-coord",
          sourceItemId: visibleQuestionItem.id,
          item: visibleQuestionItem,
        },
      ],
      turnItems: [outOfWindowQuestionItem],
    },
  } as any);

  const pending = chat.pending();
  const visible = pending.find((p) => p.key === "req-visible");
  const older = pending.find((p) => p.key === "req-older");

  assert.ok(visible, "visible pending question should be present");
  assert.equal(visible.summary, "Pick deployment mode");
  assert.equal(visible.questions?.[0]?.question, "Which deployment mode?");
  assert.equal(visible.questions?.[0]?.options?.length, 2);

  assert.ok(older, "out-of-window pending question should be present");
  assert.equal(older.summary, "Confirm migration window");
  assert.equal(older.questions?.[0]?.question, "Run migration now or tonight?");
  assert.equal(older.questions?.[0]?.options?.length, 2);

  // Verify real answer submission with exact schemaHash succeeds for the out-of-window question.
  const receipt = await chat.answer({
    key: "req-older",
    schemaHash: older.schemaHash,
    answers: { "q-window": { answers: ["Now"] } },
  });
  assert.deepEqual(receipt, { state: "awaiting-provider-ack" });
  assert.equal(sentCommands.length, 1);
  assert.equal(sentCommands[0].type, "runtime-request.respond");
  assert.equal(sentCommands[0].requestId, "req-older");
  assert.deepEqual(sentCommands[0].answers, { "q-window": "Now" });
});

test("the composer can interrupt only its displayed turn and holds queued messages", async (t) => {
  const { store, chat, session } = setupCoordinator(t);
  Object.assign(session, { state: "running", activeRunId: "run" });
  store.set("chat-session:session", session);
  const dispatch = t.mock.method(chat, "command", async () => ({}));
  const target = { sessionId: session.id, threadId: session.threadId, epoch: session.epoch, runId: "run" };
  for (const key of Object.keys(target))
    await assert.rejects(chat.interruptTurn({ ...target, [key]: "other" }), /changed/);
  assert.equal(dispatch.mock.callCount(), 0);
  await chat.interruptTurn(target);
  await chat.interruptTurn(target);
  const [a, b] = dispatch.mock.calls.map((call) => call.arguments[0]);
  assert.deepEqual(a, b);
  assert.ok(a);
  assert.match(a.commandId, /^tot-chat-interrupt-v2:/);
  assert.deepEqual({ ...a, commandId: null }, {
    type: "run.interrupt", runId: "run", threadId: session.threadId, holdQueue: true, commandId: null,
  });
});

test("an early Stop waits for its submitted message and cannot interrupt a different run", async (t) => {
  const { store, chat, session } = setupCoordinator(t);
  const id = "user-message-000001";
  const dispatch = t.mock.method(chat, "command", async (_command: { runId?: string }) => ({}));
  assert.deepEqual(await chat.interruptMessage(id), { status: "starting" });
  store.put("work", { id, message_id: id, coordinator_id: "tot-t3:session", project_id: "__workspace__", request: "Hello", status: "sending", prompt: "", created_at: session.createdAt, updated_at: session.createdAt });
  store.set(`work-source:${id}`, { backend: "tot-t3", sessionId: session.id, epoch: session.epoch, threadId: session.threadId });
  assert.deepEqual(await chat.interruptMessage(id), { status: "starting" });
  store.set(`provider-input:${id}`, { runId: "original", phase: "accepted" });
  store.set("chat-session:session", { ...session, state: "running", activeRunId: "other" });
  await assert.rejects(chat.interruptMessage(id), /no longer the active turn/);
  assert.equal(dispatch.mock.callCount(), 0);
  store.set("chat-session:session", { ...session, state: "running", activeRunId: "original" });
  assert.deepEqual(await chat.interruptMessage(id), { ok: true });
  assert.equal(dispatch.mock.calls[0].arguments[0].runId, "original");
  for (const delivery of ["steer", "queue"]) {
    store.set(`chat-intake:${id}`, { observedRunId: "original" });
    store.set(`provider-input:${id}`, { delivery, phase: "accepted", ...(delivery === "steer" ? { targetRunId: "original" } : {}) });
    assert.deepEqual(await chat.interruptMessage(id), { ok: true });
    assert.equal(dispatch.mock.calls.at(-1)?.arguments[0].runId, "original");
  }
  store.set("chat-session:session", { ...session, state: "running", activeRunId: "successor" });
  await assert.rejects(chat.interruptMessage(id), /no longer the active turn/);
});
