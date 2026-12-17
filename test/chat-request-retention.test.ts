import { bindOrderedContinuation } from "../src/ordered-work.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.ts";
import { TaskLifecycle } from "../src/task-lifecycle.ts";
import { T3 } from "../src/t3.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import {
  requests,
  settleRequests,
  retainWorkerDelivery,
  acceptWorkerDelivery,
  originalRequestReply,
  settleFinishedTaskRequests,
  retainDelegatedRequest,
} from "../src/chat/requests.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { nativeMessage, nativeRun } from "./fixtures/native-projection.ts";
import { taskAcceptanceScope } from "../src/task-acceptance.ts";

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
  const overlap = (retain = true) => {
    start();
    chat.receiveMessage(message("second", "Also tell me what changed in the README"));
    if (retain)
      for (const id of ["first", "second"]) {
        const row = store.get(`chat-retained-request:${id}`)!;
        store.set(`chat-retained-request:${id}`, {
          ...row,
          retained: true,
          retention: "explicit",
          reason: "The requested outcome is unfinished.",
          revision: 1,
        });
      }
  };
  const finish = (status: "completed" | "interrupted" = "completed") => {
    chat.receiveRun({ ...current, status });
  };
  const control = async () => {
    let sent: any;
    t.mock.method(chat, "dispatch", async (work: any, events: any) => {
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

test("explicitly retained requests remain separate and unresolved when one model turn ends", (t) => {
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

test("overlapping conversation inputs finish without a second model turn or task closure proof", (t) => {
  const { store, chat, session, overlap, finish } = fixture(t);
  overlap(false);
  finish();
  assert.deepEqual(
    requests(store, session).map((row) => [row.workId, row.retained, row.status]),
    [
      ["first", false, "addressed"],
      ["second", false, "addressed"],
    ],
  );
  assert.equal(store.get("chat-request-review:session:run"), null);
  assert.equal(chat.recoverRequests(), false);
  assert.equal(chat.work("first").status, "completed");
  assert.equal(chat.work("second").status, "completed");
  assert.equal(store.get("ordered-work"), null);
});

test("legacy chat-only cleanup is retired before another model can be dispatched", (t) => {
  const { store, chat, session, overlap, finish } = fixture(t);
  overlap(false);
  finish();
  for (const row of requests(store, session)) {
    store.set(`chat-retained-request:${row.workId}`, {
      ...row,
      retained: true,
      status: "pending",
      reason: null,
    });
    chat.update(row.workId, { status: "awaiting_request_review" });
  }
  // Retain the old pending review as it would appear after recovery of a prior build.
  store.set("chat-request-review:session:run", {
    sessionId: session.id,
    epoch: session.epoch,
    runId: "run",
    workIds: ["first", "second"],
    phase: "pending",
  });
  t.mock.method(chat, "dispatch", async () =>
    assert.fail("Legacy chat accounting dispatched a model turn"),
  );
  assert.equal(chat.recoverRequests(), false);
  assert.equal(store.get("chat-request-review:session:run")?.phase, "sent");
  assert.equal(chat.work("first").status, "completed");
  assert.equal(chat.work("second").status, "completed");
});

test("a restart reopens the exact queued launch after its old writer was closed", async (t) => {
  const { store, chat, start, finish, control } = fixture(t);
  start();
  finish();
  const prior = store.get("chat-retained-request:first")!;
  const launch = { projectId: "tot", briefId: "voice-brief" };
  store.set("chat-retained-request:first", {
    ...prior, status: "pending", retained: true, retention: "task",
    waitingForCheckout: { blockingWorkId: "old", briefId: launch.briefId },
  });
  chat.update("first", { status: "awaiting_request_review" });
  store.set(`queued-launch:${launch.briefId}`, {
    blockingWorkId: "old", requestWorkId: "first", launch, recordedAt: "2026-10-22",
  });
  store.set("task-closed:old", { taskId: "old", recordedAt: "2026-10-22" });
  const sent = await control();
  assert.match(sent.events[0].text, /"briefId":"voice-brief"/);
  assert.match(sent.events[0].text, /"previousWriterClosed":true/);
});

test("a later ordinary turn cannot re-arm legacy chat-only intake from a different completed run", (t) => {
  const { store, chat, session, start, finish, message } = fixture(t);
  start();
  finish();
  const prior = store.get("chat-retained-request:first")!;
  store.set("chat-retained-request:first", {
    ...prior,
    retained: true,
    status: "pending",
    reason: null,
  });
  chat.update("first", { status: "awaiting_request_review" });
  store.set("chat-request-review:session:old-check", {
    sessionId: session.id,
    epoch: session.epoch,
    runId: "old-check",
    workIds: ["first"],
    phase: "pending",
  });
  assert.equal(chat.recoverRequests(), false);
  assert.equal(store.get("chat-request-review:session:old-check")?.phase, "sent");
  // Simulate another stale implicit record that a new genuine turn would previously carry forward.
  store.set("chat-retained-request:first", {
    ...prior,
    retained: true,
    status: "pending",
    reason: null,
  });
  const later = nativeRun("later", "thread", "running", { userMessageId: "later-message" });
  chat.receiveRun(later);
  chat.receiveMessage(message("later-message", "Thanks", "later"));
  chat.receiveRun({ ...later, status: "completed" });
  assert.equal(store.get("chat-retained-request:first")?.status, "addressed");
  assert.equal(store.get("chat-request-review:session:later"), null);
  assert.equal(chat.recoverRequests(), false);
});

test("accepted project work stays pending without a polling cleanup turn while its worker runs", (t) => {
  const { store, chat, start, finish } = fixture(t);
  start();
  store.set("workers:first", [
    {
      environmentId: "tot",
      projectId: "project",
      threadId: "project-worker",
      runId: "worker-run",
      status: "running",
    },
  ]);
  finish();
  assert.equal(store.get("chat-retained-request:first")?.retained, true);
  assert.equal(store.get("chat-retained-request:first")?.status, "pending");
  assert.equal(store.get("chat-request-review:session:run"), null);
  assert.equal(chat.recoverRequests(), false);
  assert.equal(store.get("workers:first")?.[0].status, "running");
});

test("user-accepted work finishes its intake without another proof job or altered machine evidence", (t) => {
  const { store, start, finish, chat } = fixture(t);
  start();
  store.set("workers:first", [
    {
      environmentId: "tot",
      projectId: "project",
      threadId: "worker",
      runId: "worker-run",
      status: "completed",
    },
  ]);
  const outcome = { status: "blocked", evidence: "Old source verification unavailable" };
  store.set("provider-outcome:first", outcome);
  store.set("task-user-acceptance:first", {
    taskId: "first",
    scopeBasis: taskAcceptanceScope(store, "first"),
    source: "host-user",
    sourceWorkId: null,
    runId: null,
    evidence: "It is fixed",
    reason: "User confirmed the outcome",
    recordedAt: new Date().toISOString(),
  });
  finish();
  assert.equal(store.get("chat-retained-request:first")?.status, "addressed");
  assert.equal(store.get("chat-request-review:session:run"), null);
  assert.deepEqual(store.get("provider-outcome:first"), outcome);
  assert.equal(chat.recoverRequests(), false);
});

test("continuations retain their canonical running task without a cleanup polling turn", (t) => {
  const { store, start, finish } = fixture(t);
  start();
  store.set("work-goal:first", "original-task");
  store.set("workers:original-task", [
    {
      environmentId: "tot",
      projectId: "project",
      threadId: "worker",
      runId: "worker-run",
      status: "running",
    },
  ]);
  finish();
  assert.equal(store.get("chat-retained-request:first")?.status, "pending");
  assert.equal(store.get("chat-retained-request:first")?.retention, "task");
  assert.equal(store.get("chat-request-review:session:run"), null);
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

test("a task-owned wake reconciles only its bound original request after the original turn ends", async (t) => {
  const { store, chat, overlap, finish, control } = fixture(t);
  overlap();
  finish();
  const notification = await control();
  const id = notification.work.id;
  store.set(`work-kind:${id}`, "provider-control");
  store.set(`chat-request-control:${id}`, null);
  store.set(`work-source:${id}`, { ...store.get(`work-source:${id}`), assignmentWorkId: "first" });
  store.set(`worker-control:${id}`, {
    workId: "first",
    environmentId: "tot",
    threadId: "task-thread",
    runId: "task-run",
    taskOwned: true,
    sessionId: "session",
    epoch: "epoch",
  });
  const wake = store.get(`worker-control:${id}`);
  store.set(`worker-control:${id}`, { ...wake, epoch: "another-epoch" });
  await assert.rejects(
    chat.requestToolCall("session", { action: "focus", workId: "first", revision: 1 }),
    /ownership transfer/,
  );
  store.set(`worker-control:${id}`, wake);
  store.set("stop:first", { requestedAt: "2026-10-22" });
  await assert.rejects(
    chat.requestToolCall("session", { action: "focus", workId: "first", revision: 1 }),
    /exact active/,
  );
  store.set("stop:first", null);
  await chat.requestToolCall("session", { action: "focus", workId: "first", revision: 1 });
  await assert.rejects(
    chat.requestToolCall("session", { action: "focus", workId: "second", revision: 1 }),
    /own original requests/,
  );
  chat.update("first", { status: "completed" });
  await chat.requestToolCall("session", {
    action: "addressed",
    workId: "first",
    revision: 1,
    reason: "The requested result was delivered.",
  });
  assert.equal(store.get("chat-retained-request:first")?.status, "addressed");
  assert.equal(store.get("chat-retained-request:second")?.status, "pending");
});

test("current-request identity and revision are supplied without a discovery read; stale explicit revisions still fail", async (t) => {
  const { chat, start, store } = fixture(t);
  start();
  await chat.requestToolCall("session", { action: "retain", reason: "Deliver the investigation." });
  assert.equal(store.get("chat-retained-request:first")?.retained, true);
  await assert.rejects(
    chat.requestToolCall("session", { action: "focus", revision: 0 }),
    /current revision/,
  );
  await chat.requestToolCall("session", { action: "focus" });
  assert.equal(store.get("chat-request-focus:first")?.workId, "first");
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
  t.mock.method(replacement, "dispatch", async (work: any, events: any) => {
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

test("a background review lists only its scope and can submit its user's own task for completion", async (t) => {
  const { store, chat, overlap, finish, control } = fixture(t);
  overlap();
  finish();
  await control();
  const review = store.get("chat-request-review:session:run")!;
  store.set("chat-request-review:session:run", { ...review, workIds: ["first"] });
  const list = (await chat.requestToolCall("session", { action: "read" })) as {
    items: { workId: string }[];
  };
  assert.deepEqual(
    list.items.map((row) => row.workId),
    ["first"],
  );
  await chat.requestToolCall("session", { action: "focus", workId: "first", revision: 1 });
  store.set("workers:first", [
    {
      threadId: "worker",
      runId: "worker-run",
      status: "completed",
      projectId: "project",
      environmentId: "tot",
    },
  ]);
  chat.taskLifecycle = new TaskLifecycle(store, chat.worker);
  const request = {
    action: "complete",
    workId: "first",
    requestId: "local",
    reason: "Checked the result",
    evidence: "Investigate the slow Mac update",
  };
  const receipt = (await chat.tool("session", "tot_lifecycle", request)) as { status: string };
  assert.equal(receipt.status, "queued");
  const saved = store.get("task-lifecycle-command:local")!.receipt;
  assert.ok("authority" in saved && saved.authority?.workId === "first");
  await assert.rejects(
    chat.tool("session", "tot_lifecycle", { ...request, workId: "second" }),
    /exact current user authority/,
  );
  await assert.rejects(
    chat.tool("session", "tot_lifecycle", { ...request, action: "close-out" }),
    /exact current user authority/,
  );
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
  // The user's stop arrives as its own interrupt request before the run ends.
  chat.receiveActivity(
    {
      type: "run_interrupt_request",
      threadId: "thread",
      runId: "run",
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as never,
    1,
  );
  finish("interrupted");
  assert.equal(store.get("chat-retained-request:first")?.status, "pending");
  assert.equal(store.get("chat-request-review:session:run"), null);
  assert.equal(chat.recoverRequests(), false);
});

test("a turn cut off without a stop, by a restart or provider failure, gets its unfinished-request check", async (t) => {
  const { store, chat, start, finish } = fixture(t);
  start();
  await chat.requestToolCall("session", {
    action: "retain",
    workId: "first",
    revision: 0,
    reason: "Check the archive size and transfer path before reporting the cause.",
  });
  finish("interrupted");
  assert.equal(store.get("stopped-run:run"), null, "a cut-off turn is unfinished, not stopped");
  assert.equal(store.get("chat-retained-request:first")?.status, "pending");
  assert.equal(
    store.get("chat-request-review:session:run")?.phase,
    "pending",
    "Tot picks the work up again",
  );
});

test("late steering acceptance does not reopen a completed conversation for cleanup", (t) => {
  const { store, chat, session, start, finish, message } = fixture(t);
  start();
  finish();
  chat.receiveMessage(
    message("second", "An overlapping message observed after the terminal event"),
  );
  assert.deepEqual(
    requests(store, session).map((row) => row.status),
    ["addressed", "addressed"],
  );
  assert.equal(chat.work("first").status, "completed");
  assert.equal(store.get("chat-request-review:session:run"), null);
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
  t.mock.method(chat, "command", async (command: any) => {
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

test("three requests survive a question during follow-through and a restart while one stays blocked", async (t) => {
  const { store, directory, chat, session, overlap, message, finish, control } = fixture(t);
  overlap();
  chat.receiveMessage(message("third", "Deploy the approved changes after I choose the target"));
  await chat.requestToolCall("session", {
    action: "blocked",
    workId: "third",
    revision: 0,
    reason: "Awaiting the user's deployment target; no deployment is authorized yet.",
  });
  finish();
  const firstCheck = await control();
  await chat.requestToolCall("session", {
    action: "addressed",
    workId: "second",
    revision: 1,
    reason: "Answered the README question using the current diff.",
  });
  await chat.requestToolCall("session", { action: "focus", workId: "first", revision: 1 });
  chat.receiveMessage(message("question", "What does that version number mean?"));
  finish();
  assert.deepEqual(store.get("chat-request-review:session:review-run")?.workIds, ["first"]);
  const original = store.get("work-source:first");
  chat.close();
  const reopened = new Store(directory);
  const restarted = new T3ChatCoordinator(
    reopened,
    new T3(reopened),
    directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  try {
    t.mock.method(restarted, "refreshInstructions", async () => {});
    let sent: any;
    t.mock.method(restarted, "dispatch", async (work: any, events: any) => {
      sent = { work, events };
    });
    assert.equal(restarted.recoverRequests(), true);
    assert.equal(restarted.recoverRequests(), false);
    await Promise.resolve();
    assert.notEqual(sent.work.id, firstCheck.work.id);
    assert.equal(sent.work.thread_id, session.threadId);
    assert.equal(reopened.get("chat-retained-request:third")?.status, "blocked");
    assert.match(reopened.get("chat-retained-request:third")!.reason!, /deployment target/);
    assert.equal(reopened.get("chat-retained-request:second")?.status, "addressed");
    assert.equal(reopened.get("chat-retained-request:question")?.status, "addressed");
    assert.deepEqual(reopened.get("work-source:first"), original);
  } finally {
    restarted.close();
    reopened.close();
  }
});

test("a child-result turn queues one check for an independently retained next step", async (t) => {
  const { store, chat, session, overlap, finish, control } = fixture(t);
  overlap();
  finish();
  const old = store.get("chat-request-review:session:run")!;
  store.set("chat-request-review:session:run", { ...old, phase: "sent" });
  store.set("chat-retained-request:first", {
    ...store.get("chat-retained-request:first")!,
    status: "addressed",
    reason: "Research delivered",
  });
  settleRequests(store, session, "completion-run", "completed", false, true);
  const queued = store.get("chat-request-review:session:completion-run");
  assert.deepEqual(queued?.workIds, ["second"]);
  const sent = await control();
  await chat.requestToolCall("session", { action: "focus", workId: "second", revision: 1 });
  assert.equal(store.get(`chat-request-focus:${sent.work.id}`)?.workId, "second");
  settleRequests(store, session, "completion-run", "completed", false, true);
  assert.equal(store.get("chat-request-review:session:completion-run")?.phase, "sent");
  assert.equal(store.get("chat-retained-request:second")?.status, "pending");
});

for (const kind of ["progress", "completed", "failed"]) {
  test(`a delivered project worker ${kind} event checks the remaining queue only on a result`, async (t) => {
    const { store, chat, overlap, finish } = fixture(t);
    overlap();
    finish();
    store.set("chat-request-review:session:run", {
      ...store.get("chat-request-review:session:run")!,
      phase: "sent",
    });
    const work = { ...chat.work("first")!, id: "worker-event", status: "queued" };
    store.put("work", work);
    store.set("work-kind:worker-event", "provider-control");
    t.mock.method(chat, "command", async () => ({ sequence: 1 }));
    await chat.send(chat.requireSession(), work, [
      { workId: "first", threadId: "worker", update: { kind } },
    ]);
    const id = chat.requireSession().activeInputId!;
    const { messageId } = store.get(`provider-input:${id}`)!;
    const run = nativeRun("worker-delivery", "thread", "running", { userMessageId: messageId! });
    chat.receiveRun(run);
    chat.receiveRun({ ...run, status: "completed" });
    assert.equal(
      store.get("chat-request-review:session:worker-delivery")?.workIds.includes("second") ?? false,
      kind !== "progress",
    );
  });
}

test("completion-triggered checks never resume a stopped retained next step", (t) => {
  const { store, chat, session, overlap, finish } = fixture(t);
  overlap();
  finish();
  store.set("chat-request-review:session:run", {
    ...store.get("chat-request-review:session:run")!,
    phase: "sent",
  });
  store.set("stop:first", { requestedAt: "2026-10-22" } as never);
  store.set("stop:second", { requestedAt: "2026-10-22" } as never);
  settleRequests(store, session, "completion-run", "completed", false, true);
  assert.equal(chat.recoverRequests(), false);
  assert.equal(store.get("chat-retained-request:second")?.status, "pending");
});

test("a cold host recovers a stranded explicit request and skips a cancelled one", async (t) => {
  const { store, directory, chat, overlap, finish } = fixture(t);
  overlap();
  finish();
  store.set("chat-request-review:session:run", {
    ...store.get("chat-request-review:session:run")!,
    phase: "sent",
  });
  store.set("chat-retained-request:first", {
    ...store.get("chat-retained-request:first")!,
    status: "cancelled",
  });
  chat.close();
  const reopened = new Store(directory);
  const restarted = new T3ChatCoordinator(
    reopened,
    new T3(reopened),
    directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  try {
    const session = restarted.requireSession();
    restarted.saveSession({ ...session, state: "idle", activeInputId: null, activeRunId: null });
    let message = "";
    t.mock.method(restarted, "dispatch", async (_work: unknown, events: { text: string }[]) => {
      message = events[0]!.text;
    });
    assert.equal(restarted.recoverRequests(), true);
    assert.ok(message.includes('"workId":"second"'));
    assert.ok(!message.includes('"workId":"first"'));
    await Promise.resolve();
    assert.equal(restarted.recoverRequests(), false);
  } finally {
    restarted.close();
    reopened.close();
  }
});

test("a status-only review of a queued launch retries after a delay and respects cancellation", async (t) => {
  const { store, chat, overlap, finish, control } = fixture(t);
  overlap();
  finish();
  const row = store.get("chat-retained-request:second")!;
  store.set("chat-retained-request:second", {
    ...row,
    waitingForCheckout: { blockingWorkId: "finished-writer", briefId: "saved-brief" },
  });
  await control();
  finish();
  const key = "chat-request-review:session:run";
  const review = store.get(key)!;
  assert.equal(review.phase, "pending");
  assert.ok(review.retryAt! > Date.now());
  assert.deepEqual(review.workIds, ["first", "second"]);
  assert.equal(chat.recoverRequests(), false);
  store.set("chat-retained-request:first", {
    ...store.get("chat-retained-request:first")!,
    status: "addressed",
  });
  store.set(key, { ...review, retryAt: 0 });
  store.set("chat-retained-request:second", { ...row, status: "cancelled" });
  assert.equal(chat.recoverRequests(), false);
  assert.equal(store.get(key)?.phase, "sent");
});

test("a pure internal follow-through turn cannot rearm itself indefinitely", async (t) => {
  const { store, chat, overlap, finish, control } = fixture(t);
  overlap();
  finish();
  await control();
  finish();
  assert.equal(store.get("chat-request-review:session:review-run"), null);
  assert.equal(chat.recoverRequests(), false);
  assert.equal(store.get("chat-retained-request:first")?.status, "pending");
});

test("replaying an old answered turn cannot wake unrelated newer requests", (t) => {
  const { store, chat, message, overlap, finish } = fixture(t);
  const old = nativeRun("old-run", "thread", "running", { userMessageId: "old" });
  chat.receiveRun(old);
  chat.receiveMessage(message("old", "Hello", "old-run"));
  chat.receiveRun(old);
  chat.receiveRun({ ...old, status: "completed" });
  overlap();
  finish();
  chat.receiveRun({ ...old, status: "completed" });
  assert.equal(store.get("chat-request-review:session:old-run"), null);
  assert.deepEqual(store.get("chat-request-review:session:run")?.workIds, ["first", "second"]);
});

test("parallel project workers keep separate owners and completion while another request is blocked", async (t) => {
  const { store, chat, overlap, message, finish, control } = fixture(t);
  overlap();
  chat.receiveMessage(message("third", "Wait for my deployment target"));
  const left = {
    threadId: "project-a-thread",
    runId: "project-a-run",
    projectId: "project-a",
    status: "running",
  };
  const right = {
    threadId: "project-b-thread",
    runId: "project-b-run",
    projectId: "project-b",
    status: "running",
  };
  store.set("workers:first", [left]);
  store.set("workers:second", [right]);
  await chat.requestToolCall("session", {
    action: "blocked",
    workId: "third",
    revision: 0,
    reason: "Waiting for the user's deployment target.",
  });
  finish();
  assert.equal(chat.work("first").status, "waiting_for_workers");
  assert.equal(chat.work("second").status, "waiting_for_workers");
  assert.equal(chat.recoverRequests(), false, "running project workers do not need polling turns");
  const leftCompleted = { ...left, status: "completed" };
  store.set("workers:first", [leftCompleted]);
  finish();
  await control();
  // Simulate the separate, verified worker-assessment path finishing only project A.
  store.set("provider-outcome:first", {
    status: "completed",
    evidence: "Verified project A's exact result",
    source: { runId: "review-run" },
  });
  chat.update("first", { status: "completed" });
  await chat.requestToolCall("session", {
    action: "addressed",
    workId: "first",
    revision: 1,
    reason: "Reported project A's verified completed worker result.",
  });
  chat.receiveMessage(message("question", "What is project B doing?"));
  finish();
  assert.deepEqual(store.get("workers:first"), [leftCompleted]);
  assert.deepEqual(store.get("workers:second"), [right]);
  assert.equal(store.get("provider-outcome:first")?.status, "completed");
  assert.equal(store.get("provider-outcome:second"), null);
  assert.equal(store.get("chat-retained-request:third")?.status, "blocked");
  assert.equal(store.get("chat-request-review:session:review-run"), null);
  assert.equal(store.get("chat-retained-request:second")?.status, "pending");
  assert.equal(chat.work("first").status, "completed");
  assert.equal(chat.work("second").status, "waiting_for_workers");
});

test("focused pause survives later steering without resending the plan or weakening stopped-source checks", async (t) => {
  const { store, chat, message } = fixture(t);
  const run = nativeRun("run", "thread", "running", { userMessageId: "first" });
  chat.receiveRun(run);
  chat.receiveMessage(message("first", "Put the old phone task back to paused"));
  chat.receiveRun(run);
  chat.receiveMessage(message("second", "Why is your response slow? Pause task-5 too."));
  const items = Array.from({ length: 29 }, (_, i) => ({
    id: `task-${i}`,
    title: `Task ${i}`,
    request: "Original requested scope ".repeat(100),
    finishCriteria: "Verify the original result",
    gate: "continue",
    completion: "outcome",
    projectIds: [],
    workId: null,
    revision: 1,
    delivery: null,
  }));
  store.set("ordered-work", { version: 54, items });
  const input = {
    version: 54,
    taskId: "ordered:task-4",
    gate: "deferred",
    evidence: "back to paused",
  };
  await assert.rejects(chat.tool("session", "tot_followthrough", input), /exact words/);
  await chat.requestToolCall("session", { action: "focus", workId: "first", revision: 0 });
  const receipt = await chat.tool("session", "tot_followthrough", input);
  assert.equal(store.get("ordered-work")?.version, 55);
  assert.equal(store.get("ordered-work")?.items[4].gate, "deferred");
  assert.ok(
    JSON.stringify(store.get("ordered-work")?.items.filter((_, i) => i !== 4)) ===
      JSON.stringify(items.filter((_, i) => i !== 4)),
    "unrelated tasks remain unchanged",
  );
  assert.equal(store.get("ordered-work")?.source?.workId, "second");
  assert.deepEqual(await chat.tool("session", "tot_followthrough", input), receipt);
  bindOrderedContinuation(store, "second", "accepted-worker");
  assert.equal(store.get("ordered-work")?.items[0].workId, "accepted-worker");
  await chat.tool("session", "tot_followthrough", {
    ...input,
    version: 55,
    taskId: "task-5",
    evidence: "Pause task-5",
  });
  assert.equal(store.get("ordered-work")?.items[5].gate, "deferred");
  store.set("work-kind:second", "request-control");
  await assert.rejects(
    chat.tool("session", "tot_followthrough", { ...input, version: 56 }),
    /exact words/,
  );
  assert.equal(store.get("ordered-work")?.version, 56);
  store.set("work-kind:second", null);
  store.set("stop:first", { completed: true });
  await assert.rejects(
    chat.tool("session", "tot_followthrough", { ...input, version: 56 }),
    /source|stopped|selected request/,
  );
  assert.equal(store.get("ordered-work")?.version, 56);
});

test("an overlap review retains scope for its original request while a child finishes", async (t) => {
  const { store, chat, overlap, finish, control } = fixture(t);
  overlap();
  store.set("chat-child-receipt:child", {
    taskId: "child",
    childThreadId: "child-thread",
    sessionId: "session",
    environmentId: "tot",
    threadId: "thread",
    sourceWorkId: "first",
    accepted: true,
  });
  store.set("chat-native-child:session:child", { status: "running" });
  finish();
  assert.deepEqual(store.get("chat-request-review:session:run")?.workIds, ["first", "second"]);
  const sent = await control();
  assert.match(sent.events[0].text, /"taskId":"child"/);
  assert.match(sent.events[0].text, /"workId":"first","revision":1/);
  store.set("chat-native-child:session:child", { status: "completed" });
  await chat.requestToolCall("session", { action: "focus", workId: "first", revision: 1 });
  assert.equal(store.get(`chat-request-focus:${sent.work.id}`)?.workId, "first");
});

test("waiting only on an accepted child does not create a request-check turn", (t) => {
  const { store, start, finish } = fixture(t);
  start();
  store.set("chat-retained-request:first", {
    ...store.get("chat-retained-request:first"),
    retained: true,
  });
  store.set("chat-child-receipt:child", {
    taskId: "child",
    childThreadId: "child-thread",
    sessionId: "session",
    environmentId: "tot",
    threadId: "thread",
    sourceWorkId: "first",
    accepted: true,
  });
  store.set("chat-native-child:session:child", { status: "running" });
  finish();
  assert.equal(store.get("chat-request-review:session:run"), null);
});

test("a stopped old request cannot wake a premature check while the current child is still researching", async (t) => {
  const { store, chat, session, start, finish } = fixture(t);
  store.set("chat-retained-request:old", {
    workId: "old",
    sessionId: "session",
    epoch: "epoch",
    threadId: "thread",
    runId: "old-run",
    retained: true,
    status: "pending",
    reason: null,
    revision: 1,
  });
  store.set("stopped-run:old-run", true);
  start();
  store.set("chat-child-receipt:child", {
    taskId: "child",
    childThreadId: "child-thread",
    sessionId: "session",
    environmentId: "tot",
    threadId: "thread",
    sourceWorkId: "first",
    accepted: true,
  });
  store.set("chat-native-child:session:child", { status: "running" });
  retainDelegatedRequest(store, session, "first");
  finish();
  assert.equal(store.get("chat-request-review:session:run"), null);
  // A review that already exists, such as one carried by a later user turn, waits for the child too.
  store.set("chat-request-review:session:later-run", {
    sessionId: "session",
    epoch: "epoch",
    runId: "later-run",
    workIds: ["old", "first"],
    phase: "pending",
  });
  let sends = 0;
  t.mock.method(chat, "dispatch", async () => {
    sends++;
  });
  assert.equal(chat.recoverRequests(), false);
  assert.equal(sends, 0);
  const queued = t.mock.fn();
  t.mock.method(globalThis, "queueMicrotask", queued);
  chat.receiveNativeChildren([
    {
      id: "child",
      threadId: "thread",
      runId: "run",
      origin: "app_owned",
      childThreadId: "child-thread",
      status: "completed",
      result: "Verified result",
    } as Parameters<typeof chat.receiveNativeChildren>[0][number],
  ]);
  assert.equal(queued.mock.callCount(), 1);
  assert.deepEqual(store.get("chat-request-review:session:run")?.workIds, ["first"]);
  assert.equal(chat.recoverRequests(), true);
  await Promise.resolve();
  assert.equal(chat.recoverRequests(), false);
  assert.equal(sends, 1);
  assert.equal(store.get("chat-request-review:session:later-run")?.phase, "sent");
  assert.equal(store.get("chat-retained-request:first")?.status, "pending");
  assert.equal(store.get("chat-retained-request:old")?.status, "pending");
});

test("a terminal child arriving after its parent creates one bounded closeout check", (t) => {
  const { store, chat, start, finish } = fixture(t);
  start();
  store.set("chat-retained-request:first", {
    ...store.get("chat-retained-request:first"),
    retained: true,
  });
  store.set("chat-child-receipt:child", {
    taskId: "child",
    childThreadId: "child-thread",
    sessionId: "session",
    environmentId: "tot",
    threadId: "thread",
    sourceWorkId: "first",
    accepted: true,
  });
  store.set("chat-native-child:session:child", { status: "running" });
  finish();
  assert.equal(store.get("chat-request-review:session:run"), null);
  const child = {
    id: "child",
    threadId: "thread",
    runId: "run",
    origin: "app_owned",
    childThreadId: "child-thread",
    status: "completed",
    result: "Verified result",
  } as Parameters<typeof chat.receiveNativeChildren>[0][number];
  chat.receiveNativeChildren([child]);
  const review = store.get("chat-request-review:session:run");
  assert.deepEqual(review?.workIds, ["first"]);
  store.set("chat-request-review:session:run", { ...review!, phase: "sent" });
  chat.receiveNativeChildren([child]);
  assert.equal(store.get("chat-request-review:session:run")?.phase, "sent");
});

test("a burst of repeated terminal child observations schedules one Main Tot closeout", async (t) => {
  const { store, chat, start, finish } = fixture(t);
  start();
  store.set("chat-retained-request:first", { ...store.get("chat-retained-request:first")!, retained: true });
  store.set("chat-child-receipt:child", {
    taskId: "child", childThreadId: "child-thread", sessionId: "session",
    environmentId: "tot", threadId: "thread", sourceWorkId: "first", accepted: true,
  });
  store.set("chat-native-child:session:child", { status: "running" });
  finish();
  assert.equal(store.get("chat-request-review:session:run"), null);
  const child = {
    id: "child", threadId: "thread", runId: "run", origin: "app_owned",
    childThreadId: "child-thread", status: "completed", result: "Verified result",
  } as Parameters<typeof chat.receiveNativeChildren>[0][number];
  const recoveries: (() => void)[] = [];
  t.mock.method(globalThis, "queueMicrotask", (fn: () => void) => recoveries.push(fn));
  t.mock.method(chat, "recover", () => { chat.recoverRequests(); });
  const dispatches = t.mock.method(chat, "dispatch", async () => {});
  const since = performance.now();
  for (let i = 0; i < 40; i++) chat.receiveNativeChildren([child]);
  recoveries.forEach((recover) => recover());
  const elapsed = performance.now() - since;
  if (process.env.TOT_WAKE_MEASUREMENT)
    console.log(JSON.stringify({ inputs: 40, recoveryCallbacks: recoveries.length, dispatches: dispatches.mock.callCount(), elapsed }));
  assert.equal(dispatches.mock.callCount(), 1);
  assert.deepEqual(store.get<{ projectionResult: string }>("chat-child-receipt:child")?.projectionResult, "Verified result");
  assert.equal(recoveries.length, 1);
});

test("addressed accepts concrete result evidence without weakening cancellation requirements", async (t) => {
  const { store, chat, overlap } = fixture(t);
  overlap();
  await chat.requestToolCall("session", {
    action: "addressed",
    workId: "second",
    revision: 1,
    evidence: "The requested README explanation was delivered.",
  });
  assert.equal(store.get("chat-retained-request:second")?.status, "addressed");
  assert.equal(
    store.get("chat-retained-request:second")?.reason,
    "The requested README explanation was delivered.",
  );
  await assert.rejects(
    chat.requestToolCall("session", {
      action: "cancelled",
      workId: "first",
      revision: 1,
      evidence: "Investigate the slow Mac update",
    }),
    /concrete result or unfinished next step/,
  );
  assert.equal(store.get("chat-retained-request:first")?.status, "pending");
});

test("a failed worker follow-up survives turn completion until its exact worker accepts it", (t) => {
  const { store, chat } = fixture(t);
  const run = nativeRun("delivery-run", "thread", "running", { userMessageId: "delivery" });
  chat.receiveRun(run);
  chat.receiveMessage(
    nativeMessage("delivery", {
      role: "user",
      createdBy: "user",
      creationSource: "web",
      runId: run.id,
      text: "Change the keyboard; defer tests",
    }),
  );
  chat.receiveRun(run);
  const session = chat.requireSession();
  const original = store.get("chat-retained-request:delivery")!;
  store.set("chat-request-focus:delivery", { workId: "delivery", revision: original.revision });
  retainWorkerDelivery(store, session, "delivery", run.id, "worker");
  assert.equal(
    store.get("chat-request-focus:delivery")?.revision,
    store.get("chat-retained-request:delivery")?.revision,
  );
  const retainedRevision = store.get("chat-retained-request:delivery")!.revision;
  retainWorkerDelivery(store, session, "delivery", run.id, "worker");
  assert.equal(store.get("chat-retained-request:delivery")!.revision, retainedRevision);
  settleRequests(store, session, run.id, "completed");
  settleFinishedTaskRequests(store);
  const row = store.get("chat-retained-request:delivery")!;
  assert.equal(row.status, "pending");
  assert.deepEqual(row.pendingWorkerDelivery, { threadId: "worker" });
  acceptWorkerDelivery(store, "delivery", "unrelated-worker");
  assert.ok(store.get("chat-retained-request:delivery")?.pendingWorkerDelivery);
  acceptWorkerDelivery(store, "delivery", "worker");
  assert.equal(store.get("chat-retained-request:delivery")?.pendingWorkerDelivery, undefined);
});

test("a genuine follow-up receives a blocked-owner recovery step without reopening it", async (t) => {
  const { store, chat, start, message } = fixture(t);
  start();
  await chat.requestToolCall("session", { action: "blocked", reason: "Waiting for sign-in." });
  chat.receiveMessage(message("signed-in", "I signed in, check the account."));
  const row = store.get("chat-retained-request:first")!;
  const recovery = (await chat.requestToolCall("session", {
    action: "focus",
    workId: "first",
    revision: row.revision,
  })) as { focused: boolean; nextAction: string };
  assert.equal(recovery.focused, false);
  assert.equal(recovery.nextAction, "resume");
  assert.equal(store.get("chat-retained-request:first")!.status, "blocked");
  assert.equal(store.get("chat-request-focus:signed-in"), null);
  await chat.requestToolCall("session", {
    action: "resume",
    workId: "first",
    revision: row.revision,
    reason: "Verify the signed-in account.",
    evidence: "I signed in",
  });
  const next = store.get("chat-retained-request:first")!;
  await chat.requestToolCall("session", {
    action: "focus",
    workId: "first",
    revision: next.revision,
  });
  assert.equal(store.get("chat-request-focus:signed-in")?.workId, "first");
});

test("a subagent finishing after its parent turn settles saved activity without starting new activity", (t) => {
  const { store, chat, start, finish } = fixture(t);
  start();
  const subagent = (status: string) =>
    ({
      id: "turn-item:child",
      type: "subagent",
      threadId: "thread",
      runId: "run",
      subagentId: "child",
      status,
      startedAt: "2026-10-22T01:00:01Z",
      updatedAt: new Date().toISOString(),
    }) as never;
  chat.receiveActivity(subagent("running"), 1);
  const saved = () => JSON.parse(chat.work("first").activity);
  assert.deepEqual(
    saved().map((entry: any) => [entry.itemId, entry.title, entry.status]),
    [["turn-item:child", "Subagent working", "running"]],
  );
  finish();
  assert.equal(chat.requireSession().activeRunId ?? null, null);
  const events = store.db.prepare("SELECT count(*) AS n FROM coordinator_events").get() as {
    n: number;
  };
  chat.receiveActivity(subagent("completed"), 2);
  assert.deepEqual(
    saved().map((entry: any) => [entry.itemId, entry.status, entry.createdAt]),
    [["turn-item:child", "completed", "2026-10-22T01:00:01Z"]],
  );
  // A replayed older update never reopens the ended item.
  chat.receiveActivity(subagent("running"), 3);
  assert.equal(saved()[0].status, "completed");
  // A late item the request never showed is not invented as activity.
  chat.receiveActivity({ ...(subagent("running") as object), id: "turn-item:other" } as never, 4);
  assert.equal(saved().length, 1);
  assert.equal(
    (store.db.prepare("SELECT count(*) AS n FROM coordinator_events").get() as { n: number }).n,
    events.n,
  );
});

test("a user acceptance settled after its turn releases the request's awaiting review status", (t) => {
  const { store, chat, start, finish } = fixture(t);
  start();
  store.set("chat-retained-request:first", {
    ...store.get("chat-retained-request:first")!,
    retained: true,
    retention: "task",
    reason: "Waiting for the user's confirmation.",
  });
  finish();
  assert.equal(chat.work("first").status, "awaiting_request_review");
  store.set("task-user-acceptance:first", {
    taskId: "first",
    scopeBasis: taskAcceptanceScope(store, "first"),
    source: "host-user",
    sourceWorkId: null,
    runId: null,
    evidence: "It works",
    reason: "User confirmed the outcome",
    recordedAt: new Date().toISOString(),
  });
  settleRequests(store, chat.requireSession(), "run", "completed");
  assert.equal(store.get("chat-retained-request:first")?.status, "addressed");
  assert.equal(chat.work("first").status, "completed");
});

test("queued requests beyond the first review batch get their own follow-up without another user message", async (t) => {
  const { store, chat, message, overlap, finish } = fixture(t);
  overlap();
  for (const id of ["third", "fourth", "fifth"]) {
    chat.receiveMessage(message(id, "Check this separate result"));
    store.set(`chat-retained-request:${id}`, {
      ...store.get(`chat-retained-request:${id}`)!,
      retained: true,
      retention: "explicit",
      reason: "An outstanding check",
      revision: 1,
    });
  }
  finish();
  const events: string[] = [];
  t.mock.method(chat, "dispatch", async (_work: unknown, notification: unknown) => {
    events.push(JSON.stringify(notification));
  });
  assert.equal(chat.recoverRequests(), true);
  await Promise.resolve();
  assert.equal(chat.recoverRequests(), true);
  await Promise.resolve();
  assert.equal(chat.recoverRequests(), false);
  assert.equal(events.length, 2);
  for (const id of ["first", "second", "third", "fourth", "fifth"])
    assert.ok(events.some((event) => event.includes(id)));
});

test("a delivered result settles blocked intake despite an obsolete worker send", async (t) => {
  const { store, chat, start, message } = fixture(t);
  start();
  retainWorkerDelivery(store, chat.requireSession(), "first", "run", "old-worker");
  await chat.requestToolCall("session", {
    action: "blocked",
    reason: "Waiting for the old worker.",
  });
  chat.receiveMessage(message("reconcile", "Reconcile the completed checks."));
  const revision = store.get("chat-retained-request:first")!.revision;
  const args = {
    action: "addressed",
    workId: "first",
    revision,
    reason: "Tot performed the requested check directly.",
    evidence: "The signed-in Overview opened.",
  };
  await assert.rejects(chat.requestToolCall("session", args), /quoting the final reply/);
  const saved = store.all("work", "id=?", "first")[0]!;
  store.put("messages", {
    id: "delivered",
    work_id: "first",
    project_id: saved.project_id,
    role: "assistant",
    text: args.evidence,
    created_at: saved.created_at,
  });
  const source = {
    sessionId: "session",
    environmentId: "tot",
    threadId: "thread",
    runId: "run",
    streaming: false,
  };
  store.set("message-source:delivered", { ...source, sessionId: "unrelated" });
  await assert.rejects(chat.requestToolCall("session", args), /quoting the final reply/);
  store.set("message-source:delivered", source);
  assert.equal(
    originalRequestReply(store, chat.requireSession(), store.get("chat-retained-request:first")!),
    args.evidence,
  );
  await chat.requestToolCall("session", args);
  const resolved = store.get("chat-retained-request:first")!;
  assert.equal(resolved.deliveryMessageId, "delivered");
  assert.equal(resolved.status, "addressed");
  assert.equal(resolved.pendingWorkerDelivery, undefined);
});

test("an unchanged unfinished-request check is not dispatched again, so Tot does not flash working", async (t) => {
  const { store, chat, session, overlap, finish } = fixture(t);
  overlap();
  finish();
  const sent: unknown[] = [];
  t.mock.method(chat, "dispatch", async (work: unknown) => {
    sent.push(work);
  });
  assert.equal(chat.recoverRequests(), true);
  await Promise.resolve();
  assert.equal(sent.length, 1);
  // The check changed nothing; a later trigger over the same requests stays quiet.
  const again = (runId: string) =>
    store.set(`chat-request-review:session:${runId}`, {
      sessionId: session.id,
      epoch: session.epoch,
      runId,
      workIds: ["first", "second"],
      phase: "pending",
    });
  again("repeat");
  assert.equal(chat.recoverRequests(), false);
  assert.equal(sent.length, 1);
  assert.equal(store.get("chat-request-review:session:repeat")?.phase, "sent");
  // A real change to a request re-arms the check.
  const row = store.get("chat-retained-request:first")!;
  store.set("chat-retained-request:first", {
    ...row,
    revision: row.revision + 1,
    reason: "A new result arrived.",
  });
  again("changed");
  assert.equal(chat.recoverRequests(), true);
  await Promise.resolve();
  assert.equal(sent.length, 2);
});
