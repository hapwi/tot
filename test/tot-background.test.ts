import test from "node:test";
import assert from "node:assert/strict";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { BackgroundWork } from "../src/chat/background.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";

test("background stream failure and recovery leave the main chat connection status alone", async (t) => {
  const { background, main, store } = await fixture(t);
  store.set("chat-connection-error", null);
  t.mock.method(background.coordinator.rpc, "request", async () => {
    throw new Error("Background stream failed");
  });
  t.mock.method(background.coordinator, "pumpBudget", async () => {});
  T3ChatCoordinator.prototype.recover.call(background.coordinator);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(store.get("chat-connection-error"), null);
  assert.match(store.get("chat-background-error") ?? "", /disconnected/);
  background.coordinator.receive({ kind: "synchronized" });
  assert.equal(store.get("chat-background-error"), null);
  assert.equal(store.get("chat-connection-error"), null);
  assert.equal(main.session()?.id, "main");
});

async function fixture(t: test.TestContext) {
  const f = coordinatorFixture(t, T3ChatCoordinator);
  const main = f.coordinator;
  f.store.set("coordinator-backend", "tot-t3");
  f.store.set("connection", {
    owner: "tot",
    environmentId: "tot",
    endpoint: "http://127.0.0.1:4319",
    token: "secret",
    expiresAt: Date.now() + 3600000,
    credentialId: "tot",
  });
  const session: ChatProviderSession = {
    id: "main",
    backend: "tot-t3",
    epoch: "main-epoch",
    projectId: "scratch",
    threadId: "main-thread",
    environmentId: "tot",
    state: "idle",
    activeInputId: null,
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelId: "model",
      modelTitle: "Model",
      runtimeMode: "approval-required",
    },
    createdAt: "2026-10-25",
    updatedAt: "2026-10-25",
  };
  main.saveSession(session);
  f.store.set("chat-current-session", session.id);
  const background = new BackgroundWork(main, f.directory, "http://127.0.0.1:4317", () => {});
  t.after(() => background.coordinator.close());
  t.mock.method(main, "command", async (command) => {
    assert.equal(command.type, "thread.create");
    assert.equal(command.projectId, "scratch");
    assert.notEqual(command.threadId, session.threadId);
    return { sequence: 1 };
  });
  t.mock.method(background.coordinator, "recover", () => {});
  await background.initialize();
  const original = {
    id: "task",
    project_id: "project",
    coordinator_id: "tot-t3:main",
    request: "Do authorized work",
    prompt: "",
    status: "waiting_for_workers",
    created_at: "2026-10-25",
    updated_at: "2026-10-25",
  };
  f.store.put("work", original);
  f.store.set("work-source:task", {
    backend: "tot-t3",
    sessionId: session.id,
    epoch: session.epoch,
    threadId: session.threadId,
    environmentId: "tot",
  });
  const control = {
    ...original,
    id: "control",
    request: "",
    status: "queued",
    thread_id: session.threadId,
  };
  f.store.put("work", control);
  f.store.set("work-kind:control", "provider-control");
  f.store.set("work-source:control", {
    ...f.store.get("work-source:task"),
    assignmentWorkId: original.id,
  });
  f.store.set("worker-control:control", {
    workId: original.id,
    environmentId: "tot",
    threadId: "project-thread",
    runId: "project-run",
    eventKey: "event",
  });
  return { ...f, main, background, session, original, control };
}

test("slow background task updates leave the foreground dispatch independent", async (t) => {
  const f = await fixture(t);
  let finish!: () => void;
  const blocked = new Promise<void>((resolve) => {
    finish = resolve;
  });
  t.mock.method(f.background.coordinator, "send", () => blocked);
  const foreground: string[] = [];
  t.mock.method(f.main, "send", async (_session, work) => {
    foreground.push(work.id);
  });
  const background = f.main.dispatch(f.control, [{ key: "event" }]);
  f.store.put("work", { ...f.original, id: "new-user-message", request: "Hi", status: "queued" });
  f.store.set("work-source:new-user-message", { ...f.store.get("work-source:task") });
  await f.main.dispatch(f.main.work("new-user-message")!, null);
  assert.deepEqual(foreground, ["new-user-message"]);
  assert.equal(f.main.session()?.threadId, "main-thread");
  assert.equal(f.main.session()?.state, "idle");
  assert.equal(f.store.get("work-source:task")?.sessionId, "main");
  assert.equal(f.store.get("work-source:control")?.lane, "background");
  assert.equal(f.background.coordinator.backgroundScope("control")?.workIds[0], "task");
  finish();
  await background;
});

test("background delegation refuses user inputs, stopped tasks and changed ownership", async (t) => {
  const f = await fixture(t);
  assert.throws(
    () => f.background.coordinator.bindControl(f.original),
    /validated background control/,
  );
  f.store.set("stop:task", true);
  assert.throws(() => f.background.coordinator.bindControl(f.control), /unstopped task scope/);
  f.store.set("stop:task", null);
  f.store.set("chat-automation:main", { paused: true, at: new Date().toISOString() });
  assert.throws(() => f.background.coordinator.bindControl(f.control), /changed or stopped/);
  f.store.set("chat-automation:main", null);
  f.background.coordinator.bindControl(f.control);
  f.store.set("chat-background-parent", { sessionId: "other", epoch: "other" });
  assert.throws(() => f.background.coordinator.backgroundScope("control"), /changed or stopped/);
});

test("background results are delivered once without starting a foreground turn", async (t) => {
  const f = await fixture(t);
  const facts: string[] = [];
  t.mock.method(f.main, "recordFact", async (fact) => {
    facts.push(fact.text);
    return { messageId: fact.messageId };
  });
  f.background.coordinator.bindControl(f.control);
  f.background.coordinator.onBackgroundResult!(
    "control",
    "The task status is now current.",
    "background-result:run",
  );
  await f.background.flush();
  await f.background.flush();
  assert.deepEqual(facts, ["The task status is now current."]);
  assert.equal(f.main.session()?.activeRunId, undefined);
});

test("creating a background coordinator does not reset an active foreground session", async (t) => {
  const f = await fixture(t);
  f.main.saveSession({
    ...f.session,
    state: "running",
    activeInputId: "user-input",
    activeRunId: "user-run",
  });
  const second = new BackgroundWork(f.main, f.directory, "http://127.0.0.1:4317", () => {});
  t.after(() => second.coordinator.close());
  assert.equal(f.main.session()?.state, "running");
  assert.equal(f.main.session()?.activeRunId, "user-run");
});
