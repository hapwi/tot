import test from "node:test";
import assert from "node:assert/strict";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";

test("a worker result is queued into Tot's own conversation, not a private thread", async (t) => {
  const { store, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  const selection = {
    providerId: "codex",
    providerTitle: "Codex",
    modelId: "model",
    modelTitle: "Model",
  };
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", "main");
  store.set("chat-session:main", {
    backend: "tot-t3",
    id: "main",
    epoch: "epoch",
    environmentId: "env",
    threadId: "main-thread",
    projectId: "scratch",
    state: "idle",
    activeInputId: null,
    activeRunId: null,
    selection,
    createdAt: "2026-11-12",
    updatedAt: "2026-11-12",
  });
  const row = {
    project_id: "project",
    coordinator_id: "tot-t3:main",
    request: "",
    prompt: "",
    status: "queued",
    thread_id: "main-thread",
    run_id: null,
    created_at: "2026-11-12",
    updated_at: "2026-11-12",
  };
  store.put("work", { ...row, id: "control" });
  store.set("work-kind:control", "provider-control");
  store.set("work-source:control", {
    backend: "tot-t3",
    sessionId: "main",
    epoch: "epoch",
    environmentId: "env",
    threadId: "main-thread",
  });
  chat.synchronized = true;
  t.mock.method(chat, "refreshInstructions", async () => {});
  const commands: any[] = [];
  t.mock.method(chat, "command", async (command: any) => {
    commands.push(command);
    return { sequence: 1 };
  });
  const event = {
    key: "worker-wake:a",
    environmentId: "env",
    threadId: "worker",
    runId: "worker-run",
    workId: "task",
    status: "completed",
  };
  await chat.dispatch(chat.work("control")!, [event]);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].threadId, "main-thread");
  assert.deepEqual(commands[0].dispatchMode, { type: "queue_after_active" });
  assert.equal(commands[0].creationSource, "server");
  assert.equal(store.get("chat-background-session"), null, "no private thread is created");
});

test("a turn told about several results may act on exactly those tasks", async (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  const { controlScope } = await import("../src/chat/control-scope.ts");
  store.set("chat-session:main", {
    backend: "tot-t3",
    id: "main",
    epoch: "epoch",
    environmentId: "env",
    threadId: "main-thread",
    projectId: "scratch",
    state: "running",
    activeInputId: null,
    activeRunId: "run",
    createdAt: "2026-11-12",
    updatedAt: "2026-11-12",
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelId: "model",
      modelTitle: "Model",
    },
  });
  store.set("work-kind:control", "provider-control");
  store.set("work-source:control", {
    backend: "tot-t3",
    sessionId: "main",
    epoch: "epoch",
    environmentId: "env",
    threadId: "main-thread",
  });
  const result = (workId: string) => ({
    workId,
    environmentId: "env",
    threadId: `${workId}-worker`,
    runId: `${workId}-run`,
  });
  store.set("worker-control:control", {
    ...result("readme"),
    members: [result("login"), result("tests")],
  });
  assert.deepEqual(controlScope(store, "control")?.workIds, ["readme", "login", "tests"]);
  store.set("worker-control:control", result("readme"));
  assert.deepEqual(
    controlScope(store, "control")?.workIds,
    ["readme"],
    "a single result keeps its own scope",
  );
  store.set("chat-session:main", { ...store.get("chat-session:main")!, epoch: "new" });
  assert.equal(controlScope(store, "control"), null, "a replaced conversation grants nothing");
});
