import test from "node:test";
import assert from "node:assert/strict";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";

function fixture(t: test.TestContext) {
  const { store, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  const session: ChatProviderSession = {
    id: "session",
    backend: "tot-t3",
    epoch: "epoch",
    environmentId: "native",
    threadId: "thread",
    projectId: "project",
    state: "idle",
    createdAt: "2026-10-22",
    updatedAt: "2026-10-22",
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelId: "fixture",
      modelTitle: "Fixture",
    },
  };
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", session.id);
  store.set("chat-session:session", session);
  chat.synchronized = true;
  t.mock.method(chat, "recover", () => {});
  return { store, chat, session };
}

test("host acknowledges durable text before provider dispatch resolves and deduplicates retries", async (t) => {
  const { store, chat } = fixture(t);
  let finish!: () => void;
  const provider = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const dispatch = t.mock.method(chat, "dispatch", () => provider);
  const id = "host-acceptance-message-001";
  const work = await chat.submit("Send promptly", id);
  assert.equal(work.id, id);
  assert.equal(store.all("messages", "id=?", id)[0]!.text, "Send promptly");
  assert.equal(store.get(`provider-input:${id}`), null);
  assert.equal((await chat.submit("Send promptly", id)).id, id);
  assert.equal(dispatch.mock.callCount(), 1);
  await assert.rejects(chat.submit("Different text", id), /different saved input/);
  finish();
});

test("host accepts startup follow-ups and dispatches them as steering when the run is ready", async (t) => {
  const { store, chat, session } = fixture(t);
  store.set("chat-session:session", { ...session, state: "sending", activeInputId: "first" });
  const id = "startup-steering-message-001";
  await chat.submit("Use the corrected target", id);
  assert.equal(store.get(`chat-intake:${id}`)?.delivery, "pending");
  store.set("provider-input:first", {
    id: "first",
    workId: "first",
    sessionId: "session",
    backend: "tot-t3",
    kind: "user",
    phase: "accepted",
    createdAt: "2026-10-22",
  });
  store.set("chat-session:session", {
    ...session,
    state: "running",
    activeInputId: "first",
    activeRunId: "run",
  });
  chat.catalogSubscription = true;
  chat.subscription = true;
  chat.budgeting = Promise.resolve();
  const steering = t.mock.method(chat, "sendSteering", async () => {});
  T3ChatCoordinator.prototype.recover.call(chat);
  assert.equal(steering.mock.callCount(), 1);
  assert.equal(steering.mock.calls[0]!.arguments[1], "run");
  assert.equal(store.get(`chat-intake:${id}`)?.delivery, "steer");
});

test("running steering returns the saved receipt before provider acknowledgement", async (t) => {
  const { store, chat, session } = fixture(t);
  store.set("provider-input:first", {
    id: "first",
    workId: "first",
    sessionId: "session",
    backend: "tot-t3",
    kind: "user",
    phase: "accepted",
    createdAt: "2026-10-22",
  });
  store.set("chat-session:session", {
    ...session,
    state: "running",
    activeInputId: "first",
    activeRunId: "run",
  });
  let finish!: () => void;
  const command = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const steering = t.mock.method(chat, "sendSteering", () => command);
  const id = "running-steering-message-001";
  assert.equal((await chat.submit("Steer now", id)).id, id);
  assert.equal(steering.mock.callCount(), 1);
  finish();
});

test("startup follow-ups retain a stop on the turn they followed", async (t) => {
  const { store, chat, session } = fixture(t);
  store.set("chat-session:session", { ...session, state: "sending", activeInputId: "first" });
  store.set("provider-input:first", {
    id: "first",
    workId: "first",
    sessionId: "session",
    backend: "tot-t3",
    kind: "user",
    phase: "accepted",
    createdAt: "2026-10-22",
  });
  const id = "held-startup-message-001";
  await chat.submit("Keep my correction", id);
  assert.equal(store.get(`chat-intake:${id}`)?.afterWorkId, "first");
  store.set("stop:first", { requestedAt: "2026-10-22", completed: true });
  store.set("chat-session:session", session);
  chat.catalogSubscription = true;
  chat.subscription = true;
  chat.budgeting = Promise.resolve();
  const dispatch = t.mock.method(chat, "dispatch", async () => {});
  T3ChatCoordinator.prototype.recover.call(chat);
  assert.equal(dispatch.mock.callCount(), 0);
  assert.equal(store.get(`chat-intake:${id}`)?.delivery, "pending");
});

test("a routine with an uncertain receipt does not block or consume a new user message", async (t) => {
  const { store, chat, session } = fixture(t);
  const background = {
    id: "routine-input", workId: "routine-work", sessionId: session.id, kind: "tool-result",
    phase: "uncertain", createdAt: session.createdAt, command: {
      type: "message.dispatch", commandId: "routine-command", threadId: session.threadId,
      messageId: "routine-message", text: "scheduled", attachments: [],
      dispatchMode: { type: "queue_after_active" }, createdBy: "agent", creationSource: "server",
    },
  } as const;
  store.set("provider-input:routine-input", background);
  chat.saveSession({ ...session, activeInputId: background.id, state: "unverified" });
  const command = t.mock.method(chat, "command", async () => ({ sequence: 3 }));
  const id = "new-message-while-routine-unconfirmed";
  await chat.submit("Is this working?", id);
  await chat.submit("Is this working?", id);
  assert.equal(command.mock.callCount(), 1);
  assert.deepEqual(command.mock.calls[0]!.arguments[0], {
    type: "message.dispatch", commandId: "tot-chat:" + id, threadId: session.threadId,
    messageId: id, text: "Is this working?", attachments: [], dispatchMode: { type: "queue_after_active" },
    createdBy: "user", creationSource: "web",
  });
  assert.deepEqual(store.get("provider-input:routine-input"), background);
});

test("a reconnecting host saves new user input and dispatches it only after synchronization", async (t) => {
  const { chat, store } = fixture(t);
  chat.synchronized = false;
  const dispatch = t.mock.method(chat, "send", async () => {});
  const id = "send-during-reconnection";
  await chat.submit("Pick this up when connected", id);
  assert.equal(dispatch.mock.callCount(), 0);
  assert.equal(store.get(`chat-intake:${id}`)?.delivery, "pending");
  chat.subscription = true;
  chat.catalogSubscription = true;
  chat.budgeting = Promise.resolve();
  chat.synchronized = true;
  T3ChatCoordinator.prototype.recover.call(chat);
  assert.equal(dispatch.mock.callCount(), 1);
  assert.equal(dispatch.mock.calls[0]!.arguments[1]?.id, id);
});
