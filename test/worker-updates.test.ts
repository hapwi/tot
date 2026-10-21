import { nativeThread, nativeRun, nativeProjection } from "./fixtures/native-projection.ts";
import type { T3ToolName } from "../src/shared/t3-contracts.ts";
import { T3 } from "../src/t3.ts";
import { isRecord } from "../src/shared/json.ts";
import type { WorkRow } from "../src/shared/records.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import type { WorkerEvent, WorkerUpdate } from "../src/shared/worker-events.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Store } from "../src/store.ts";
import { WorkerStream } from "../src/provider/worker-stream.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { PendingInputs } from "../src/pending-input.ts";
import { prepareTaskReport } from "../src/task-reports.ts";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-worker-updates-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const work = {
    id: "owner",
    project_id: "project",
    coordinator_id: "tot-t3:chat",
    request: "Prepare the README locally",
    prompt: "",
    status: "waiting_for_workers",
    thread_id: "main",
    run_id: "original-tot-run",
    activity: "[]",
    created_at: "2026-10-19T00:00:00Z",
    updated_at: "2026-10-19T00:00:00Z",
  };
  store.put("work", work);
  store.set("work-source:owner", {
    backend: "tot-t3",
    sessionId: "chat",
    epoch: "epoch",
    environmentId: "tot",
  });
  store.set("work-worker-environment:owner", "regular");
  store.set("workers:owner", [
    {
      environmentId: "regular",
      threadId: "worker",
      runId: "run1",
      projectId: "project",
      status: "running",
    },
  ]);
  store.set("worker-stream-auth", { environmentId: "regular", expiresAt: Date.now() + 60000 });
  const session: ChatProviderSession = {
    backend: "tot-t3",
    projectId: "project",
    selection: {
      providerId: "codex",
      modelId: "test-model",
      providerTitle: "Codex",
      modelTitle: "Test model",
    },
    createdAt: "2026-10-19T00:00:00Z",
    updatedAt: "2026-10-19T00:00:00Z",
    id: "chat",
    epoch: "epoch",
    state: "idle",
    environmentId: "tot",
    threadId: "main",
  };
  let status = "running",
    runId = "run1",
    requestIds: string[] = [],
    lost = false;
  const calls: { name: string; input: Record<string, unknown> }[] = [],
    deliveries: { control: WorkRow; events: (WorkerEvent & { update: WorkerUpdate })[] }[] = [];
  const questions = [
    {
      id: "q",
      header: "Scope",
      question: "Use the already authorized documentation-only scope?",
      options: [{ label: "Yes" }],
      allowCustomAnswer: false,
    },
  ];
  store.set("connection", { environmentId: "regular", endpoint: "http://127.0.0.1:3773" });
  store.set("discovery", { projects: [{ id: "project", title: "Tot" }] });
  const worker = new T3(store);
  t.mock.method(worker, "call", async (name: string, input: Record<string, unknown>) => {
    calls.push({ name, input });
    if (name === "t3_thread_read")
      return {
        thread: {
          threadId: "worker",
          projectId: "project",
          title: "README",
          latestRunId: runId,
          pendingRequestCount: requestIds.length,
          itemCount: 10,
        },
        recentRuns: [{ runId, status }],
        items: [],
      };
    if (name === "t3_pending_request_list") return { requestIds };
    if (name === "t3_pending_request_read") return { requestId: input.requestId, questions };
    if (name === "t3_pending_request_respond") {
      requestIds = [];
      return { sequence: 45 };
    }
    throw Error(name);
  });
  const chat = new T3ChatCoordinator(store, worker, directory, "http://127.0.0.1:4317", () => {});
  t.after(() => chat.close());
  t.mock.method(chat, "session", () => session);
  t.mock.method(chat, "active", () => true);
  t.mock.method(chat, "pending", () => []);
  t.mock.method(chat, "canRetryReport", async () => true);
  t.mock.method(
    chat,
    "dispatch",
    async (control: WorkRow, events: (WorkerEvent & { update: WorkerUpdate })[]) => {
      deliveries.push({ control, events });
      const id = `worker:${hash(events)}`;
      store.set(`provider-input:${id}`, {
        id,
        phase: lost ? "uncertain" : "accepted",
        workId: control.id,
      });
      if (lost) throw Error("Acknowledgement lost");
    },
  );
  const pending = new PendingInputs(store, worker),
    stream = new WorkerStream(store, worker, chat, () => {});
  stream.pendingInputs = pending;
  const target = {
    key: hash(["regular", "worker"]),
    environmentId: "regular",
    threadId: "worker",
    projectId: "project",
    runs: [],
  };
  const receive = async (next: string, sequence: number) => {
    status = next;
    stream.receive(target, {
      kind: "event",
      sequence,
      event: { type: "run.updated", payload: { id: runId, threadId: "worker", status } },
    });
    await stream.wake();
  };
  const forceRetryDue = () => {
    for (const row of store.db
      .prepare(
        "SELECT key,value FROM settings WHERE key GLOB 'worker-wake:*' AND json_extract(value,'$.phase')='pending'",
      )
      .all()) {
      const wake = JSON.parse(String(row.value));
      store.set(String(row.key), { ...wake, nextAttemptAt: "2000-01-01T00:00:00Z" });
    }
  };
  return {
    session,
    forceRetryDue,
    directory,
    store,
    chat,
    stream,
    worker,
    pending,
    deliveries,
    calls,
    receive,
    setStatus: (value: string) => {
      status = value;
    },
    setRun: (value: string) => {
      runId = value;
    },
    question: () => {
      requestIds = ["question"];
    },
    lose: () => {
      lost = true;
    },
  };
}

test("waiting to completed and duplicate events report one terminal run, using separate internal control and durable evidence", async (t) => {
  const f = fixture(t);
  await f.receive("waiting", 1);
  assert.equal(f.deliveries.length, 0);
  await f.receive("completed", 2);
  assert.equal(f.deliveries.length, 1);
  assert.equal(f.deliveries[0].events[0].update.kind, "completed");
  assert.equal(f.store.get(`work-kind:${f.deliveries[0].control.id}`), "provider-control");
  assert.equal(f.store.get(`work-source:${f.deliveries[0].control.id}`)!.assignmentWorkId, "owner");
  assert.equal(f.chat.work("owner").run_id, "original-tot-run");
  const control = f.deliveries[0].control;
  Object.assign(f.session, { activeRunId: "monitor-run", state: "running" });
  f.chat.synchronized = true;
  f.store.set(`work-source:${control.id}`, {
    ...f.store.get(`work-source:${control.id}`),
    runId: "monitor-run",
  });
  const authority = { workId: "owner", sourceWorkId: control.id, coordinatorRunId: "monitor-run" };
  f.chat.source(authority).assertCurrent();
  const proof = f.store.get(`worker-control:${control.id}`);
  f.store.set(`worker-control:${control.id}`, { ...proof, environmentId: "unrelated" });
  assert.throws(() => f.chat.source(authority), /ownership transfer/);
  f.store.set(`worker-control:${control.id}`, proof);
  Object.assign(f.session, { activeRunId: null, state: "idle" });
  assert.equal(f.store.all("messages").length, 0);
  // A second sequence for the same real terminal state survives in audit but
  // cannot create another coordinator input, including after a process restart.
  f.store.set("worker-wake:duplicate", {
    key: "worker-wake:duplicate",
    environmentId: "regular",
    threadId: "worker",
    runId: "run1",
    workId: "owner",
    sequence: 3,
    status: "completed",
    observedAt: new Date().toISOString(),
    phase: "pending",
  });
  for (const row of f.store.db
    .prepare(
      "SELECT key,value FROM settings WHERE key GLOB 'worker-wake:*' AND json_extract(value,'$.phase')='pending'",
    )
    .all()) {
    const wake = JSON.parse(String(row.value));
    f.store.set(String(row.key), { ...wake, nextAttemptAt: "2000-01-01T00:00:00Z" });
  }
  const restarted = new WorkerStream(f.store, f.worker, f.chat, () => {});
  await restarted.wake();
  assert.equal(f.deliveries.length, 1);
  assert.equal(f.store.get("worker-wake:duplicate")!.phase, "coalesced");
  f.store.set("workers:owner", [
    {
      environmentId: "regular",
      threadId: "worker",
      runId: "run2",
      projectId: "project",
      status: "running",
    },
  ]);
  f.setRun("run2");
  await f.receive("failed", 4);
  assert.equal(f.deliveries.length, 2);
  assert.equal(f.deliveries[1].events[0].update.kind, "failed");
});

async function completedControl(t: test.TestContext) {
  const f = fixture(t);
  await f.receive("completed", 1);
  const control = f.deliveries[0].control;
  Object.assign(f.session, {
    activeInputId: "notification",
    activeRunId: "monitor-run",
    state: "running",
  });
  f.chat.synchronized = true;
  f.store.set("provider-input:notification", { workId: control.id, assignmentWorkId: "owner" });
  f.chat.update(control.id, { run_id: "monitor-run" });
  f.store.set(`work-source:${control.id}`, {
    ...f.store.get(`work-source:${control.id}`),
    runId: "monitor-run",
  });
  f.store.set("discovery", { projects: [{ id: "project", title: "Tot" }] });
  await f.chat.tool("chat", "tot_outcome", {
    status: "completed",
    evidence: "Inspected the accepted terminal shipment result.",
  });
  return { ...f, control };
}

const shipment = {
  workId: "owner",
  projectId: "project",
  threadId: "worker",
  runId: "run1",
  itemId: "shipment",
  repository: "hapwi/tot",
  commit: "a".repeat(40),
  version: "0.4.0-alpha.1",
  summary: "Shipped Tot alpha.",
  changes: ["Shipped the accepted work."],
  checks: ["Verified delivery."],
};

test("completion retains exact work inspection and shipment verification in the assessing control run", async (t) => {
  const f = await completedControl(t);
  assert.equal(f.chat.work("owner").status, "completed");
  await assert.rejects(
    f.chat.tool("chat", "tot_record_shipment", shipment),
    /complete terminal release receipt/,
  );
  assert.deepEqual(f.calls.at(-1), {
    name: "t3_thread_read",
    input: { threadId: "worker", itemId: "shipment", runLimit: 50, maxCharsPerItem: 12000 },
  });
  const context = await f.chat.tool("chat", "tot_context", { kind: "work", workId: "owner" });
  assert.ok(context && "status" in context);
  assert.equal(context.status, "completed");
  assert.equal(f.store.get("release-events", [])!.length, 0);
});

test("completion does not grant historical reads, mutations or another control authority", async (t) => {
  for (const kind of [
    "missing-assessment",
    "other-assessor",
    "other-outcome",
    "changed-binding",
    "stopped",
    "stopped-worker",
    "other-worker-environment",
    "new-run",
    "cancelled",
  ])
    await t.test(kind, async (t) => {
      const f = await completedControl(t);
      if (kind === "missing-assessment") f.store.set("assessment-source:owner", null);
      if (kind === "other-assessor")
        f.store.set("assessment-source:owner", {
          ...f.store.get("assessment-source:owner"),
          workId: "another-control",
        });
      if (kind === "other-outcome")
        f.store.set("provider-outcome:owner", {
          ...f.store.get("provider-outcome:owner"),
          source: {},
        });
      if (kind === "changed-binding")
        f.store.set(`work-source:${f.control.id}`, {
          ...f.store.get(`work-source:${f.control.id}`),
          messageId: "different",
        });
      if (kind === "stopped") f.store.set("stop:owner", true);
      if (kind === "stopped-worker") f.store.set("stopped-run:run1", true);
      if (kind === "other-worker-environment")
        f.store.set(`worker-control:${f.control.id}`, {
          ...f.store.get(`worker-control:${f.control.id}`),
          environmentId: "other",
        });
      if (kind === "new-run") f.session.activeRunId = "new-run";
      if (kind === "cancelled") f.chat.update("owner", { status: "cancelled" });
      await assert.rejects(
        f.chat.tool("chat", "tot_context", { kind: "work", workId: "owner" }),
        /ownership transfer|exact active/,
      );
      await assert.rejects(
        f.chat.tool("chat", "tot_record_shipment", shipment),
        /ownership transfer|exact active/,
      );
    });
  const f = await completedControl(t);
  for (const [name, args] of [
    ["tot_progress", {}],
    ["tot_route", {}],
    ["tot_outcome", { status: "failed", evidence: "Changed" }],
    ["tot_context", { kind: "work", workId: "unrelated" }],
    ["tot_record_shipment", { ...shipment, workId: "unrelated" }],
  ] as const) {
    await assert.rejects(f.chat.tool("chat", name, args), /ownership transfer/);
  }
});

test("pending questions carry the actual native request and schema; routine answers and direct user answers use one native response", async (t) => {
  const f = fixture(t);
  f.question();
  await f.receive("waiting", 1);
  const update = f.deliveries[0].events[0].update;
  assert.equal(update.kind, "question");
  assert.ok(update.questions);
  assert.match(update.questions[0].questions[0].question, /documentation-only/);
  const [question] = f.pending.view();
  assert.ok(question.schemaHash);
  await f.pending.respond({
    key: question.key,
    schemaHash: question.schemaHash,
    answers: { q: "Yes" },
  });
  await f.pending.respond({
    key: question.key,
    schemaHash: question.schemaHash,
    answers: { q: "Yes" },
  });
  assert.equal(f.calls.filter((call) => call.name === "t3_pending_request_respond").length, 1);
  await f.receive("completed", 2);
  assert.equal(f.deliveries.length, 2);
});

test("uncertain wake acceptance is retained across recovery without redispatch", async (t) => {
  const f = fixture(t);
  f.lose();
  await f.receive("completed", 1);
  const row = f.store.db.prepare("SELECT value FROM settings WHERE key LIKE 'worker-wake:%'").get();
  assert.ok(row);
  assert.equal(JSON.parse(String(row.value)).phase, "uncertain");
  await new WorkerStream(f.store, f.worker, f.chat, () => {}).wake();
  assert.equal(f.deliveries.length, 1);
});

test("a report is delivered only after its complete visible output is persisted, even with a newer user input", async (t) => {
  const f = await completedControl(t);
  const prepared = await f.chat.tool("chat", "tot_task_update", {
    kind: "result",
    status: "completed",
    summary: "The local README change is ready. No release was shipped.",
  });
  assert.ok(prepared && "text" in prepared && typeof prepared.text === "string");
  assert.equal(
    prepared.text,
    "**Done**\n\nThe local README change is ready. No release was shipped.\n\n- Not shipped",
  );
  const reportKey = f.deliveries[0].events[0].reportKey;
  assert.ok(reportKey);
  assert.equal(f.store.get(reportKey)!.phase, "prepared");
  f.chat.receiveMessage({
    id: "partial",
    threadId: "main",
    runId: "monitor-run",
    role: "assistant",
    text: prepared.text,
    streaming: true,
    createdAt: new Date().toISOString(),
  });
  assert.equal(f.store.get(reportKey)!.phase, "prepared");
  f.store.put("work", {
    ...f.chat.work(f.control.id),
    id: "new-message",
    request: "Now discuss Hapstack",
    created_at: "2099-01-01",
  });
  f.chat.receiveMessage({
    id: "visible",
    threadId: "main",
    runId: "monitor-run",
    role: "assistant",
    text: prepared.text,
    streaming: false,
    createdAt: new Date().toISOString(),
  });
  assert.equal(f.store.get(reportKey)!.phase, "delivered");
  assert.equal(f.store.get(reportKey)!.messageId, "tot-chat-message:tot:visible");
  assert.equal(
    f.store.all("messages", "id=?", "tot-chat-message:tot:visible")[0].text,
    prepared.text,
  );
});

test("accepted notifications without visible reports survive restart and retry only after known terminal input", async (t) => {
  const f = fixture(t);
  await f.receive("completed", 1);
  const event = f.deliveries[0].events[0],
    inputId = `worker:${hash([event])}`;
  for (const row of f.store.db
    .prepare(
      "SELECT key,value FROM settings WHERE key GLOB 'worker-wake:*' AND json_extract(value,'$.phase')='pending'",
    )
    .all()) {
    const wake = JSON.parse(String(row.value));
    f.store.set(String(row.key), { ...wake, nextAttemptAt: "2000-01-01T00:00:00Z" });
  }
  const restarted = new WorkerStream(f.store, f.worker, f.chat, () => {});
  await restarted.wake();
  assert.equal(f.deliveries.length, 1);
  f.store.set(`provider-input:${inputId}`, {
    ...f.store.get(`provider-input:${inputId}`),
    phase: "terminal",
    status: "completed",
  });
  await restarted.wake();
  f.forceRetryDue();
  await restarted.wake();
  assert.equal(f.deliveries.length, 2);
  assert.equal(f.deliveries[1].events[0].reportKey, event.reportKey!);
  assert.equal(f.deliveries[1].events[0].deliveryAttempt, 1);
  assert.equal(f.store.get(event.reportKey!)!.phase, "pending");
});

test("restart reconciles persisted visible output before retrying a report with a lost delivery acknowledgement", async (t) => {
  const f = await completedControl(t);
  const prepared = await f.chat.tool("chat", "tot_task_update", {
    kind: "result",
    status: "completed",
    summary: "The inspected local result is ready.",
  });
  assert.ok(prepared && "text" in prepared && typeof prepared.text === "string");
  const reportKey = f.deliveries[0].events[0].reportKey;
  assert.ok(reportKey);
  f.store.put("messages", {
    id: "saved-output",
    project_id: "project",
    role: "assistant",
    text: prepared.text,
    work_id: f.control.id,
    created_at: new Date().toISOString(),
  });
  f.store.set("message-source:saved-output", {
    sessionId: "chat",
    runId: "monitor-run",
    streaming: false,
  });
  const reopened = new Store(f.directory);
  t.after(() => reopened.close());
  const chat = new T3ChatCoordinator(
    reopened,
    f.worker,
    f.directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  t.after(() => chat.close());
  for (const method of ["session", "active", "pending", "canRetryReport", "dispatch"] as const)
    t.mock.method(chat, method, f.chat[method]);
  await new WorkerStream(reopened, f.worker, chat, () => {}).wake();
  assert.equal(reopened.get(reportKey)!.phase, "delivered");
  assert.equal(reopened.get(reportKey)!.messageId, "saved-output");
  assert.equal(f.deliveries.length, 1);
});

test("retrying a pending completed report grants delivery only and preserves stop and mutation guards", async (t) => {
  const f = await completedControl(t);
  const prepared = await f.chat.tool("chat", "tot_task_update", {
    kind: "result",
    status: "completed",
    summary: "Ready for review. No activation.",
  });
  assert.ok(prepared && "text" in prepared && typeof prepared.text === "string");
  const event = f.deliveries[0].events[0],
    inputId = `worker:${hash([event])}`;
  f.store.set(`provider-input:${inputId}`, {
    ...f.store.get(`provider-input:${inputId}`),
    phase: "terminal",
    status: "completed",
  });
  Object.assign(f.session, { activeRunId: null, activeInputId: null, state: "idle" });
  const retryStream = new WorkerStream(f.store, f.worker, f.chat, () => {});
  await retryStream.wake();
  f.forceRetryDue();
  await retryStream.wake();
  const retry = f.deliveries[1],
    nextInputId = `worker:${hash(retry.events)}`;
  assert.equal(retry.events[0].reportOnly, true);
  f.chat.update(retry.control.id, { run_id: "retry-run" });
  f.store.set(`work-source:${retry.control.id}`, {
    ...f.store.get(`work-source:${retry.control.id}`),
    runId: "retry-run",
  });
  Object.assign(f.session, {
    activeRunId: "retry-run",
    activeInputId: nextInputId,
    state: "running",
  });
  const retried = await f.chat.tool("chat", "tot_task_update", {});
  assert.ok(retried && "text" in retried);
  assert.equal(retried.text, prepared.text);
  for (const [name, args] of [
    ["tot_outcome", { status: "failed", evidence: "Change history" }],
    ["tot_route", {}],
    ["tot_progress", {}],
    ["tot_context", { kind: "work", workId: "owner" }],
  ] as const) {
    await assert.rejects(f.chat.tool("chat", name, args), /delivery only/);
  }
  f.store.set("stopped-run:run1", true);
  await assert.rejects(f.chat.tool("chat", "tot_task_update", {}), /exact accepted worker/);
  assert.equal(f.store.get(event.reportKey!)!.phase, "prepared");
});

test("a pending native question outlives an assessed completed owner and cannot be silently dismissed", async (t) => {
  const f = fixture(t);
  f.question();
  f.chat.update("owner", { status: "completed" });
  f.store.set("provider-outcome:owner", { status: "completed" });
  await f.pending.refresh();
  await f.stream.wake();
  assert.equal(f.deliveries[0].events[0].update.kind, "question");
  const control = f.deliveries[0].control,
    inputId = `worker:${hash(f.deliveries[0].events)}`;
  f.chat.update(control.id, { run_id: "question-run" });
  f.store.set(`work-source:${control.id}`, {
    ...f.store.get(`work-source:${control.id}`),
    runId: "question-run",
  });
  f.chat.synchronized = true;
  Object.assign(f.session, {
    activeRunId: "question-run",
    activeInputId: inputId,
    state: "running",
  });
  await assert.rejects(
    f.chat.tool("chat", "tot_task_update", { kind: "no-change" }),
    /must remain pending/,
  );
  const prepared = await f.chat.tool("chat", "tot_task_update", {
    kind: "input",
    status: "needs-input",
    summary: "Use the already authorized documentation-only scope?",
  });
  assert.ok(prepared && "text" in prepared && typeof prepared.text === "string");
  assert.equal(
    prepared.text,
    "**Needs your input**\n\nUse the already authorized documentation-only scope?",
  );
});

test("canonical terminal projection recovers a delayed visible reply before dispatching another report", async (t) => {
  const f = await completedControl(t);
  const prepared = await f.chat.tool("chat", "tot_task_update", {
    kind: "result",
    status: "completed",
    summary: "The exact result is ready.",
  });
  assert.ok(prepared && "text" in prepared && typeof prepared.text === "string");
  const event = f.deliveries[0].events[0],
    inputId = `worker:${hash([event])}`;
  f.store.set(`provider-input:${inputId}`, {
    ...f.store.get(`provider-input:${inputId}`),
    sessionId: "chat",
    runId: "monitor-run",
    messageId: "event-message",
    phase: "terminal",
    status: "completed",
  });
  Object.assign(f.session, { activeRunId: null, activeInputId: null, state: "idle" });
  f.chat.canRetryReport = T3ChatCoordinator.prototype.canRetryReport;
  t.mock.method(f.chat.rpc, "request", async () => ({
    thread: { id: "main" },
    runs: [{ id: "monitor-run", userMessageId: "event-message", status: "completed" }],
    messages: [
      {
        id: "delayed",
        threadId: "main",
        runId: "monitor-run",
        role: "assistant",
        text: prepared.text,
        streaming: false,
        createdAt: new Date().toISOString(),
      },
    ],
  }));
  await new WorkerStream(f.store, f.worker, f.chat, () => {}).wake();
  assert.equal(f.store.get(event.reportKey!)!.messageId, "tot-chat-message:tot:delayed");
  assert.equal(f.deliveries.length, 1);
});

test("a new accepted input during preparation keeps its active identity and prevents a competing send", async (t) => {
  const f = fixture(t);
  f.chat.synchronized = true;
  t.mock.method(f.chat, "refreshInstructions", async () => {
    Object.assign(f.session, {
      state: "running",
      activeInputId: "new-user-input",
      activeRunId: "new-user-run",
    });
  });
  let sent = 0;
  t.mock.method(f.chat, "command", async () => {
    sent++;
    return { sequence: 1 };
  });
  await assert.rejects(
    f.chat.send(f.session, f.chat.work("owner"), null),
    (error) =>
      isRecord(error) &&
      error.nonAccepted === true &&
      typeof error.message === "string" &&
      /became busy/.test(error.message),
  );
  assert.equal(f.session.activeInputId, "new-user-input");
  assert.equal(f.session.activeRunId, "new-user-run");
  assert.equal(sent, 0);
  assert.equal(f.store.get("provider-input:owner"), null);
});

test("interleaved projects wait for the conversation and retain distinct request reports after restart", async (t) => {
  const f = fixture(t);
  f.store.set("connection", { environmentId: "regular", endpoint: "https://workers.example/mcp" });
  f.store.set("discovery", {
    projects: [
      { id: "project", title: "Tot" },
      { id: "other", title: "Other app" },
    ],
  });
  f.store.put("work", {
    ...f.chat.work("owner"),
    id: "other-owner",
    project_id: "other",
    request: "Fix login",
    run_id: "other-tot-run",
  });
  f.store.set("work-source:other-owner", {
    ...f.store.get("work-source:owner"),
    messageId: "login-request",
  });
  f.store.set("work-worker-environment:other-owner", "regular");
  f.store.set("workers:other-owner", [
    {
      environmentId: "regular",
      threadId: "login-worker",
      runId: "login-run",
      projectId: "other",
      status: "running",
    },
  ]);
  const call = f.worker.call;
  t.mock.method(f.worker, "call", async (name: T3ToolName, input: { threadId: string }) =>
    input.threadId === "login-worker"
      ? {
          thread: { threadId: "login-worker", projectId: "other" },
          recentRuns: [{ runId: "login-run", status: "failed" }],
        }
      : call(name, input),
  );
  Object.assign(f.session, { state: "running", activeRunId: "unrelated-conversation" });
  await f.receive("completed", 1);
  f.stream.receive(
    {
      runs: [],
      key: hash(["regular", "login-worker"]),
      environmentId: "regular",
      threadId: "login-worker",
      projectId: "other",
    },
    {
      kind: "event",
      sequence: 1,
      event: {
        type: "run.updated",
        payload: { id: "login-run", threadId: "login-worker", status: "failed" },
      },
    },
  );
  await f.stream.wake();
  assert.equal(f.deliveries.length, 0);
  Object.assign(f.session, { state: "idle", activeRunId: null });
  const reopened = new Store(f.directory);
  t.after(() => reopened.close());
  const chat = new T3ChatCoordinator(
    reopened,
    f.worker,
    f.directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  t.after(() => chat.close());
  for (const method of ["session", "active", "pending", "canRetryReport", "dispatch"] as const)
    t.mock.method(chat, method, f.chat[method]);
  const restarted = new WorkerStream(reopened, f.worker, chat, () => {});
  await restarted.wake();
  await restarted.wake();
  assert.deepEqual(
    f.deliveries.map((delivery) => [delivery.events[0].workId, delivery.events[0].update.kind]),
    [
      ["owner", "completed"],
      ["other-owner", "failed"],
    ],
  );
  const control = f.deliveries[1].control;
  chat.update(control.id, { run_id: "login-report-run" });
  const prepared = prepareTaskReport(reopened, chat.work(control.id), {
    kind: "result",
    status: "failed",
    summary: "Login verification failed.",
  });
  assert.equal(prepared.text, "**Failed**\n\nLogin verification failed.");
  chat.receiveMessage({
    id: "login-report",
    threadId: "main",
    runId: "login-report-run",
    role: "assistant",
    text: prepared.text,
    streaming: false,
    createdAt: new Date().toISOString(),
  });
  assert.equal(reopened.get("message-reply:tot-chat-message:tot:login-report"), "login-request");
  assert.equal(
    reopened.get("message-report:tot-chat-message:tot:login-report")!.projectId,
    "other",
  );
  assert.deepEqual(reopened.get("message-report:tot-chat-message:tot:login-report")!.worker, {
    environmentId: "regular",
    threadId: "login-worker",
    runId: "login-run",
  });
  assert.equal(chat.work("owner").run_id, "original-tot-run");
});

test("a terminal worker question does not consume its completion report", async (t) => {
  const f = fixture(t);
  f.question();
  await f.receive("completed", 1);
  assert.equal(f.deliveries[0].events[0].update.kind, "question");
  await f.stream.wake();
  assert.equal(f.deliveries.length, 1);
  const [question] = f.pending.view();
  assert.ok(question.schemaHash);
  await f.pending.respond({
    key: question.key,
    schemaHash: question.schemaHash,
    answers: { q: "Yes" },
  });
  await new WorkerStream(f.store, f.worker, f.chat, () => {}).wake();
  assert.deepEqual(
    f.deliveries.map((delivery) => delivery.events[0].update.kind),
    ["question", "completed"],
  );
  await f.stream.wake();
  assert.equal(f.deliveries.length, 2);
});

test("native replies stay with the run input when a later steering request shares that run", (t) => {
  const f = fixture(t);
  f.store.put("work", {
    ...f.chat.work("owner"),
    id: "steering",
    request: "Now discuss a different project",
    created_at: "2026-10-19T00:01:00Z",
  });
  f.store.set("work-source:steering", f.store.get("work-source:owner"));
  f.store.set("chat-run:chat:original-tot-run", { userMessageId: "original-message" });
  f.store.set("chat-message-work:chat:original-message", "owner");
  f.chat.receiveMessage({
    id: "canonical-reply",
    threadId: "main",
    runId: "original-tot-run",
    role: "assistant",
    text: "The README result is ready.",
    streaming: false,
    createdAt: "2026-10-19T00:02:00Z",
  });
  assert.equal(
    f.store.all("messages", "id=?", "tot-chat-message:tot:canonical-reply")[0].work_id,
    "owner",
  );
  assert.equal(f.chat.work("owner").result, "The README result is ready.");
  assert.equal(f.chat.work("steering").result, null);
});

test("a report snapshots remaining scope and held order without changing gates on retry", async (t) => {
  const f = await completedControl(t);
  f.store.set("goal:owner", {
    version: 1,
    title: "README correction",
    done: [{ text: "Corrected setup" }],
    next: ["Physical phone testing"],
    parts: [{ label: "Phone acceptance", state: "local-review" }],
  });
  f.store.set("ordered-work", {
    version: 7,
    items: [
      { id: "readme", workId: "owner" },
      { id: "native", title: "Mac app", gate: "deferred" },
      { id: "dev", title: "Isolated dev", gate: "stopped" },
    ],
  });
  const prepared = await f.chat.tool("chat", "tot_task_update", {
    kind: "result",
    status: "completed",
    summary: "The code is ready for testing.",
  });
  assert.ok(prepared && "text" in prepared && typeof prepared.text === "string");
  assert.equal(
    prepared.text,
    "**Done**\n> You asked: “Prepare the README locally”\n\nThe code is ready for testing.\n\n- Still open: Physical phone testing; Phone acceptance (ready for review)\n- Up next: Mac app (on hold); Isolated dev (stopped)\n- Not shipped",
  );
  const retry = await f.chat.tool("chat", "tot_task_update", {
    kind: "result",
    status: "completed",
    summary: "Different words must not create a second report.",
  });
  assert.ok(retry && "text" in retry && typeof retry.text === "string");
  assert.equal(retry.text, prepared.text);
  assert.deepEqual(
    f.store.get("ordered-work")!.items.map((item) => item.gate),
    [undefined, "deferred", "stopped"],
  );
});

test("reports stay request-scoped while a legacy pending report keeps its delivery identity", async (t) => {
  const f = fixture(t);
  await f.receive("completed", 1);
  const event = f.deliveries[0].events[0];
  const legacyKey = `worker-report:${hash(["regular", "worker", "run1", "completed", "completed"])}`;
  f.store.set(legacyKey, f.store.get(event.reportKey!));
  f.store.db.prepare("DELETE FROM settings WHERE key=?").run(event.reportKey!);
  const wake = (key: string, workId: string) =>
    f.store.set(key, {
      key,
      workId,
      environmentId: "regular",
      threadId: "worker",
      runId: "run1",
      status: "completed",
      phase: "pending",
    });
  wake("worker-wake:old-owner", "owner");
  await f.stream.wake();
  assert.equal(f.deliveries.length, 1);
  assert.equal(f.store.get("worker-wake:old-owner")!.reportKey, legacyKey);
  f.store.put("work", {
    ...f.chat.work("owner"),
    id: "correction",
    request: "Correct the README example",
  });
  f.store.set("work-source:correction", f.store.get("work-source:owner"));
  f.store.set("workers:correction", f.store.get("workers:owner"));
  f.store.set("work-worker-environment:correction", "regular");
  wake("worker-wake:correction", "correction");
  await f.stream.wake();
  assert.equal(f.deliveries.length, 2);
  assert.equal(f.deliveries[1].events[0].workId, "correction");
  assert.notEqual(f.deliveries[1].events[0].reportKey, legacyKey);
});

test("oversized worker snapshots recover completion through bounded reads without moving the stream cursor", async (t) => {
  const f = fixture(t);
  const targetKey = hash(["regular", "worker"]);
  f.store.set(`worker-stream-bounded:${targetKey}`, {
    reason: "Worker frame exceeds bound (5125205 bytes).",
  });
  f.store.set(`worker-stream-cursor:${targetKey}`, 42);
  f.setStatus("completed");
  for (const row of f.store.db
    .prepare(
      "SELECT key,value FROM settings WHERE key GLOB 'worker-wake:*' AND json_extract(value,'$.phase')='pending'",
    )
    .all()) {
    const wake = JSON.parse(String(row.value));
    f.store.set(String(row.key), { ...wake, nextAttemptAt: "2000-01-01T00:00:00Z" });
  }
  const restarted = new WorkerStream(f.store, f.worker, f.chat, () => {});
  await restarted.recover();
  assert.equal(f.deliveries[0].events[0].update.kind, "completed");
  assert.deepEqual(f.calls[0], {
    name: "t3_thread_read",
    input: { threadId: "worker", view: "activity", limit: 1, maxCharsPerItem: 1, runLimit: 50 },
  });
  assert.equal(f.store.get("worker-stream-state")!.phase, "bounded-polling");
  assert.equal(f.store.get(`worker-stream-cursor:${targetKey}`), 42);
  await restarted.recover();
  await restarted.wake();
  assert.equal(f.deliveries.length, 1);
  assert.equal(f.chat.work("owner").run_id, "original-tot-run");
});

test("a terminal snapshot keeps its completion wake when later historical runs follow it", async (t) => {
  const f = fixture(t);
  f.setStatus("completed");
  const target = {
    runs: [],
    key: hash(["regular", "worker"]),
    environmentId: "regular",
    threadId: "worker",
    projectId: "project",
  };
  f.stream.receive(target, {
    kind: "snapshot",
    snapshotSequence: 25,
    projection: nativeProjection({
      thread: nativeThread("worker", { projectId: "project" }),
      runs: [
        nativeRun("run1", "worker", "completed"),
        nativeRun("historical", "worker", "completed"),
      ],
    }),
  });
  await f.stream.wake();
  assert.equal(f.deliveries[0].events[0].update.kind, "completed");
  assert.equal(f.store.get(`worker-stream-cursor:${target.key}`), 25);
  assert.equal(f.store.get("workers:owner")![0].status, "completed");
});

test("a visible report reads as a short reply to the original request and keeps exact ids internal", async (t) => {
  const f = await completedControl(t);
  f.chat.update("owner", {
    request:
      "Also, I feel like we need to make you handle projects better, cause like I’m following up a lot asking whether things got done ![image.png](t3-context://v1/image/image_1)",
  });
  f.store.set(
    "workers:owner",
    f.store
      .get("workers:owner")!
      .map((worker) => ({ ...worker, title: "Tot: Request-linked project updates" })),
  );
  const prepared = await f.chat.tool("chat", "tot_task_update", {
    kind: "review",
    status: "local-review",
    summary: "Project tracking is ready to try.",
  });
  assert.ok(prepared && "text" in prepared && typeof prepared.text === "string");
  assert.equal(
    prepared.text,
    "**Review ready**\n> You asked: “Also, I feel like we need to make you handle projects better, cause like I’m following up a lot asking…”\n\nProject tracking is ready to try.\n\n- Not shipped",
  );
  const report = f.store.get(f.deliveries[0].events[0].reportKey!);
  assert.ok(report?.context);
  assert.deepEqual(
    [report.context.workId, report.context.worker.threadId, report.context.worker.runId],
    ["owner", "worker", "run1"],
  );
});

test("verified budget failure schedules a durable same-owner wake while manual holds never arm one", async (t) => {
  const f = fixture(t);
  const resetAt = new Date(Date.now() - 1000).toISOString();
  t.mock.method(f.stream, "threadControls", async () => ({
    thread: { id: "worker", latestRunId: "run1", providerInstanceId: "codex" },
    turnItems: [{ runId: "run1", type: "error", failure: { class: "usage_limit", resetAt } }],
  }));
  const call = f.worker.call;
  t.mock.method(f.worker, "call", async (name: T3ToolName, args: Record<string, unknown>) =>
    name === "t3_queue_list" ? { items: [], nextCursor: null } : call(name, args),
  );
  await f.receive("failed", 1);
  assert.equal(f.store.get("task-budget-wait:owner")!.at, resetAt);
  await f.stream.wake();
  const wake = f.deliveries.find((delivery) => delivery.events[0].wakeKey);
  assert.ok(wake);
  assert.deepEqual(
    [wake.events[0].workId, wake.events[0].threadId, wake.events[0].runId],
    ["owner", "worker", "run1"],
  );
  assert.equal(wake.events[0].update.wakeKind, "usage-reset");
  assert.equal(f.chat.work("owner").run_id, "original-tot-run");
  assert.equal(
    f.calls.some((call) => call.name === "t3_thread_launch"),
    false,
  );
  const count = f.deliveries.length;
  await new WorkerStream(f.store, f.worker, f.chat, () => {}).wake();
  assert.equal(f.deliveries.length, count);
  f.store.set("ordered-work", {
    version: 1,
    items: [{ id: "hold", workId: "owner", gate: "deferred", title: "Held phone work" }],
  });
  f.store.set("workers:owner", [
    {
      environmentId: "regular",
      threadId: "worker",
      runId: "run2",
      projectId: "project",
      status: "running",
    },
  ]);
  f.setRun("run2");
  await f.receive("failed", 2);
  assert.equal(
    f.store.db.prepare("SELECT count(*) AS n FROM settings WHERE key GLOB 'task-wake:*'").get()!.n,
    1,
  );
  assert.equal(f.store.get("ordered-work")!.items[0].gate, "deferred");
});

test("cleanup audits a release of the task the user selected without a new owner", async (t) => {
  const f = fixture(t);
  Object.assign(f.session, {
    activeInputId: "input",
    activeRunId: "original-tot-run",
    state: "running",
  });
  f.chat.synchronized = true;
  f.store.set("provider-input:input", { workId: "owner" });
  f.store.set("work-source:owner", {
    ...f.store.get("work-source:owner"),
    threadId: f.session.threadId,
    runId: "original-tot-run",
  });
  f.store.set("release-events", [{ id: "release", workId: "e680", projectId: "project" }]);
  const reconciled: string[] = [];
  t.mock.method(f.chat.rpc, "request", async () => ({
    thread: { id: f.session.threadId },
    runs: [{ id: "original-tot-run", status: "running", userMessageId: undefined }],
  }));
  f.chat.shipmentCleanup = {
    register: () => reconciled.push("register"),
    reconcile: async (id: string) => (reconciled.push(id), [{ id }]),
  } as never;
  const quote = "Prepare the README";
  await assert.rejects(
    f.chat.tool("chat", "tot_cleanup", { releaseId: "release" }),
    /current accepted assignment/,
  );
  await assert.rejects(
    f.chat.tool("chat", "tot_cleanup", {
      releaseId: "release",
      workId: "e680",
      evidence: "invented",
    }),
    /current accepted assignment/,
  );
  await assert.rejects(
    f.chat.tool("chat", "tot_cleanup", { releaseId: "release", workId: "other", evidence: quote }),
    /current accepted assignment/,
  );
  assert.deepEqual(reconciled, []);
  assert.deepEqual(
    await f.chat.tool("chat", "tot_cleanup", {
      releaseId: "release",
      workId: "e680",
      evidence: quote,
    }),
    [{ id: "release" }],
  );
  assert.deepEqual(reconciled, ["release"]);
});
