import test from "node:test";
import assert from "node:assert/strict";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { requests } from "../src/chat/requests.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { nativeMessage, nativeRun } from "./fixtures/native-projection.ts";

function fixture(t: test.TestContext) {
  const { store, directory, worker, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  const session: ChatProviderSession = {
    backend: "tot-t3",
    projectId: "project",
    createdAt: "2026-10-22",
    updatedAt: "2026-10-22",
    id: "session",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "thread",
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
  let current = nativeRun("run", "thread", "running", { userMessageId: "first" });
  t.mock.method(chat.rpc, "request", async () => ({ thread: { id: "thread" }, runs: [current] }));
  const message = (id: string, text: string, runId = current.id) =>
    nativeMessage(id, {
      id,
      threadId: "thread",
      role: "user",
      createdBy: "user",
      creationSource: "web",
      runId,
      text,
      createdAt: "2026-10-22T01:00:00Z",
    });
  const start = () => {
    chat.receiveRun(current);
    chat.receiveMessage(message("first", "Investigate the slow Mac update"));
    chat.receiveRun(current);
  };
  const overlap = () => {
    start();
    chat.receiveMessage(message("second", "Also tell me what changed in the README"));
  };
  const finish = (status: "completed" | "interrupted" = "completed") => {
    chat.receiveRun({ ...current, status });
  };
  const control = async () => {
    let sent: any;
    t.mock.method(chat, "dispatch", async (work, events) => {
      sent = { work, events };
    });
    assert.equal(chat.recoverRequests(), true);
    await Promise.resolve();
    assert.equal(chat.recoverRequests(), false);
    assert.ok(sent);
    current = nativeRun("review-run", "thread", "running", { userMessageId: "review-message" });
    store.set(`provider-input:review`, {
      id: "review",
      workId: sent.work.id,
      sessionId: "session",
      messageId: "review-message",
      phase: "accepted",
      kind: "tool-result",
      createdAt: "2026-10-22",
    });
    store.set("chat-message-work:session:review-message", sent.work.id);
    store.set("chat-message-input:session:review-message", "review");
    chat.receiveRun(current);
    return sent;
  };
  return { store, directory, worker, chat, session, message, start, overlap, finish, control };
}

test("overlapping direct requests remain separate and unresolved when one model turn ends", (t) => {
  const { store, chat, session, overlap, finish } = fixture(t);
  overlap();
  finish();
  assert.deepEqual(
    requests(store, session).map((row) => [row.workId, row.retained, row.status]),
    [
      ["first", true, "pending"],
      ["second", true, "pending"],
    ],
  );
  assert.equal(chat.work("first").status, "awaiting_request_review");
  assert.equal(chat.work("second").status, "awaiting_request_review");
  assert.equal(store.get("chat-request-review:session:run")?.phase, "pending");
  finish();
  assert.equal(requests(store, session)[0].revision, 1);
});

test("ordinary chat completes without a review or an assignment", (t) => {
  const { store, chat, start, finish } = fixture(t);
  start();
  finish();
  assert.equal(chat.work("first").status, "completed");
  assert.equal(store.get("chat-request-review:session:run"), null);
  assert.equal(store.get("workers:first"), null);
  assert.equal(store.get("ordered-work"), null);
});

test("replayed terminal history does not enroll requests or rearm old notifications", (t) => {
  const { store, chat, session, message } = fixture(t);
  chat.receiveRun(nativeRun("run", "thread", "completed", { userMessageId: "first" }));
  chat.receiveMessage(message("first", "Historical request"));
  chat.receiveMessage(message("second", "Historical follow-up"));
  chat.receiveRun(nativeRun("run", "thread", "completed", { userMessageId: "first" }));
  assert.deepEqual(requests(store, session), []);
  assert.equal(store.get("chat-request-review:session:run"), null);
});

test("one durable review survives coordinator replacement without duplicate sends or a new thread", async (t) => {
  const { store, chat, session, directory, worker, overlap, finish } = fixture(t);
  overlap();
  finish();
  chat.close();
  const replacement = new T3ChatCoordinator(
    store,
    worker,
    directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  t.after(() => replacement.close());
  let sends = 0;
  t.mock.method(replacement, "dispatch", async (work, events) => {
    sends++;
    assert.equal(work.thread_id, session.threadId);
    assert.equal(events?.length, 1);
  });
  assert.equal(replacement.recoverRequests(), true);
  assert.equal(replacement.recoverRequests(), false);
  await Promise.resolve();
  finish();
  assert.equal(replacement.recoverRequests(), false);
  assert.equal(sends, 1);
});

test("uncertain review dispatch is retained and never retried as a second message", async (t) => {
  const { store, chat, overlap, finish } = fixture(t);
  overlap();
  finish();
  let sends = 0;
  t.mock.method(chat, "dispatch", async () => {
    sends++;
    throw new Error("Receipt lost");
  });
  chat.recoverRequests();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.get("chat-request-review:session:run")?.phase, "failed");
  assert.equal(chat.recoverRequests(), false);
  assert.equal(sends, 1);
});

test("request check focuses the original owner; addressing intake cannot complete a worker task", async (t) => {
  const { store, chat, overlap, finish, control } = fixture(t);
  overlap();
  finish();
  const originalSource = store.get("work-source:first");
  const sent = await control();
  await chat.requestToolCall("session", { action: "focus", workId: "first", revision: 1 });
  const binding = { workId: "first", sourceWorkId: sent.work.id, coordinatorRunId: "review-run" };
  await chat.source(binding).verify();
  assert.deepEqual(store.get("work-source:first"), originalSource);
  store.set("workers:first", [{ threadId: "worker", runId: "worker-run", status: "running" }]);
  await chat.requestToolCall("session", {
    action: "addressed",
    workId: "first",
    revision: 1,
    reason: "Investigation is assigned to the existing live worker, which still owns completion.",
  });
  assert.equal(store.get("workers:first")?.[0].status, "running");
  assert.equal(store.get("provider-outcome:first"), null);
  assert.equal(store.get("chat-retained-request:second")?.status, "pending");
  assert.throws(() => chat.source(binding).assertCurrent());
});

for (const guard of ["stop", "hold", "epoch", "stopped-run", "blocked"]) {
  test(`retained requests cannot bypass ${guard}`, async (t) => {
    const { store, chat, overlap, finish, control } = fixture(t);
    overlap();
    finish();
    await control();
    if (guard === "stop") store.set("stop:first", true);
    if (guard === "hold")
      store.set("ordered-work", { items: [{ workId: "first", gate: "deferred" }] });
    if (guard === "epoch")
      store.set("work-source:first", { ...store.get("work-source:first"), epoch: "other" });
    if (guard === "stopped-run") store.set("stopped-run:run", true);
    if (guard === "blocked")
      await chat.requestToolCall("session", {
        action: "blocked",
        workId: "first",
        revision: 1,
        reason: "Waiting for the user's deployment decision.",
      });
    const revision = store.get("chat-retained-request:first")!.revision;
    await assert.rejects(
      chat.requestToolCall("session", { action: "focus", workId: "first", revision }),
    );
    assert.equal(store.get("chat-request-focus:review"), null);
  });
}

test("a notification cannot cancel a request or claim an unrelated scope", async (t) => {
  const { chat, overlap, finish, control } = fixture(t);
  overlap();
  finish();
  await control();
  await assert.rejects(
    chat.requestToolCall("session", {
      action: "cancelled",
      workId: "first",
      revision: 1,
      reason: "New message replaced it",
      evidence: "Also tell me",
    }),
    /current user's exact words/,
  );
  await assert.rejects(
    chat.requestToolCall("session", {
      action: "addressed",
      workId: "first",
      revision: 0,
      reason: "Wrong revision",
    }),
    /current revision/,
  );
});

test("explicitly retained promises survive a single-message turn and stop does not trigger a continuation", async (t) => {
  const { store, chat, start, finish } = fixture(t);
  start();
  await chat.requestToolCall("session", {
    action: "retain",
    workId: "first",
    revision: 0,
    reason: "Check the archive size and transfer path before reporting the cause.",
  });
  finish("interrupted");
  assert.equal(store.get("chat-retained-request:first")?.status, "pending");
  assert.equal(store.get("chat-request-review:session:run"), null);
  assert.equal(chat.recoverRequests(), false);
});

test("a late steering acknowledgement reopens only automatic intake accounting", (t) => {
  const { store, chat, session, start, finish, message } = fixture(t);
  start();
  finish();
  chat.receiveMessage(
    message("second", "An overlapping message observed after the terminal event"),
  );
  assert.deepEqual(
    requests(store, session).map((row) => row.status),
    ["pending", "pending"],
  );
  assert.equal(chat.work("first").status, "awaiting_request_review");
  assert.equal(store.get("chat-request-review:session:run")?.phase, "pending");
});

test("a genuine later user can resume blocked intake while its original owner and task gates remain", async (t) => {
  const { store, chat, overlap, finish, control, message } = fixture(t);
  overlap();
  finish();
  await control();
  await chat.requestToolCall("session", {
    action: "blocked",
    workId: "first",
    revision: 1,
    reason: "Waiting for the user's choice of test machine.",
  });
  const run = nativeRun("later-run", "thread", "running", { userMessageId: "later" });
  chat.receiveRun(run);
  chat.receiveMessage(
    message("later", "Use the test Mac and continue the download investigation", "later-run"),
  );
  chat.receiveRun(run);
  t.mock.method(chat.rpc, "request", async () => ({ thread: { id: "thread" }, runs: [run] }));
  await chat.requestToolCall("session", {
    action: "resume",
    workId: "first",
    revision: 2,
    reason: "The user selected the test Mac",
    evidence: "Use the test Mac and continue the download investigation",
  });
  await chat.requestToolCall("session", { action: "focus", workId: "first", revision: 3 });
  assert.equal(store.get("provider-input:later")?.assignmentWorkId, "first");
  assert.equal(store.get("work-source:first")?.runId, "run");
});

test("a changed hold invalidates the already selected request before another tool can act", async (t) => {
  const { store, chat, overlap, finish, control } = fixture(t);
  overlap();
  finish();
  const sent = await control();
  await chat.requestToolCall("session", { action: "focus", workId: "first", revision: 1 });
  const authority = chat.source({
    workId: "first",
    sourceWorkId: sent.work.id,
    coordinatorRunId: "review-run",
  });
  store.set("ordered-work", { items: [{ workId: "first", gate: "check" }] });
  assert.throws(() => authority.assertCurrent(), /no longer allowed/);
});

test("an already reconciled overlap needs no extra model turn", async (t) => {
  const { store, chat, overlap, finish } = fixture(t);
  overlap();
  for (const workId of ["first", "second"])
    await chat.requestToolCall("session", {
      action: "addressed",
      workId,
      revision: 1,
      reason:
        workId === "first"
          ? "Reported the verified archive size and transfer path."
          : "Answered the README question.",
    });
  finish();
  assert.equal(store.get("chat-request-review:session:run"), null);
  assert.equal(chat.work("first").status, "completed");
  assert.equal(chat.work("second").status, "completed");
});

test("the real dispatcher sends one agent notification on the same thread, not a replayed user request", async (t) => {
  const { store, chat, overlap, finish } = fixture(t);
  overlap();
  finish();
  const commands: any[] = [];
  t.mock.method(chat, "command", async (command) => {
    commands.push(command);
    return { sequence: 1 };
  });
  assert.equal(chat.recoverRequests(), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(chat.recoverRequests(), false);
  assert.equal(commands.length, 1);
  const command = commands[0];
  assert.equal(command.type, "message.dispatch");
  assert.equal(command.threadId, "thread");
  assert.equal(command.createdBy, "agent");
  assert.equal(command.creationSource, "server");
  assert.equal(command.dispatchMode.type, "queue_after_active");
  assert.equal(command.notification.summary, "Unfinished request check");
  assert.match(command.text, /Internal unfinished-request check/);
  assert.equal(store.get("chat-request-review:session:run")?.phase, "sent");
});

test("a verified completed worker assessment resolves intake without reopening its task", (t) => {
  const { store, chat, overlap, finish } = fixture(t);
  overlap();
  store.set("workers:first", [{ threadId: "worker", runId: "worker-run", status: "completed" }]);
  store.set("provider-outcome:first", {
    status: "completed",
    evidence: "Verified exact worker result",
    source: { runId: "run" },
  });
  finish();
  assert.equal(store.get("chat-retained-request:first")?.status, "addressed");
  assert.equal(chat.work("first").status, "completed");
  assert.deepEqual(store.get("chat-request-review:session:run")?.workIds, ["second"]);
});
