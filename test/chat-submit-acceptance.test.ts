import test from "node:test";
import assert from "node:assert/strict";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import { nativeMessage, nativeRun } from "./fixtures/native-projection.ts";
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
  assert.deepEqual(chat.trackedSend(id), { id, working: true, phase: "received" });
  assert.equal(store.all("messages", "id=?", id)[0]!.text, "Send promptly");
  assert.equal(store.get(`provider-input:${id}`), null);
  assert.equal((await chat.submit("Send promptly", id)).id, id);
  assert.equal(dispatch.mock.callCount(), 1);
  await assert.rejects(chat.submit("Different text", id), /different saved input/);
  finish();
  store.put("work", { ...work, status: "completed" });
  assert.deepEqual(chat.trackedSend(id), { id, working: false });
  chat.saveSession({ ...chat.requireSession(), epoch: "another-epoch" });
  assert.equal(chat.trackedSend(id), undefined);
});

test("Main Tot reports the exact send phase while an unrelated turn is running", async (t) => {
  const { chat, store, session } = fixture(t);
  t.mock.method(chat, "dispatch", async () => {});
  const id = "foreground-request-while-busy";
  const previous = "different-running-request";
  const runId = "this-request-run";
  const work = await chat.submit("Draft three fictional taglines.", id);
  const receipt = () => chat.trackedSend(id);
  assert.equal(receipt()?.phase, "received");
  const running = { id: previous, status: "running", userMessageId: "previous" } as const;
  store.set(`chat-run:${session.id}:${previous}`, running);
  const input = {
    id, workId: id, messageId: id, commandId: `tot-chat:${id}`, sessionId: session.id,
    backend: "tot-t3", kind: "user", delivery: "steer", targetRunId: previous,
    phase: "dispatching", createdAt: session.createdAt,
  } as const;
  store.set(`provider-input:${id}`, input);
  assert.equal(receipt()?.phase, "received", "a requested steer is not confirmed");
  store.set(`chat-run:${session.id}:${previous}`, { ...running, status: "completed" });
  assert.equal(receipt()?.phase, "received", "the previous run does not settle this request");

  store.set(`provider-input:${id}`, { ...input, delivery: "queue" });
  store.set(`chat-intake:${id}`, { delivery: "pending" });
  assert.equal(receipt()?.phase, "queued", "an explicit queue admission remains queued while dispatching");
  store.set(`provider-input:${id}`, { ...input, phase: "uncertain" });
  store.put("work", { ...work, status: "recovering" });
  assert.deepEqual(receipt(), { id, working: false, phase: "unconfirmed" });
  store.put("work", work);

  store.set(`provider-input:${id}`, { ...input, phase: "accepted", runId });
  for (const [status, phase] of [
    ["queued", "queued"], ["preparing", "starting"], ["starting", "starting"],
    ["running", "working"], ["waiting", undefined],
  ] as const) {
    store.set(`chat-run:${session.id}:${runId}`, { id: runId, status, userMessageId: id });
    assert.equal(receipt()?.phase, phase);
  }
  store.put("work", { ...work, status: "completed" });
  assert.deepEqual(receipt(), { id, working: false });
  assert.equal(store.all("messages", "role='assistant'").length, 0);
});

test("host accepts startup follow-ups and dispatches them as steering when the run is ready", async (t) => {
  const { store, chat, session } = fixture(t);
  t.mock.method(chat, "dispatch", async () => {});
  const first = "first-startup-message-001";
  await chat.submit("Start the request", first);
  store.set("chat-session:session", { ...session, state: "sending", activeInputId: first });
  const id = "startup-steering-message-001";
  await chat.submit("Use the corrected target", id);
  assert.equal(store.get(`chat-intake:${id}`)?.delivery, "pending");
  assert.equal(chat.trackedSend(id)?.phase, "starting");
  store.set(`provider-input:${first}`, {
    id: first,
    workId: first,
    messageId: first,
    sessionId: "session",
    backend: "tot-t3",
    kind: "user",
    phase: "accepted",
    createdAt: "2026-10-22",
  });
  store.set(`chat-message-work:${session.id}:${first}`, first);
  store.set(`chat-message-input:${session.id}:${first}`, first);
  const steering = t.mock.method(chat, "sendSteering", async () => {});
  const run = nativeRun("run", session.threadId, "starting", { userMessageId: first });
  const receipt = {
    kind: "event", sequence: 1, event: {
      type: "run.created", id: "created", threadId: session.threadId,
      runId: run.id, payload: run, occurredAt: run.requestedAt,
    },
  } as const;
  chat.receive(receipt);
  chat.receive(receipt);
  assert.equal(steering.mock.callCount(), 1);
  assert.equal(steering.mock.calls[0]!.arguments[1], "run");
  assert.equal(store.get(`chat-intake:${id}`)?.delivery, "steer");
});

for (const state of ["child snapshot", "unconfirmed input"] as const) {
  test(`a new message survives reconciliation of ${state} and keeps its own receipt`, async (t) => {
    const { chat, session, store } = fixture(t);
    const first = "previous-message-id";
    const next = "message-during-reconciliation";
    store.set(`provider-input:${first}`, {
      id: first, workId: first, sessionId: session.id, backend: "tot-t3",
      kind: "user", phase: "uncertain", createdAt: session.createdAt,
    });
    chat.saveSession({
      ...session, activeInputId: first, activeRunId: "run",
      state: state === "child snapshot" ? "running" : "unverified",
      nativeChildGate: state === "child snapshot",
    });
    const command = t.mock.method(chat, "command", async () => ({ sequence: 4 }));
    const reconcile = t.mock.method(chat, "reconcile", async () => {});
    await chat.submit("Keep this correction", next);
    await chat.submit("Keep this correction", next);
    assert.equal(command.mock.callCount(), 0);
    assert.equal(reconcile.mock.callCount(), 1);
    assert.equal(store.get(`chat-intake:${next}`)?.delivery, "pending");
    assert.equal(store.get(`chat-intake:${next}`)?.afterWorkId, first);

    chat.subscription = chat.catalogSubscription = true;
    chat.budgeting = Promise.resolve();
    chat.saveSession({ ...session, state: "running", activeInputId: first, activeRunId: "run" });
    T3ChatCoordinator.prototype.recover.call(chat);
    T3ChatCoordinator.prototype.recover.call(chat);
    assert.equal(command.mock.callCount(), 1);
    const sent = command.mock.calls[0]!.arguments[0];
    assert.ok(sent?.type === "message.dispatch");
    assert.equal(sent.messageId, next);
    assert.deepEqual(sent.dispatchMode, { type: "steer_active", targetRunId: "run" });
    assert.equal(store.get(`provider-input:${first}`)?.phase, "uncertain");
  });
}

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

test("startup promotion keeps one live request across the receipt and snapshot replay", async (t) => {
  const { store, chat, session } = fixture(t);
  const first = nativeRun("active", session.threadId, "starting", { userMessageId: "first" });
  store.set("provider-input:first", {
    id: "first", workId: "first", sessionId: session.id, backend: "tot-t3",
    kind: "user", phase: "accepted", runId: first.id, createdAt: session.createdAt,
  });
  chat.saveSession({ ...session, state: "running", activeInputId: "first", activeRunId: first.id });
  chat.receiveRun(first);
  t.mock.method(chat, "command", async () => ({ sequence: 3 }));
  const id = "startup-steering-receipt-001";
  const text = "Keep the first target";
  await chat.submit(text, id);
  const queued = nativeRun("pending", session.threadId, "queued", {
    ordinal: 2, userMessageId: id, startedAt: null,
    steerWhenReady: { runId: first.id, attemptId: "attempt" },
  });
  chat.receiveRun(queued);
  chat.receiveMessage(nativeMessage(id, { runId: queued.id, text }));
  assert.equal(chat.trackedSend(id)?.phase, "starting");
  assert.equal(chat.requireSession().activeRunId, first.id);
  assert.throws(() => chat.receiveMessage(nativeMessage(id, { runId: "other", text })), /identity/);
  chat.receiveRun({ ...first, status: "running" });
  for (let i = 0; i < 2; i++) {
    chat.receiveRun({ ...queued, status: "cancelled", promotedToRunId: first.id });
    assert.throws(() => chat.receiveMessage(nativeMessage(id, { runId: first.id, text: "changed" })), /identity/);
    chat.receiveMessage(nativeMessage(id, { runId: first.id, text }));
    assert.equal(chat.trackedSend(id)?.phase, "working");
    assert.equal(chat.requireSession().activeInputId, id);
    assert.equal(store.get(`work-source:${id}`)?.runId, first.id);
    assert.equal(store.get(`provider-input:${id}`)?.runId, first.id);
    assert.ok(!store.get(`stopped-run:${queued.id}`));
  }
  assert.equal(store.all("messages", "id=?", id).length, 1);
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
  assert.deepEqual(chat.trackedSend(id), { id, working: false });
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
  assert.deepEqual(chat.trackedSend(id), { id, working: true, phase: "queued" });
  assert.equal(store.get(`chat-intake:${id}`)?.delivery, "pending");
  chat.subscription = true;
  chat.catalogSubscription = true;
  chat.budgeting = Promise.resolve();
  chat.synchronized = true;
  T3ChatCoordinator.prototype.recover.call(chat);
  assert.equal(dispatch.mock.callCount(), 1);
  assert.equal(dispatch.mock.calls[0]!.arguments[1]?.id, id);
});

test("a lost user acknowledgement does not replay the first command or hold the next message", async (t) => {
  const { chat, session, store } = fixture(t);
  t.mock.method(chat, "dispatch", async () => {});
  const id = "lost-user-acknowledgement";
  await chat.submit("Original message", id);
  const previous = {
    id, workId: id, messageId: id, commandId: `tot-chat:${id}`, sessionId: session.id,
    backend: "tot-t3", kind: "user", phase: "uncertain", createdAt: session.createdAt,
  } as const;
  store.set(`provider-input:${id}`, previous);
  chat.saveSession({ ...session, state: "unverified", activeInputId: id });
  const command = t.mock.method(chat, "command", async () => ({ sequence: 5 }));
  const next = "new-user-message-after-lost-ack";
  await chat.submit("A separate request", next);
  await chat.submit("A separate request", next);
  assert.equal(command.mock.callCount(), 1);
  const sent = command.mock.calls[0]!.arguments[0];
  assert.ok(sent?.type === "message.dispatch");
  assert.equal(sent.messageId, next);
  assert.deepEqual(sent.dispatchMode, { type: "queue_after_active" });
  assert.deepEqual(store.get(`provider-input:${id}`), previous);
});

test("a waiting worker turn accepts a queued message and still honors pending decisions and stops", async (t) => {
  const { chat, session, store } = fixture(t);
  store.set("provider-input:worker-turn", {
    id: "worker-turn", workId: "worker-turn", sessionId: session.id,
    backend: "tot-t3", kind: "user", phase: "accepted", createdAt: session.createdAt,
  });
  chat.saveSession({ ...session, activeInputId: "worker-turn", activeRunId: "worker-run", state: "waiting" });
  const command = t.mock.method(chat, "command", async () => ({ sequence: 6 }));
  const id = "followup-in-waiting-turn";
  await chat.submit("Also consider this", id);
  await chat.submit("Also consider this", id);
  const sent = command.mock.calls[0]!.arguments[0];
  assert.ok(sent?.type === "message.dispatch");
  assert.deepEqual(sent.dispatchMode, { type: "queue_after_active" });

  const decision = t.mock.method(chat, "blockingPending", () => [{ blocking: true }] as never);
  await assert.rejects(chat.submit("Another correction", "blocked-for-decision"), /pending question/);
  decision.mock.restore();
  store.set("stopped-run:worker-run", true);
  await assert.rejects(chat.submit("Another correction", "blocked-for-stopped-run"), /turn is stopped/);
  assert.equal(command.mock.callCount(), 1);
});
