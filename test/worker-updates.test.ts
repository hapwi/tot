import { timeHandoffRpc, type HandoffTiming } from "../src/handoff-timing.ts";
import { nativeThread, nativeRun, nativeProjection } from "./fixtures/native-projection.ts";
import type { T3ToolName } from "../src/shared/t3-contracts.ts";
import { T3 } from "../src/t3.ts";
import { isRecord } from "../src/shared/json.ts";
import type { WorkRow } from "../src/shared/records.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import type { WorkerEvent, WorkerUpdate } from "../src/shared/worker-events.ts";
import test from "node:test";
import { seedTaskEvidence } from "./fixtures/task-evidence.ts";
import { RETRY_ATTEMPT_LIMIT } from "../src/retry-policy.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Store } from "../src/store.ts";
import { WorkerStream } from "../src/provider/worker-stream.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { PendingInputs } from "../src/pending-input.ts";
import { acknowledgeVisibleResult, prepareTaskReport } from "../src/task-reports.ts";
import { totFactProof } from "../src/worker-facts.ts";
import { taskControlActivity } from "../src/task-activity.ts";
import { acceptedRun } from "../src/accepted-runs.ts";
import { handoffState, saveHandoff } from "../src/worker-handoff.ts";
import { reportWorker } from "../src/worker-reporting.ts";
import { continuationGate } from "../src/autonomous-coordination.ts";
import { changeTopics } from "../src/state-feed.ts";

for (const blockedBy of ["other-environment", "backoff", "stopped-run"] as const) {
  test(`ready worker results are not starved by 40 earlier ${blockedBy} wakes`, async (t) => {
    const f = fixture(t);
    for (let i = 0; i < 40; i++) {
      const key = `worker-wake:irrelevant-${i}`;
      const runId = `other-run-${i}`;
      f.store.set(key, {
        key,
        workId: "owner",
        environmentId: blockedBy === "other-environment" ? "other" : "regular",
        threadId: "other-worker",
        runId,
        status: "completed",
        phase: "pending",
        observedAt: "2026-10-20",
        ...(blockedBy === "backoff" ? { nextAttemptAt: "2099-01-01T00:00:00Z" } : {}),
      });
      if (blockedBy === "stopped-run") f.store.set(`stopped-run:${runId}`, true);
    }
    f.setMessages([workerMessage("The requested result.")]);
    await f.receive("completed", 10);
    assert.equal(f.deliveries.length, 1);
    assert.equal(f.deliveries[0].events[0].threadId, "worker");
    assert.equal(
      f.calls.some((call) => call.input.threadId === "other-worker"),
      false,
    );
  });
}

test("terminal history scans stay on their own computer before applying the batch limit", async (t) => {
  const f = fixture(t);
  for (let i = 0; i < 10; i++)
    f.store.set(`worker-report:scan-${i}`, {
      phase: "pending",
      terminalScan: { complete: false, floor: 0, end: 20 },
      event: {
        environmentId: i === 9 ? "regular" : "other",
        threadId: "worker",
        runId: `run-${i}`,
        update: { kind: "completed" },
      },
    });
  const reads: string[] = [];
  t.mock.method(f.stream, "terminalReport", async (event: any) => {
    reads.push(event.environmentId);
    return { scan: { complete: true } };
  });
  await f.stream.continueTerminalSearch(f.chat);
  assert.deepEqual(reads, ["regular"]);
});

for (const blockedBy of ["backoff", "unfinished-scan", "stopped-run", "expired"] as const) {
  test(`ready result facts are not starved by 40 earlier ${blockedBy} reports`, async (t) => {
    const f = fixture(t);
    if (blockedBy === "unfinished-scan")
      t.mock.method(f.stream, "continueTerminalSearch", async () => {});
    for (let i = 0; i < 40; i++) {
      const runId = `old-run-${i}`;
      const workId = `old-owner-${i}`;
      f.store.set(`workers:${workId}`, [
        { environmentId: "regular", threadId: "worker", runId, status: "completed" },
      ]);
      f.store.set(`worker-report:000-old-${i}`, {
        phase: "pending",
        observedAt: blockedBy === "expired" ? "2020-01-01" : new Date().toISOString(),
        event: {
          workId,
          environmentId: "regular",
          threadId: "worker",
          runId,
          update: { kind: "completed" },
        },
        ...(blockedBy === "backoff"
          ? { fact: { phase: "pending", nextAttemptAt: "2099-01-01T00:00:00Z" } }
          : {}),
        ...(blockedBy === "unfinished-scan"
          ? { terminalScan: { complete: false, floor: 0, end: 20 } }
          : {}),
      });
      if (blockedBy === "stopped-run") f.store.set(`stopped-run:${runId}`, true);
    }
    f.setMessages([workerMessage("The requested result.")]);
    await f.receive("completed", 10);
    assert.equal(f.facts.length, 1);
    assert.match(f.facts[0].text, /The requested result/);
  });
}
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const testStreams = new WeakMap<test.TestContext, WorkerStream[]>();
function workerStream(t: test.TestContext, ...args: ConstructorParameters<typeof WorkerStream>) {
  const stream = new WorkerStream(...args);
  const streams = testStreams.get(t) ?? [];
  streams.push(stream);
  testStreams.set(t, streams);
  return stream;
}

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-worker-updates-")),
    store = new Store(directory);
  let closeChat = () => {};
  t.after(async () => {
    const streams = testStreams.get(t) ?? [];
    for (const stream of streams) stream.close();
    await Promise.all(streams.map((stream) => stream.waking));
    closeChat();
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
    lost = false,
    itemCount = 10,
    outage: string | null = null,
    factOutage: string | null = null,
    messages: Record<string, unknown>[] = [];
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
  seedTaskEvidence(store, "owner", store.get("workers:owner")![0], null, {
    checks: "not-applicable",
    reason: "Transport-only reporting fixture; execution checks are tested separately.",
  });
  const worker = new T3(store);
  t.mock.method(worker, "call", async (name: string, input: Record<string, unknown>) => {
    calls.push({ name, input });
    if (outage) throw new Error(outage);
    if (name === "t3_thread_read" && input.view === "messages") {
      assert.ok(
        input.afterPosition === undefined || Number(input.afterPosition) >= 0,
        "the public T3 cursor cannot be negative",
      );
      return {
        thread: { threadId: "worker", projectId: "project", latestRunId: runId, itemCount },
        items: messages
          .filter(
            (item) =>
              typeof item.position !== "number" ||
              item.position > Number(input.afterPosition ?? -1),
          )
          .slice(0, Number(input.limit ?? messages.length)),
      };
    }
    if (name === "t3_thread_read")
      return {
        thread: {
          threadId: "worker",
          projectId: "project",
          title: "README",
          latestRunId: runId,
          pendingRequestCount: requestIds.length,
          itemCount,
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
  closeChat = () => chat.close();
  t.mock.method(chat, "session", () => session);
  t.mock.method(chat, "active", () => true);
  t.mock.method(chat, "pending", () => []);
  t.mock.method(chat, "canRetryReport", async () => true);
  const facts: { messageId: string; text: string; attempt: number }[] = [];
  t.mock.method(chat, "recordFact", async (fact: (typeof facts)[number]) => {
    if (factOutage) throw new Error(factOutage);
    if (!facts.some((saved) => saved.messageId === fact.messageId)) facts.push(fact);
    return { messageId: fact.messageId };
  });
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
    stream = workerStream(t, store, worker, chat, () => {});
  stream.pendingInputs = pending;
  chat.autonomy = stream.autonomy;
  const target = {
    key: hash(["regular", "worker"]),
    environmentId: "regular",
    threadId: "worker",
    projectId: "project",
    runs: [],
  };
  const receive = async (next: string, sequence: number, completedAt?: string) => {
    status = next;
    stream.receive(target, {
      kind: "event",
      sequence,
      event: {
        type: "run.updated",
        payload: { id: runId, threadId: "worker", status, ...(completedAt ? { completedAt } : {}) },
      },
    });
    await stream.wake();
  };
  const forceRetryDue = () => {
    for (const row of store.db
      .prepare(
        "SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND json_extract(value,'$.phase')='pending'",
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
    setOutage: (value: string | null) => {
      outage = value;
    },
    setItemCount: (value: number) => {
      itemCount = value;
    },
    setFactOutage: (value: string | null) => {
      factOutage = value;
    },
    facts,
    setMessages: (value: Record<string, unknown>[]) => {
      messages = value;
    },
  };
}

test("worker bookkeeping retains its cursor without waking orchestration or rebuilding views", (t) => {
  const f = fixture(t);
  const wake = t.mock.method(f.stream, "wake", async () => {});
  const notify = t.mock.method(f.stream, "notify");
  const topics: string[] = [];
  f.store.subscribe((table, key) => topics.push(...changeTopics(table, key)));
  const target = [...f.stream.targets().values()][0];
  f.stream.receive(target, {
    kind: "event",
    sequence: 1,
    event: {
      type: "turn-item.updated",
      payload: { type: "reasoning", runId: "run1", status: "running" },
    },
  } as never);
  assert.equal(f.store.get(`worker-stream-cursor:${target.key}`), 1);
  assert.equal(wake.mock.callCount(), 0);
  assert.equal(notify.mock.callCount(), 0);
  assert.deepEqual(topics, []);
});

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
      "SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND json_extract(value,'$.phase')='pending'",
    )
    .all()) {
    const wake = JSON.parse(String(row.value));
    f.store.set(String(row.key), { ...wake, nextAttemptAt: "2000-01-01T00:00:00Z" });
  }
  const restarted = workerStream(t, f.store, f.worker, f.chat, () => {});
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

async function completedControl(t: test.TestContext, messages: Record<string, unknown>[] = []) {
  const f = fixture(t);
  f.setMessages(messages);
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
  assert.ok(context && typeof context === "object" && "status" in context);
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
  const row = f.store.db.prepare("SELECT value FROM worker_wakes WHERE key LIKE 'worker-wake:%'").get();
  assert.ok(row);
  assert.equal(JSON.parse(String(row.value)).phase, "uncertain");
  await workerStream(t, f.store, f.worker, f.chat, () => {}).wake();
  assert.equal(f.deliveries.length, 1);
});

test("a report is delivered only after its complete visible output is persisted, even with a newer user input", async (t) => {
  const f = await completedControl(t);
  const prepared = await f.chat.tool("chat", "tot_task_update", {
    kind: "result",
    status: "completed",
    summary: "The local README change is ready. No release was shipped.",
  });
  assert.ok(prepared && typeof prepared === "object" && "text" in prepared && typeof prepared.text === "string");
  assert.equal(
    prepared.text,
    "**Done**\n> Request: Prepare the README locally\n\nThe local README change is ready. No release was shipped.\n\n- Not shipped",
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
      "SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND json_extract(value,'$.phase')='pending'",
    )
    .all()) {
    const wake = JSON.parse(String(row.value));
    f.store.set(String(row.key), { ...wake, nextAttemptAt: "2000-01-01T00:00:00Z" });
  }
  const restarted = workerStream(t, f.store, f.worker, f.chat, () => {});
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
  assert.ok(prepared && typeof prepared === "object" && "text" in prepared && typeof prepared.text === "string");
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
  await workerStream(t, reopened, f.worker, chat, () => {}).wake();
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
  assert.ok(prepared && typeof prepared === "object" && "text" in prepared && typeof prepared.text === "string");
  const event = f.deliveries[0].events[0],
    inputId = `worker:${hash([event])}`;
  f.store.set(`provider-input:${inputId}`, {
    ...f.store.get(`provider-input:${inputId}`),
    phase: "terminal",
    status: "completed",
  });
  Object.assign(f.session, { activeRunId: null, activeInputId: null, state: "idle" });
  const retryStream = workerStream(t, f.store, f.worker, f.chat, () => {});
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
  assert.ok(retried && typeof retried === "object" && "text" in retried);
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
  assert.ok(prepared && typeof prepared === "object" && "text" in prepared && typeof prepared.text === "string");
  assert.equal(
    prepared.text,
    "**Needs your input**\n> Request: Prepare the README locally\n\nUse the already authorized documentation-only scope?",
  );
});

test("canonical terminal projection recovers a delayed visible reply before dispatching another report", async (t) => {
  const f = await completedControl(t);
  const prepared = await f.chat.tool("chat", "tot_task_update", {
    kind: "result",
    status: "completed",
    summary: "The exact result is ready.",
  });
  assert.ok(prepared && typeof prepared === "object" && "text" in prepared && typeof prepared.text === "string");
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
  await workerStream(t, f.store, f.worker, f.chat, () => {}).wake();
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
  const restarted = workerStream(t, reopened, f.worker, chat, () => {});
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
  assert.equal(prepared.text, "**Failed**\n> Request: Fix login\n\nLogin verification failed.");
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
  await workerStream(t, f.store, f.worker, f.chat, () => {}).wake();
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
    requestDescription:
      "Correct the README setup instructions locally and preserve the held phone and Mac work.",
  });
  assert.ok(prepared && typeof prepared === "object" && "text" in prepared && typeof prepared.text === "string");
  assert.equal(
    prepared.text,
    "**Done**\n> Request: Correct the README setup instructions locally and preserve the held phone and Mac work.\n\nThe code is ready for testing.\n\n- Still open: Physical phone testing; Phone acceptance (ready for review)\n- Up next: Mac app (on hold); Isolated dev (stopped)\n- Not shipped",
  );
  const retry = await f.chat.tool("chat", "tot_task_update", {
    kind: "result",
    status: "completed",
    summary: "Different words must not create a second report.",
  });
  assert.ok(retry && typeof retry === "object" && "text" in retry && typeof retry.text === "string");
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
      "SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND json_extract(value,'$.phase')='pending'",
    )
    .all()) {
    const wake = JSON.parse(String(row.value));
    f.store.set(String(row.key), { ...wake, nextAttemptAt: "2000-01-01T00:00:00Z" });
  }
  const restarted = workerStream(t, f.store, f.worker, f.chat, () => {});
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
    requestDescription:
      "Keep project tasks tied to their original requests and report progress without repeated user follow-ups.",
  });
  assert.ok(prepared && typeof prepared === "object" && "text" in prepared && typeof prepared.text === "string");
  assert.equal(
    prepared.text,
    "**Review ready**\n> Request: Keep project tasks tied to their original requests and report progress without repeated user follow-ups.\n\nProject tracking is ready to try.\n\n- Not shipped",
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
  await workerStream(t, f.store, f.worker, f.chat, () => {}).wake();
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
    enqueue: (id: string) => (reconciled.push(id), { releaseId: id, status: "pending" }),
    reconcile: async () => { throw new Error("Foreground cleanup must only enqueue."); },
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
    {
      closeoutId: "release",
      delivery: "unverified",
      recordingError: undefined,
      cleanup: { releaseId: "release", status: "pending" },
      reconciliation: "queued",
    },
  );
  assert.deepEqual(reconciled, ["release"]);
});

const workerMessage = (text: string, extra: Record<string, unknown> = {}) => ({
  itemId: "final-item",
  runId: "run1",
  sourceThreadId: "worker",
  visibility: "local",
  type: "assistant_message",
  status: "completed",
  text,
  textTruncated: false,
  ...extra,
});
const wakePhases = (store: Store) =>
  store.db
    .prepare(
      "SELECT json_extract(value,'$.phase') AS phase FROM worker_wakes WHERE key GLOB 'worker-wake:*'",
    )
    .all()
    .map((row) => row.phase);
const TRANSIENT = "T3 connection was interrupted. Saved work will be reconciled before retrying.";

test("a ten minute native outage retries without a blocker and then reports once", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-20T12:00:00Z") });
  const f = fixture(t);
  f.setMessages([workerMessage("Updated the README. Tests pass.")]);
  f.setOutage(TRANSIENT);
  await f.receive("completed", 1);
  for (let elapsed = 0; elapsed < 600000; elapsed += 5000) {
    t.mock.timers.tick(5000);
    await f.stream.wake();
    assert.deepEqual(
      wakePhases(f.store).filter((phase) => phase !== "pending"),
      [],
      `no blocker after ${elapsed + 5000}ms`,
    );
  }
  assert.equal(f.deliveries.length, 0);
  const [row] = f.store.db
    .prepare("SELECT value FROM worker_wakes WHERE key LIKE 'worker-wake:%'")
    .all();
  const waiting = JSON.parse(String(row.value));
  assert.equal(waiting.failure, "transient");
  assert.ok(waiting.attempts > 5, "retries continue past the old five attempt limit");
  assert.ok(Date.parse(waiting.nextAttemptAt) - Date.now() <= 300000);

  f.setOutage(null);
  t.mock.timers.tick(300000);
  await f.stream.wake();
  await f.stream.wake();
  assert.equal(f.deliveries.length, 1);
  assert.equal(f.deliveries[0].events[0].update.kind, "completed");
  const report = f.store.get(f.deliveries[0].events[0].reportKey!)!;
  assert.equal(report.terminal?.text, "Updated the README. Tests pass.");
});

test("a result for a replaced coordinator session stays unreported history instead of a blocker", async (t) => {
  const f = fixture(t);
  f.setMessages([workerMessage("The change is ready locally.")]);
  f.store.set("work-source:owner", {
    backend: "tot-t3",
    sessionId: "older-chat",
    epoch: "older",
    environmentId: "tot",
  });
  await f.receive("completed", 1);
  assert.deepEqual(wakePhases(f.store), ["historical"]);
  assert.equal(f.deliveries.length, 0);
  const reports = f.store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'worker-report:*'")
    .all()
    .map((row) => JSON.parse(String(row.value)));
  assert.equal(reports.length, 1);
  assert.equal(reports[0].phase, "pending");
  assert.equal(reports[0].terminal.text, "The change is ready locally.");
  const reads = f.calls.length;
  await f.stream.wake();
  assert.equal(f.calls.length, reads, "history is not reread for delivery");
});

test("a wake that needs the user's connection resumes only after that grant changes", async (t) => {
  const f = fixture(t);
  f.setOutage("T3 authorization expired. Reconnect in settings; your conversation is saved.");
  await f.receive("completed", 1);
  const [blocked] = f.store.db
    .prepare("SELECT value FROM worker_wakes WHERE key LIKE 'worker-wake:%'")
    .all()
    .map((row) => JSON.parse(String(row.value)));
  assert.equal(blocked.phase, "retry-blocked");
  assert.equal(blocked.failure, "needs-user");
  const reads = f.calls.length;
  await f.stream.wake();
  assert.equal(f.calls.length, reads, "an unchanged grant is not retried");
  f.setOutage(null);
  f.store.set("worker-stream-auth", {
    ...f.store.get("worker-stream-auth")!,
    grantId: "reconnected",
  });
  await f.stream.wake();
  assert.equal(f.deliveries.length, 1);
});

test("the worker's exact final report is saved once, stays out of the prompt, and is posted as a fact", async (t) => {
  const text = ["Changed README.md.", "", "Checks: lint passed.", "Limit: no browser run."].join(
    "\n",
  );
  const f = await completedControl(t, [workerMessage(text)]);
  const event = f.deliveries[0].events[0];
  const saved = f.store.get(event.reportKey!)!;
  assert.deepEqual(
    [saved.terminal?.itemId, saved.terminal?.runId, saved.terminal?.threadId, saved.terminal?.text],
    ["final-item", "run1", "worker", text],
  );
  assert.equal(saved.terminal?.textHash, hash(text));
  assert.ok(!JSON.stringify(f.deliveries[0].events).includes("Limit: no browser run."));
  assert.equal(saved.fact?.phase, "visible");
  assert.equal(f.facts.length, 1);
  assert.equal(
    f.facts[0].text,
    "**Worker update** · Run completed · Tot: Prepare the README locally\n\n> Changed README.md.\n>\n> Checks: lint passed.\n> Limit: no browser run.\n\n_Reported by the worker._",
  );
  const prepared = await f.chat.tool("chat", "tot_task_update", {
    kind: "result",
    status: "completed",
    summary: "The local README change is ready.",
  });
  assert.ok(prepared && typeof prepared === "object" && "text" in prepared && typeof prepared.text === "string");
  assert.equal(
    prepared.text,
    "**Done**\n> Request: Prepare the README locally\n\nThe local README change is ready.\n\n- Not shipped",
  );
  f.chat.receiveMessage({
    id: "visible",
    threadId: "main",
    runId: "monitor-run",
    role: "assistant",
    text: prepared.text,
    streaming: false,
    createdAt: new Date().toISOString(),
  });
  assert.equal(f.store.get(event.reportKey!)!.phase, "delivered");
  assert.equal(f.store.get(event.reportKey!)!.summary, "The local README change is ready.");
  assert.deepEqual(f.store.get("message-report:tot-chat-message:tot:visible")?.terminal, {
    itemId: "final-item",
    textHash: hash(text),
    length: text.length,
    truncated: false,
  });
});

test("without a fact bridge the model report carries the worker's final report, with honest cut notes", async (t) => {
  const text = "x".repeat(9000);
  const f = fixture(t);
  t.mock.method(f.chat, "recordFact", async () => null);
  f.setMessages([workerMessage(text, { textTruncated: true, nextTextOffset: 9000 })]);
  await f.receive("completed", 1);
  const control = f.deliveries[0].control;
  const reportKey = f.deliveries[0].events[0].reportKey!;
  assert.notEqual(f.store.get(reportKey)!.fact?.phase, "visible");
  Object.assign(f.session, { activeInputId: "n", activeRunId: "monitor-run", state: "running" });
  f.chat.synchronized = true;
  f.store.set("provider-input:n", { workId: control.id, assignmentWorkId: "owner" });
  f.chat.update(control.id, { run_id: "monitor-run" });
  f.store.set(`work-source:${control.id}`, {
    ...f.store.get(`work-source:${control.id}`),
    runId: "monitor-run",
  });
  await f.chat.tool("chat", "tot_outcome", { status: "completed", evidence: "Inspected." });
  const prepared = await f.chat.tool("chat", "tot_task_update", {
    kind: "result",
    status: "completed",
    summary: "Ready.",
  });
  assert.ok(prepared && typeof prepared === "object" && "text" in prepared && typeof prepared.text === "string");
  assert.ok(prepared.text.includes("**Worker's final report**"));
  assert.ok(
    prepared.text.includes(
      "_Showing the first 8000 of 40000 saved characters. The saved copy stops at 40000 characters. The worker thread holds the rest._",
    ),
  );
});

test("a busy coordinator or an unrelated question still shows the worker's facts once, and assessment waits", async (t) => {
  for (const hold of ["running", "question"] as const) {
    const f = fixture(t);
    f.setMessages([workerMessage("Done. Tests pass.")]);
    if (hold === "running") Object.assign(f.session, { state: "running" });
    else t.mock.method(f.chat, "pending", () => [{ id: "unrelated" }] as never);
    await f.receive("completed", 1);
    await f.stream.wake();
    await f.stream.wake();
    assert.equal(f.facts.length, 1, `${hold}: the fact is visible without a model turn`);
    assert.equal(f.deliveries.length, 0, `${hold}: assessment stays queued`);
    assert.deepEqual(wakePhases(f.store), ["pending"]);
    await workerStream(t, f.store, f.worker, f.chat, () => {}).wake();
    assert.equal(f.facts.length, 1, `${hold}: a restart does not repeat the fact`);
    Object.assign(f.session, { state: "idle" });
    t.mock.method(f.chat, "pending", () => []);
    await f.stream.wake();
    await f.stream.wake();
    assert.equal(f.deliveries.length, 1, hold);
    assert.equal(f.facts.length, 1, hold);
    assert.equal(
      f.store.get(f.deliveries[0].events[0].reportKey!)!.fact?.messageId,
      f.facts[0].messageId,
    );
  }
});

test("a native outage while recording a fact retries without a blocker and records it once", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-20T12:00:00Z") });
  const f = fixture(t);
  f.setMessages([workerMessage("Done.")]);
  Object.assign(f.session, { state: "running" });
  f.setFactOutage(TRANSIENT);
  await f.receive("completed", 1);
  for (let elapsed = 0; elapsed < 600000; elapsed += 5000) {
    t.mock.timers.tick(5000);
    await f.stream.wake();
  }
  const [report] = f.store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'worker-report:*'")
    .all()
    .map((row) => JSON.parse(String(row.value)));
  assert.equal(report.fact.phase, "pending");
  assert.ok(report.fact.attempts > 3);
  assert.deepEqual(wakePhases(f.store), ["pending"]);
  f.setFactOutage(null);
  t.mock.timers.tick(300000);
  await f.stream.wake();
  await f.stream.wake();
  assert.equal(f.facts.length, 1);
});

test("a stopped task shows no fact", async (t) => {
  const f = fixture(t);
  f.setMessages([workerMessage("Done.")]);
  f.store.set("stop:owner", { requestedAt: "2026-10-20", completed: true });
  f.store.set("worker-wake:stopped", {
    key: "worker-wake:stopped",
    environmentId: "regular",
    threadId: "worker",
    runId: "run1",
    workId: "owner",
    sequence: 1,
    status: "completed",
    observedAt: new Date().toISOString(),
    phase: "pending",
  });
  await f.stream.wake();
  assert.equal(f.facts.length, 0);
  assert.equal(f.deliveries.length, 0);
});

test("a replaced session's result still reaches the chat as a fact and revives once adopted", async (t) => {
  const f = fixture(t);
  f.setMessages([workerMessage("The change is ready locally.")]);
  f.store.set("work-source:owner", {
    backend: "tot-t3",
    sessionId: "older-chat",
    epoch: "older",
    environmentId: "tot",
  });
  await f.receive("completed", 1);
  assert.deepEqual(wakePhases(f.store), ["historical"]);
  assert.equal(f.facts.length, 1);
  assert.equal(f.deliveries.length, 0);
  f.store.set("work-source:owner", {
    backend: "tot-t3",
    sessionId: "chat",
    epoch: "epoch",
    environmentId: "tot",
  });
  await f.stream.wake();
  await f.stream.wake();
  assert.equal(f.deliveries.length, 1);
  assert.equal(f.facts.length, 1);
});

test("a final report far behind later messages is still found and bounded", async (t) => {
  const f = fixture(t);
  f.setItemCount(70);
  f.setMessages([workerMessage("Found it.", { position: 3 })]);
  await f.receive("completed", 1);
  const saved = f.store.get(f.deliveries[0].events[0].reportKey!)!;
  assert.equal(saved.terminal?.text, "Found it.");
  const reads = f.calls.filter((call) => call.input.view === "messages").length;
  assert.ok(reads >= 4 && reads <= 10, `read ${reads} pages`);
});

test("repeated coordinator failures stop at a bounded number of attempts and resume when the coordinator changes", async (t) => {
  const f = fixture(t);
  f.setMessages([workerMessage("Done.")]);
  await f.receive("completed", 1);
  const [wakeRow] = f.store.db
    .prepare("SELECT key FROM worker_wakes WHERE key LIKE 'worker-wake:%'")
    .all();
  const key = String(wakeRow.key) as `worker-wake:${string}`;
  for (let attempt = 1; attempt <= 12; attempt++) {
    const wake = f.store.get(key)!;
    if (wake.phase === "retry-blocked") break;
    const inputId = String(wake.inputId);
    f.store.set(`provider-input:${inputId}`, {
      ...f.store.get(`provider-input:${inputId}`),
      phase: "terminal",
      status: "failed",
    });
    f.store.set(key, { ...wake, phase: "accepted" });
    await f.stream.wake();
    f.forceRetryDue();
    await f.stream.wake();
  }
  const blocked = f.store.get(key)!;
  assert.equal(blocked.phase, "retry-blocked");
  assert.equal(blocked.blockedOn, "coordinator");
  assert.ok(blocked.event!.deliveryAttempt! <= 11);
  const controls = f.store
    .all("work")
    .filter((work) => f.store.get(`work-kind:${work.id}`) === "provider-control");
  assert.ok(controls.length <= 11, `${controls.length} control rows`);
  Object.assign(f.session, { selection: { ...f.session.selection, modelId: "another-model" } });
  await f.stream.wake();
  assert.equal(f.store.get(key)!.phase === "retry-blocked", false);
});

test("an oversized final report is paged within a bound and marked shortened", async (t) => {
  const f = fixture(t);
  f.setMessages([workerMessage("x".repeat(15000), { textTruncated: true, nextTextOffset: 15000 })]);
  await f.receive("completed", 1);
  const saved = f.store.get(f.deliveries[0].events[0].reportKey!)!;
  assert.equal(saved.terminal?.length, 40000);
  assert.equal(saved.terminal?.truncated, true);
});

test("Tot signs facts exactly as the Tot Chat backend verifies them", () => {
  assert.equal(
    totFactProof(
      { threadId: "thread-vector", messageId: "message-vector", text: "Worker finished." },
      "k".repeat(43),
    ),
    "MpN6l5IB_AV0PbwQSuhDX5q9RBJH_EDFvxEDzyZ5REw",
  );
});

const pastIso = () => new Date(Date.now() - 1000).toISOString();
const limitControls = (resetAt?: string) => async () => ({
  thread: { id: "worker", latestRunId: "run1", providerInstanceId: "codex", projectId: "project" },
  turnItems: [
    {
      runId: "run1",
      type: "error",
      failure: { class: "usage_limit", ...(resetAt ? { resetAt } : {}) },
    },
  ],
});
const inspectionKey = "budget-inspection:owner:run1";
const dueNow = (f: ReturnType<typeof fixture>) =>
  f.store.set(inspectionKey, {
    ...f.store.get(inspectionKey)!,
    nextAttemptAt: "2000-01-01T00:00:00Z",
  });
const wakeCount = (store: Store) =>
  Number(
    store.db.prepare("SELECT count(*) AS n FROM settings WHERE key GLOB 'task-wake:*'").get()!.n,
  );

test("a task-owned wake reaches the coordinator with no worker, reads nothing from T3, and acts for its task only", async (t) => {
  const f = fixture(t);
  f.store.set("workers:owner", []);
  f.store.set("chat-current-session", "chat");
  f.store.set("chat-session:chat", f.session as never);
  f.stream.autonomy.schedule({
    workId: "owner",
    kind: "timer",
    identity: "later",
    reason: "Check the deploy again.",
    at: pastIso(),
    timeZone: "UTC",
  });
  await f.stream.wake();
  await f.stream.wake();
  assert.equal(f.deliveries.length, 1);
  assert.equal(f.deliveries[0].events[0].taskOwned, true);
  assert.equal(f.deliveries[0].events[0].update.wakeKind, "timer");
  assert.equal(f.calls.length, 0, "no worker is read");
  const control = f.deliveries[0].control;
  const proof = f.store.get(`worker-control:${control.id}`)!;
  assert.deepEqual([proof.taskOwned, proof.sessionId, proof.epoch], [true, "chat", "epoch"]);
  Object.assign(f.session, { activeRunId: "monitor-run", state: "running" });
  f.store.set("chat-session:chat", f.session as never);
  f.chat.synchronized = true;
  f.chat.update(control.id, { run_id: "monitor-run", status: "running" });
  f.store.set(`work-source:${control.id}`, {
    ...f.store.get(`work-source:${control.id}`),
    runId: "monitor-run",
  });
  const authority = { workId: "owner", sourceWorkId: control.id, coordinatorRunId: "monitor-run" };
  f.chat.source(authority).assertCurrent();
  assert.equal(taskControlActivity(f.store, "owner"), true);
  assert.equal(taskControlActivity(f.store, "another-task"), false);
  f.store.set(`worker-control:${control.id}`, { ...proof, epoch: "older" });
  assert.throws(() => f.chat.source(authority), /ownership transfer/);
  assert.equal(taskControlActivity(f.store, "owner"), true, "activity follows the control run");
  f.store.set(`worker-control:${control.id}`, proof);
  f.store.set(`stop:${control.id}`, { requestedAt: "2026-10-20", completed: false });
  assert.equal(taskControlActivity(f.store, "owner"), false);
});

test("a failed budget read is kept and retried until the native state is actually read", async (t) => {
  const f = fixture(t);
  let reading = false;
  t.mock.method(f.stream, "threadControls", async () => {
    if (!reading) throw new Error(TRANSIENT);
    return limitControls(pastIso())();
  });
  await f.receive("failed", 1);
  assert.deepEqual(
    [f.store.get(inspectionKey)!.phase, f.store.get(inspectionKey)!.attempts, wakeCount(f.store)],
    ["pending", 1, 0],
  );
  assert.equal(f.store.get("task-budget-wait:owner"), null);
  reading = true;
  await f.stream.wake();
  assert.equal(f.store.get(inspectionKey)!.phase, "pending", "not yet due");
  dueNow(f);
  await f.stream.wake();
  assert.equal(f.store.get(inspectionKey)!.phase, "armed");
  assert.equal(wakeCount(f.store), 1);
  assert.equal(f.store.get("task-budget-wait:owner")!.kind, "usage-reset");
});

test("a usage limit without a reset time shows a waiting state, probes a bounded number of times, and arms the verified reset when it appears", async (t) => {
  const f = fixture(t);
  let resetAt: string | undefined;
  t.mock.method(f.stream, "threadControls", async () => limitControls(resetAt)());
  await f.receive("failed", 1);
  assert.equal(f.store.get(inspectionKey)!.phase, "probing");
  assert.match(f.store.get("task-budget-wait:owner")!.reason, /not reported yet/);
  assert.equal(wakeCount(f.store), 0, "an unknown reset arms nothing");
  dueNow(f);
  await f.stream.wake();
  assert.equal(f.store.get(inspectionKey)!.probes, 2);
  resetAt = pastIso();
  dueNow(f);
  await f.stream.wake();
  assert.equal(f.store.get(inspectionKey)!.phase, "armed");
  assert.equal(f.store.get("task-budget-wait:owner")!.at, resetAt);
  assert.equal(wakeCount(f.store), 1);

  const g = fixture(t);
  t.mock.method(g.stream, "threadControls", async () => limitControls()());
  await g.receive("failed", 1);
  for (let probe = 0; probe < 8 && g.store.get(inspectionKey)!.phase === "probing"; probe++) {
    dueNow(g);
    await g.stream.wake();
  }
  assert.equal(g.store.get(inspectionKey)!.phase, "unknown");
  assert.equal(g.store.get(inspectionKey)!.probes, 6);
  assert.match(g.store.get("task-budget-wait:owner")!.reason, /Resume this work manually/);
  assert.equal(wakeCount(g.store), 0);
});

test("a manual hold or stop is never answered with a budget resume", async (t) => {
  const f = fixture(t);
  t.mock.method(f.stream, "threadControls", async () => limitControls(pastIso())());
  f.store.set("ordered-work", {
    version: 1,
    items: [{ id: "hold", workId: "owner", gate: "deferred", title: "Held phone work" }],
  });
  await f.receive("failed", 1);
  assert.equal(f.store.get(inspectionKey), null);
  assert.equal(wakeCount(f.store), 0);
});

test("a short worker history reads its first result without a negative public cursor", async (t) => {
  const f = fixture(t);
  f.setItemCount(1);
  f.setMessages([workerMessage("First and final result.", { position: 0 })]);
  await f.receive("completed", 1);
  const reads = f.calls.filter(
    (call) => call.name === "t3_thread_read" && call.input.view === "messages",
  );
  assert.ok(reads.length);
  assert.equal(reads[0].input.afterPosition, undefined);
  const report = f.store.get(f.deliveries[0].events[0].reportKey!);
  assert.equal(report?.terminal?.text, "First and final result.");
});

test("a final report beyond the first 200 messages is searched in saved passes and never reported as missing early", async (t) => {
  const f = fixture(t);
  f.setItemCount(500);
  f.setMessages([workerMessage("Deep result.", { position: 10 })]);
  Object.assign(f.session, { state: "running" });
  await f.receive("completed", 1);
  const reportKey = () =>
    String(
      f.store.db.prepare("SELECT key FROM settings WHERE key GLOB 'worker-report:*'").get()!.key,
    ) as `worker-report:${string}`;
  assert.deepEqual(
    [f.store.get(reportKey())!.terminalScan?.end, f.store.get(reportKey())!.terminalScan?.complete],
    [100, false],
    "two bounded passes ran and saved where they stopped",
  );
  assert.equal(f.facts.length, 0, "no fact while the search is still running");
  await f.stream.wake();
  assert.equal(f.store.get(reportKey())!.terminalScan, undefined);
  assert.equal(f.store.get(reportKey())!.terminal?.text, "Deep result.");
  assert.equal(f.facts.length, 1);
  assert.ok(f.facts[0].text.includes("> Deep result."));
});

test("a final report that is truly absent is reported as not found within the messages that were searched", async (t) => {
  const f = fixture(t);
  f.setItemCount(30);
  f.setMessages([]);
  Object.assign(f.session, { state: "running" });
  await f.receive("completed", 1);
  await f.stream.wake();
  assert.equal(f.facts.length, 1);
  assert.match(f.facts[0].text, /not found in the latest 30 messages of the worker thread/);
});

test("clients that read Tot's own message list still see a worker fact, tied to its task and acknowledging nothing", async (t) => {
  const f = fixture(t);
  f.setMessages([workerMessage("Done.")]);
  await f.receive("completed", 1);
  const [fact] = f.facts;
  f.chat.receiveMessage({
    id: fact.messageId,
    threadId: "main",
    runId: null,
    role: "assistant",
    text: fact.text,
    streaming: false,
    createdAt: "2026-10-20T00:00:00Z",
  } as never);
  const mirrored = f.store.all("messages", "id=?", `tot-chat-message:tot:${fact.messageId}`)[0];
  assert.deepEqual(
    [mirrored.work_id, mirrored.role, mirrored.text],
    ["owner", "assistant", fact.text],
  );
  const [report] = f.store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'worker-report:*'")
    .all()
    .map((row) => JSON.parse(String(row.value)));
  assert.notEqual(report.phase, "delivered");
});

const advance = (f: Awaited<ReturnType<typeof completedControl>>, threadId = "worker") =>
  f.store.set("workers:owner", [
    {
      environmentId: "regular",
      threadId,
      runId: "run2",
      projectId: "project",
      status: "running",
      assignmentWorkId: "owner",
    },
  ]);

test("a retained report and its evidence stay valid after the same worker advances, without adopting the later run", async (t) => {
  const f = await completedControl(t, [workerMessage("Run one result.")]);
  advance(f);
  assert.deepEqual(
    f.store.get("accepted-runs:owner")?.map((worker) => worker.runId),
    ["run1"],
    "the superseded run is kept as it was",
  );
  const exact = { environmentId: "regular", threadId: "worker", runId: "run1" };
  assert.equal(acceptedRun(f.store, "owner", exact)?.runId, "run1");
  assert.equal(acceptedRun(f.store, "owner", { ...exact, runId: "run2" })?.status, "running");
  assert.equal(
    acceptedRun(f.store, "owner", { ...exact, runId: "run9" }),
    null,
    "no run is invented",
  );
  assert.equal(acceptedRun(f.store, "owner", { ...exact, threadId: "other" }), null);
  const authority = {
    workId: "owner",
    sourceWorkId: f.control.id,
    coordinatorRunId: "monitor-run",
  };
  f.chat.source({ ...authority, completedOutcome: true }).assertCurrent();
  // Authorizing the later run puts the task back in progress; the control may still act for run one.
  f.chat.update("owner", { status: "waiting_for_workers" });
  f.chat.source(authority).assertCurrent();
  f.chat.update("owner", { status: "completed" });
  assert.equal(
    f.chat.retainedEventWork({ ...f.deliveries[0].events[0], reportOnly: true }).id,
    f.control.id,
    "the pending report's control is still its own after the worker advanced",
  );
  const prepared = await f.chat.tool("chat", "tot_task_update", {
    kind: "result",
    status: "completed",
    summary: "Run one is ready.",
  });
  assert.ok(prepared && typeof prepared === "object" && "text" in prepared && typeof prepared.text === "string");
  const reportKey = f.deliveries[0].events[0].reportKey!;
  assert.deepEqual(
    [
      f.store.get(reportKey)!.context?.worker.runId,
      f.store.get("workers:owner")![0].runId,
      f.store.get(reportKey)!.event.runId,
    ],
    ["run1", "run2", "run1"],
    "the report keeps run one while the worker is on run two",
  );
});

test("an advanced report is still refused after a stop, or when the worker thread is no longer the task's", async (t) => {
  const stopped = await completedControl(t);
  advance(stopped);
  stopped.store.set("stopped-run:run1", true);
  await assert.rejects(
    stopped.chat.tool("chat", "tot_task_update", {
      kind: "result",
      status: "completed",
      summary: "Ready.",
    }),
    /Tot Chat source is no longer|no longer belongs/,
  );
  const replaced = await completedControl(t);
  advance(replaced, "a-different-thread");
  await assert.rejects(
    replaced.chat.tool("chat", "tot_task_update", {
      kind: "result",
      status: "completed",
      summary: "Ready.",
    }),
    /no longer belongs to the exact accepted worker/,
  );
});

function laterUserTurn(f: ReturnType<typeof fixture>, id = "later") {
  const at = new Date().toISOString();
  f.store.put("work", {
    id,
    project_id: "project",
    coordinator_id: "tot-t3:chat",
    request: "Check back on the README task in an hour",
    prompt: "",
    status: "running",
    thread_id: "main",
    run_id: `${id}-run`,
    activity: "[]",
    created_at: at,
    updated_at: at,
  });
  f.store.set(`work-source:${id}`, {
    backend: "tot-t3",
    sessionId: "chat",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "main",
    runId: `${id}-run`,
  });
  f.store.set(`provider-input:${id}`, {
    id,
    workId: id,
    sessionId: "chat",
    kind: "user",
    phase: "accepted",
    runId: `${id}-run`,
    createdAt: at,
  });
  f.store.set("chat-current-session", "chat");
  Object.assign(f.session, { activeInputId: id, activeRunId: `${id}-run`, state: "running" });
  f.store.set("chat-session:chat", f.session as never);
  f.chat.synchronized = true;
}
const wakeArgs = {
  workId: "owner",
  kind: "timer" as const,
  identity: "hour-later",
  reason: "Check the README task again.",
  at: "2026-10-21T10:00:00Z",
  timeZone: "UTC",
};

test("a later genuine user turn can set a task-owned timer for an unfinished task, but stops and finished work refuse it", async (t) => {
  const f = fixture(t);
  laterUserTurn(f);
  f.store.set("workers:owner", []);
  const wake = (await f.chat.tool("chat", "tot_wake", wakeArgs)) as {
    owner?: string;
    workId: string;
  };
  assert.deepEqual([wake.owner, wake.workId], ["task", "owner"]);
  assert.equal(
    ((await f.chat.tool("chat", "tot_wake", { workId: "owner" })) as unknown[]).length,
    1,
    "the timer is listed",
  );
  f.store.set("stop:owner", { requestedAt: "2026-10-20", completed: true });
  await assert.rejects(
    f.chat.tool("chat", "tot_wake", { ...wakeArgs, identity: "after-stop" }),
    /unfinished, unstopped work/,
  );
  f.store.set("stop:owner", null);
  f.chat.update("owner", { status: "cancelled" });
  await assert.rejects(
    f.chat.tool("chat", "tot_wake", { ...wakeArgs, identity: "after-cancel" }),
    /unfinished, unstopped work/,
  );
});

test("a worker notification may set a timer only for its own assignment", async (t) => {
  const f = await completedControl(t);
  f.store.put("work", {
    ...f.chat.work("owner"),
    id: "unrelated",
    status: "waiting_for_workers",
    created_at: "2026-10-20",
  });
  f.chat.update("owner", { status: "waiting_for_workers" });
  f.store.set("chat-current-session", "chat");
  f.store.set("chat-session:chat", f.session as never);
  await assert.rejects(
    f.chat.tool("chat", "tot_wake", { ...wakeArgs, workId: "unrelated" }),
    /ownership transfer|no longer/,
  );
});

test("a worker that the native usage recovery resumed is followed to its new run, only when the continuation is exact", async (t) => {
  for (const forged of [false, true]) {
    const f = fixture(t);
    const resetAt = 1792557600000;
    const original = {
      runId: "run1",
      ordinal: 1,
      status: "failed",
      providerInstanceId: "claudeAgent",
      model: "m",
      completedAt: "2026-10-21T04:36:36.683Z",
    };
    const resumed = {
      ...original,
      runId: "run2",
      ordinal: 2,
      status: "running",
      requestedAt: "2026-10-21T04:40:04.088Z",
      completedAt: null,
    };
    const messageId = `limit-resume:worker:run1:${resetAt}:request-1`;
    f.chat.update("owner", { status: "blocked" });
    f.store.set("workers:owner", [
      {
        environmentId: "regular",
        threadId: "worker",
        runId: "run1",
        projectId: "project",
        status: "failed",
        assignmentWorkId: "owner",
      },
    ]);
    f.store.set("budget-inspection:owner:run1", {
      workId: "owner",
      environmentId: "regular",
      threadId: "worker",
      runId: "run1",
      phase: "armed",
      attempts: 0,
      observedAt: "2026-10-21T04:00:00Z",
    });
    (
      f.worker.call as unknown as { mock: { mockImplementation: (fn: unknown) => void } }
    ).mock.mockImplementation(async (_name: string, input: Record<string, unknown>) => ({
      thread: {
        threadId: "worker",
        projectId: "project",
        latestRunId: "run2",
        activeRunId: "run2",
        status: "running",
        providerInstanceId: "claudeAgent",
        itemCount: 4,
        pendingRequestCount: 0,
      },
      recentRuns: [resumed, original],
      items:
        input.view === "messages"
          ? [
              {
                itemId: `turn-item:message:${encodeURIComponent(messageId)}`,
                runId: "run2",
                messageId,
                visibility: "local",
                sourceThreadId: "worker",
                type: "user_message",
                createdBy: "user",
                creationSource: forged ? "mcp" : "server",
                text: "Continue where you left off.",
                updatedAt: resumed.requestedAt,
              },
            ]
          : [],
      hasMore: false,
    }));
    await f.stream.wake();
    const record = f.store.get("budget-inspection:owner:run1")!;
    const worker = f.store.get("workers:owner")![0];
    if (forged) {
      assert.deepEqual(
        [worker.runId, record.phase],
        ["run1", "armed"],
        "a forged input is not followed",
      );
    } else {
      assert.deepEqual(
        [worker.runId, record.phase, record.resumedRunId],
        ["run2", "resumed", "run2"],
      );
      assert.deepEqual(
        f.store.get("accepted-runs:owner")?.map((saved) => saved.runId),
        ["run1"],
        "the run it resumed from stays accepted as it was",
      );
    }
  }
});

const handoff = {
  summary: "Compacted the send button and kept phones large.",
  changedFiles: ["web/src/composer.tsx", "web/src/index.css"],
  checks: [{ command: "node --test test/composer.test.ts", result: "passed" as const }],
  unfinished: ["Check it on a real iPhone"],
  proof: [],
};

test("a saved handoff rides the one report path: visible while the coordinator is busy, once across restart, confirmed by native terminal status", async (t) => {
  const f = fixture(t);
  f.setMessages([workerMessage("Final words from the worker.")]);
  Object.assign(f.session, { state: "running" });
  const receipt = saveHandoff(
    f.store,
    { workId: "owner", environmentId: "regular", threadId: "worker", runId: "run1" },
    handoff,
  );
  assert.equal(receipt.state, "handoff-ready");
  await f.receive("completed", 1);
  await f.stream.wake();
  await workerStream(t, f.store, f.worker, f.chat, () => {}).wake();
  assert.equal(f.facts.length, 1, "busy coordinator and restart: still one visible message");
  assert.ok(f.facts[0].text.includes("> Final words from the worker."));
  assert.ok(f.facts[0].text.includes("**Handoff**"));
  assert.ok(f.facts[0].text.includes("- Changed: web/src/composer.tsx, web/src/index.css"));
  assert.ok(f.facts[0].text.includes("- Checks: node --test test/composer.test.ts passed"));
  assert.ok(f.facts[0].text.includes("- Unfinished: Check it on a real iPhone"));
  const [report] = f.store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'worker-report:*'")
    .all()
    .map((row) => JSON.parse(String(row.value)));
  assert.equal(report.handoffReceiptId, receipt.receiptId);
  assert.equal(handoffState(f.store, receipt), "delivered");
  assert.equal(f.chat.work("owner").status, "waiting_for_workers", "the handoff completed nothing");
});

test("a handoff saved after the report was captured still joins the fact, and a worker with no handoff keeps the native fallback", async (t) => {
  const late = fixture(t);
  late.setMessages([workerMessage("Done.")]);
  Object.assign(late.session, { state: "running" });
  late.setFactOutage(TRANSIENT);
  await late.receive("completed", 1);
  assert.equal(late.facts.length, 0);
  saveHandoff(
    late.store,
    { workId: "owner", environmentId: "regular", threadId: "worker", runId: "run1" },
    handoff,
  );
  late.setFactOutage(null);
  late.store.db
    .prepare(
      "UPDATE settings SET value=json_remove(value,'$.fact') WHERE key GLOB 'worker-report:*'",
    )
    .run();
  await late.stream.wake();
  assert.ok(late.facts[0].text.includes("**Handoff**"));

  const none = fixture(t);
  none.setMessages([workerMessage("Done.")]);
  Object.assign(none.session, { state: "running" });
  await none.receive("completed", 1);
  assert.ok(!none.facts[0].text.includes("**Handoff**"));
  assert.ok(none.facts[0].text.includes("> Done."), "native terminal detection still reports it");
});

const ref = {
  workId: "owner",
  rowId: "owner",
  environmentId: "regular",
  threadId: "worker",
  runId: "run1",
};
const reports = (store: Store) =>
  store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'worker-report:*'")
    .all()
    .map((row) => JSON.parse(String(row.value)));

test("a needs-input report wakes Tot once through the existing path, survives a busy coordinator and restart, and answers nothing", async (t) => {
  const f = fixture(t);
  Object.assign(f.session, { state: "running" });
  const first = reportWorker(f.store, ref, {
    kind: "needs-input",
    question: "Drop the old table?",
  });
  const again = reportWorker(f.store, ref, {
    kind: "needs-input",
    question: "Drop the old table?",
  });
  assert.deepEqual(
    [again.receiptId, again.wakes],
    [first.receiptId, false],
    "a repeat is the same receipt, no second wake",
  );
  assert.equal(first.state, "reported");
  await f.stream.wake();
  await workerStream(t, f.store, f.worker, f.chat, () => {}).wake();
  assert.equal(f.deliveries.length, 0, "busy: saved, not lost, not delivered");
  Object.assign(f.session, { state: "idle" });
  await f.stream.wake();
  await workerStream(t, f.store, f.worker, f.chat, () => {}).wake();
  assert.equal(f.deliveries.length, 1, "delivered once across busy periods and restart");
  const { update } = f.deliveries[0].events[0];
  assert.deepEqual(
    [update.kind, update.reportKind, update.text, update.receiptId],
    ["worker-needs-input", "needs-input", "Drop the old table?", first.receiptId],
  );
  assert.match(
    String(update.guidance),
    /answers no pending request, grants no approval, lifts no hold or stop/,
  );
  assert.equal(
    f.calls.some((call) => ["t3_pending_request_respond", "t3_thread_send"].includes(call.name)),
    false,
    "reporting never answered a request or sent anything",
  );
  assert.equal(f.chat.work("owner").status, "waiting_for_workers");
  // The coordinator reports it visibly through tot_task_update, which cannot be dismissed as routine.
  const control = f.deliveries[0].control;
  Object.assign(f.session, { activeInputId: "n", activeRunId: "monitor-run", state: "running" });
  f.chat.synchronized = true;
  f.store.set("provider-input:n", { workId: control.id, assignmentWorkId: "owner" });
  f.chat.update(control.id, { run_id: "monitor-run" });
  f.store.set(`work-source:${control.id}`, {
    ...f.store.get(`work-source:${control.id}`),
    runId: "monitor-run",
  });
  f.store.set("discovery", { projects: [{ id: "project", title: "Tot" }] });
  await assert.rejects(
    f.chat.tool("chat", "tot_task_update", { kind: "input", status: "needs-input", summary: " " }),
    /summary/i,
  );
  const prepared = (await f.chat.tool("chat", "tot_task_update", {
    kind: "input",
    status: "needs-input",
    summary: "The worker asks whether to drop the old table. It is waiting on you.",
  })) as { text: string };
  assert.match(prepared.text, /^\*\*Needs your input\*\*/);
});

test("progress folds into one waiting wake with the latest text, then wakes at most once a minute", async (t) => {
  const f = fixture(t);
  Object.assign(f.session, { state: "running" });
  const at = Date.now();
  const woke = [
    reportWorker(f.store, ref, { kind: "progress", summary: "Reading the code." }, at).wakes,
    reportWorker(f.store, ref, { kind: "progress", summary: "Editing the button." }, at + 5000)
      .wakes,
    reportWorker(f.store, ref, { kind: "progress", summary: "Running the checks." }, at + 9000)
      .wakes,
  ];
  assert.deepEqual(woke, [true, false, false]);
  assert.equal(
    reports(f.store).filter((report) => report.event.update.kind === "progress").length,
    1,
  );
  Object.assign(f.session, { state: "idle" });
  await f.stream.wake();
  assert.equal(f.deliveries.length, 1);
  assert.equal(
    f.deliveries[0].events[0].update.text,
    "Running the checks.",
    "one delivery carries the latest",
  );
  // Delivered and past the minute: the next one wakes again; inside the minute it does not.
  const [saved] = reports(f.store);
  f.store.set(saved.event.reportKey, { ...saved, phase: "delivered" });
  assert.equal(
    reportWorker(f.store, ref, { kind: "progress", summary: "Almost there." }, at + 30000).wakes,
    false,
  );
  assert.equal(
    reportWorker(f.store, ref, { kind: "progress", summary: "Finishing up." }, at + 70000).wakes,
    true,
  );
});

test("a silent coordinator turn settles routine progress once, while newer progress and questions still reach it", async (t) => {
  const f = fixture(t);
  const at = Date.now() - 300000;
  const finish = (index: number) =>
    f.store.set(`provider-input:worker:${hash(f.deliveries[index].events)}`, {
      ...f.store.get(`provider-input:worker:${hash(f.deliveries[index].events)}`),
      phase: "terminal",
      status: "completed",
    });
  reportWorker(f.store, ref, { kind: "progress", summary: "Reading the code." }, at);
  await f.stream.wake();
  assert.equal(f.deliveries.length, 1);
  finish(0);
  for (let pass = 0; pass < 3; pass++) {
    f.forceRetryDue();
    await f.stream.wake();
  }
  assert.equal(f.deliveries.length, 1, "the silent turn is not repeated");
  const [seen] = reports(f.store);
  assert.deepEqual(
    [seen.phase, seen.acknowledgement?.kind],
    ["dismissed", "coordinator-turn-completed"],
  );
  f.store.set("progress-turn:owner", new Date(Date.now() - 360000).toISOString());
  reportWorker(f.store, ref, { kind: "progress", summary: "Editing the button." }, at + 120000);
  await f.stream.wake();
  assert.equal(f.deliveries.length, 2, "a distinct newer progress event is delivered");
  assert.equal(f.deliveries[1].events[0].update.text, "Editing the button.");
  finish(1);
  reportWorker(f.store, ref, { kind: "needs-input", question: "Drop the old table?" }, at);
  await f.stream.wake();
  assert.equal(f.deliveries.length, 3);
  finish(2);
  for (let pass = 0; pass < 2; pass++) {
    f.forceRetryDue();
    await f.stream.wake();
  }
  const question = reports(f.store).find(
    (report) => report.event.update.kind === "worker-needs-input",
  );
  assert.equal(question.phase, "pending", "a question is never settled by a silent turn");
  assert.ok(f.deliveries.length > 3, "an unanswered question is still redelivered");
});

test("a failed coordinator turn never settles routine progress; it is delivered again", async (t) => {
  const f = fixture(t);
  reportWorker(f.store, ref, { kind: "progress", summary: "Reading the code." }, Date.now());
  await f.stream.wake();
  const id = `worker:${hash(f.deliveries[0].events)}`;
  f.store.set(`provider-input:${id}`, {
    ...f.store.get(`provider-input:${id}`),
    phase: "terminal",
    status: "failed",
  });
  f.forceRetryDue();
  await f.stream.wake();
  f.forceRetryDue();
  await f.stream.wake();
  assert.equal(reports(f.store)[0].phase, "pending");
  assert.equal(reports(f.store)[0].acknowledgement, undefined);
  assert.equal(f.deliveries.length, 2);
});

test("handoff-ready wakes Tot for assessment but completes nothing; only native terminal status plus the saved result confirms it", async (t) => {
  const f = fixture(t);
  f.setMessages([workerMessage("Final words from the worker.")]);
  Object.assign(f.session, { state: "running" });
  const ready = reportWorker(f.store, ref, { kind: "handoff-ready", ...handoff });
  assert.equal(ready.state, "handoff-ready");
  Object.assign(f.session, { state: "idle" });
  await f.stream.wake();
  assert.equal(f.deliveries.length, 1);
  assert.equal(f.deliveries[0].events[0].update.kind, "worker-handoff");
  assert.equal(
    f.chat.work("owner").status,
    "waiting_for_workers",
    "handoff-ready completed nothing",
  );
  assert.equal(f.store.get("provider-outcome:owner"), null);
  assert.equal(f.facts.length, 0, "no visible fact until native terminal status");
  // A newer handoff from the same run replaces one still waiting.
  Object.assign(f.session, { state: "running" });
  const second = reportWorker(f.store, ref, {
    kind: "handoff-ready",
    ...handoff,
    summary: "A better handoff.",
  });
  const third = reportWorker(f.store, ref, {
    kind: "handoff-ready",
    ...handoff,
    summary: "The best handoff.",
  });
  assert.notEqual(second.receiptId, third.receiptId);
  assert.equal(
    reports(f.store).filter(
      (report) => report.event.update.kind === "worker-handoff" && report.phase === "pending",
    ).length,
    1,
  );
  await f.receive("completed", 1);
  await f.stream.wake();
  assert.equal(f.facts.length, 1, "native terminal status posts the one fact");
  assert.ok(
    f.facts[0].text.includes("**Handoff**") &&
      f.facts[0].text.includes("> Final words from the worker."),
  );
  assert.equal(
    handoffState(
      f.store,
      saveHandoff(
        f.store,
        { workId: "owner", environmentId: "regular", threadId: "worker", runId: "run1" },
        { ...handoff, summary: "The best handoff." },
      ),
    ),
    "delivered",
  );
});

test("a handoff the coordinator already took stops waking it once the run's own result is visible", async (t) => {
  const f = fixture(t);
  f.setMessages([workerMessage("Final words from the worker.")]);
  Object.assign(f.session, { state: "running" });
  reportWorker(f.store, ref, { kind: "handoff-ready", ...handoff });
  Object.assign(f.session, { state: "idle" });
  await f.stream.wake();
  const handoffEvent = f.deliveries[0].events[0],
    inputId = `worker:${hash([handoffEvent])}`;
  assert.equal(handoffEvent.update.kind, "worker-handoff");
  f.store.set(`provider-input:${inputId}`, {
    ...f.store.get(`provider-input:${inputId}`),
    phase: "terminal",
    status: "completed",
  });
  await f.receive("completed", 1);
  await f.stream.wake();
  const before = f.deliveries.length;
  f.forceRetryDue();
  await f.stream.wake();
  const report = reports(f.store).find((entry) => entry.event.update.kind === "worker-handoff");
  assert.equal(report.phase, "dismissed");
  assert.equal(report.acknowledgement.kind, "visible-terminal-result");
  assert.equal((f.store.get(report.key) as any).phase, "delivered");
  assert.equal(
    f.deliveries
      .slice(before)
      .filter((delivery) => delivery.events[0].update.kind === "worker-handoff").length,
    0,
    "the coordinator is not re-woken for a handoff the user already has",
  );
});

test("older retry-blocked wakes with no failure class are classified instead of stranded", (t) => {
  const f = fixture(t);
  const legacy = (key: `worker-wake:${string}`, error: string) =>
    f.store.set(key, {
      key,
      workId: "owner",
      environmentId: "regular",
      threadId: "worker",
      runId: "run1",
      status: "activity",
      phase: "retry-blocked",
      attempts: 5,
      nextAttemptAt: "2026-10-20T14:15:17.928Z",
      error,
    } as never);
  legacy(
    "worker-wake:old-history",
    "The worker notification no longer matches its accepted source.",
  );
  legacy("worker-wake:old-transient", "The Tot chat connection is closed.");
  f.stream.rearmBlockedWakes();
  f.stream.rearmBlockedWakes();
  const history = f.store.get("worker-wake:old-history")!;
  assert.deepEqual([history.phase, history.failure], ["historical", "historical"]);
  const transient = f.store.get("worker-wake:old-transient")!;
  assert.equal(transient.phase, "pending");
  assert.equal(transient.nextAttemptAt, undefined);
  assert.equal(transient.attempts, 5, "the delivery count is kept");
});

test("a model that never reports changes nothing: native terminal detection still delivers the result", async (t) => {
  const f = fixture(t);
  f.setMessages([workerMessage("Done without any report.")]);
  await f.receive("completed", 1);
  assert.equal(f.deliveries[0].events[0].update.kind, "completed");
  assert.ok(f.facts[0].text.includes("> Done without any report."));
});

test("reports are bounded per run, attributed to the exact run, and a hold still stands", async (t) => {
  const f = fixture(t);
  for (let n = 0; n < 10; n++)
    reportWorker(f.store, ref, { kind: "needs-input", question: `Question ${n}?` });
  assert.throws(
    () => reportWorker(f.store, ref, { kind: "needs-input", question: "One more?" }),
    /needs-input report limit/,
  );
  assert.ok(
    reportWorker(f.store, ref, { kind: "needs-input", question: "Question 3?" }),
    "a repeat is still fine",
  );
  assert.throws(() => reportWorker(f.store, ref, { kind: "progress" }), /progress summary/);
  assert.throws(() => reportWorker(f.store, ref, { kind: "finished" }), /Report kind/);
  f.store.set("ordered-work", {
    version: 1,
    items: [{ id: "hold", workId: "owner", gate: "deferred", title: "Held" }],
  } as never);
  const other = { ...ref, runId: "run2", threadId: "other-worker" };
  reportWorker(f.store, other, { kind: "needs-input", question: "A different run asks." });
  assert.equal(
    reports(f.store).filter((report) => report.event.runId === "run2").length,
    1,
    "a report belongs to its own run",
  );
  assert.match(continuationGate(f.store, "owner") ?? "", /manual hold/, "reporting lifted no hold");
});

test("visible assessed completion is acknowledged without replay after restart and supersession", async (t) => {
  const f = await completedControl(t, [workerMessage("The exact result.")]);
  const key = f.deliveries[0].events[0].reportKey!;
  const report = f.store.get(key)!;
  f.store.set(key, {
    ...report,
    fact: {
      phase: "visible",
      messageId: "native-result",
      text: "The exact result.",
      attempts: 1,
      visibleAt: new Date().toISOString(),
    },
  });
  const outcome = f.store.get("provider-outcome:owner")!;
  f.store.set("provider-outcome:owner", {
    ...outcome,
    results: [
      {
        threadId: "worker",
        runId: "run1",
        itemId: report.terminal!.itemId,
        textHash: report.terminal!.textHash,
        status: "completed",
      },
    ],
  });
  advance(f);
  Object.assign(f.session, { activeRunId: null, activeInputId: null, state: "idle" });
  const inputId = `worker:${hash([f.deliveries[0].events[0]])}`;
  f.store.set(`provider-input:${inputId}`, {
    ...f.store.get(`provider-input:${inputId}`),
    phase: "terminal",
    status: "completed",
  });
  const restarted = workerStream(t, f.store, f.worker, f.chat, () => {});
  await restarted.wake();
  f.forceRetryDue();
  await restarted.wake();
  assert.equal(f.deliveries.length, 1);
  assert.equal(f.store.get(key)!.phase, "dismissed");
  assert.equal((f.store.get(key)!.acknowledgement as any)?.messageId, "native-result");
});

test("silent acknowledgement preserves unseen, prepared, failed, stopped and mismatched results", async (t) => {
  for (const guard of [
    "unseen",
    "prepared",
    "question",
    "failed",
    "unassessed",
    "wrong-result",
    "stopped",
    "environment",
    "worker",
    "retained-replaced",
    "long-result",
  ] as const) {
    await t.test(guard, async (t) => {
      const f = await completedControl(t, [workerMessage("Exact visible result.")]);
      const key = f.deliveries[0].events[0].reportKey!;
      const report = f.store.get(key)!;
      f.store.set("provider-outcome:owner", {
        ...f.store.get("provider-outcome:owner")!,
        workersBasis: undefined,
        results: [
          {
            threadId: "worker",
            runId: "run1",
            itemId: report.terminal!.itemId,
            textHash: report.terminal!.textHash,
            status: "completed",
          },
        ],
      });
      if (guard === "unseen") report.fact = { ...report.fact!, phase: "pending" };
      if (guard === "prepared") report.text = "An assessment still owed to the user.";
      if (guard === "question") report.event.update.kind = "question";
      if (guard === "failed") report.event.update.kind = "failed";
      if (guard === "unassessed") f.store.set("provider-outcome:owner", null);
      if (guard === "wrong-result") report.terminal!.textHash = "different";
      if (guard === "stopped") f.store.set("stopped-run:run1", true);
      if (guard === "environment") f.store.set("connection", { environmentId: "other" });
      if (guard === "worker") advance(f, "another-worker");
      if (guard === "retained-replaced") {
        advance(f);
        advance(f, "another-worker");
      }
      if (guard === "long-result") report.terminal!.length = 1501;
      f.store.set(key, report);
      assert.equal(acknowledgeVisibleResult(f.store, key), false);
      assert.equal(f.store.get(key)!.phase, "pending");
      assert.equal(f.store.get(key)!.acknowledgement, undefined);
    });
  }
});

test("native completion attribution names Sol without implying Tot assessment or shipment", async (t) => {
  const f = fixture(t);
  f.store.set(
    "workers:owner",
    f.store.get("workers:owner")!.map((worker) => ({
      ...worker,
      modelSelection: { instanceId: "codex", model: "gpt-6.1-sol" },
    })),
  );
  f.setMessages([workerMessage("The requested source is ready.")]);
  await f.receive("completed", 1);
  assert.equal(
    f.facts[0].text,
    "**Sol's update** · Run completed · Tot: Prepare the README locally\n\n> The requested source is ready.\n\n_Reported by the worker._",
  );
  assert.equal(f.store.get("provider-outcome:owner"), null);
});

test("handoff trace separates receipt, controlled worker reads, native visibility and wake acceptance", async (t) => {
  const previousTrace = process.env.TOT_HANDOFF_TRACE;
  process.env.TOT_HANDOFF_TRACE = "1";
  t.after(() => {
    if (previousTrace === undefined) delete process.env.TOT_HANDOFF_TRACE;
    else process.env.TOT_HANDOFF_TRACE = previousTrace;
  });
  const f = fixture(t);
  f.setMessages([workerMessage("Controlled handoff result.")]);
  const read = f.worker.call.bind(f.worker);
  t.mock.method(f.worker, "call", async (name: T3ToolName, input: Record<string, unknown>) =>
    timeHandoffRpc(
      f.store,
      `worker-rpc.${name}`,
      { threadId: String(input.threadId) },
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 8));
        return read(name, input);
      },
    ),
  );
  const post = f.chat.recordFact.bind(f.chat);
  t.mock.method(f.chat, "recordFact", (fact: Parameters<typeof post>[0]) =>
    timeHandoffRpc(f.store, "chat-rpc.tot.fact.record", { threadId: "main" }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 8));
      return post(fact);
    }),
  );
  const started = performance.now();
  const sourceCompletedAt = new Date(Date.now() - 25).toISOString();
  await f.receive("completed", 1, sourceCompletedAt);
  const elapsedMs = performance.now() - started;
  const trace = f.store.get<HandoffTiming[]>("handoff-timing")!;
  assert.deepEqual(
    trace.filter((entry) => !entry.durationMs).map((entry) => entry.phase),
    ["completion.received", "result.visible", "wake.dispatch", "wake.accepted"],
  );
  assert.equal(f.facts.length, 1);
  assert.equal(f.deliveries.length, 1);
  assert.equal(trace[0].sourceCompletedAt, sourceCompletedAt);
  assert.equal(trace.filter((entry) => entry.status === "error").length, 0);
  assert.equal(
    trace
      .filter((entry) => entry.durationMs !== undefined)
      .every((entry) => entry.status === "ok" && entry.durationMs! >= 7),
    true,
  );
  t.diagnostic(
    JSON.stringify({ fixture: "controlled 8 ms RPC delays, no live T3", elapsedMs, trace }),
  );
});

test("a no-change assessment acknowledges an exact visible result silently and durably", async (t) => {
  const f = await completedControl(t, [workerMessage("The exact source handoff.")]);
  assert.deepEqual(await f.chat.tool("chat", "tot_task_update", { kind: "no-change" }), {
    silent: true,
  });
  assert.deepEqual(await f.chat.tool("chat", "tot_task_update", { kind: "no-change" }), {
    silent: true,
  });
  const reopened = new Store(f.directory);
  t.after(() => reopened.close());
  const key = f.deliveries[0].events[0].reportKey!;
  assert.equal(reopened.get(key)!.acknowledgement?.kind, "visible-assessed-result");
  assert.equal(reopened.get(key)!.phase, "dismissed");
  assert.equal(f.deliveries.length, 1);
});

test("a Tot worker card does not replace a conversational completion reply", async (t) => {
  const f = await completedControl(t, [workerMessage("The exact source handoff.")]);
  f.store.set("connection", { ...f.store.get("connection")!, owner: "tot" });
  await assert.rejects(f.chat.tool("chat", "tot_task_update", { kind: "no-change" }), /visibly reported/);
  const key = f.deliveries[0].events[0].reportKey!;
  assert.notEqual(f.store.get(key)?.phase, "dismissed");
});

test("idle worker targets are cached and accepted-run and environment changes invalidate them", (t) => {
  const { store, stream } = fixture(t);
  const reads = t.mock.method(store, "all");
  const initial = stream.targets();
  assert.equal(initial.size, 1);
  const count = reads.mock.callCount();
  assert.equal(stream.targets(), initial);
  assert.equal(reads.mock.callCount(), count);
  store.set("workers:owner", [
    {
      environmentId: "regular",
      threadId: "worker",
      runId: "run2",
      projectId: "project",
      status: "running",
    },
  ]);
  const next = stream.targets();
  assert.notEqual(next, initial);
  assert.ok([...next.values()].some((target) => target.runs.some((run) => run.runId === "run2")));
  store.set("connection", { environmentId: "other", endpoint: "http://127.0.0.1:3773" });
  assert.equal(stream.targets().size, 0);
});

test("report recovery shares one native read per pass and refreshes evidence on the next pass", async (t) => {
  const f = fixture(t);
  f.chat.canRetryReport = T3ChatCoordinator.prototype.canRetryReport;
  let streaming = false;
  const read = t.mock.method(f.chat.rpc, "request", async () => ({
    thread: { id: "main" },
    runs: [
      { id: "first", userMessageId: "m1", status: "completed" },
      { id: "second", userMessageId: "m2", status: "running" },
    ],
    messages: [{ runId: "first", streaming }],
  }));
  t.mock.method(f.chat, "receiveMessage", () => {});
  const input = {
    id: "retry",
    kind: "worker",
    phase: "terminal",
    createdAt: "2026-10-21",
    workId: "owner",
    sessionId: "chat",
    runId: "first",
    messageId: "m1",
  };
  const reads = new Map();
  assert.equal(await f.chat.canRetryReport(input, reads), true);
  assert.equal(
    await f.chat.canRetryReport({ ...input, runId: "second", messageId: "m2" }, reads),
    false,
  );
  assert.equal(await f.chat.canRetryReport({ ...input, messageId: "wrong" }, reads), false);
  assert.equal(read.mock.callCount(), 1);
  streaming = true;
  assert.equal(await f.chat.canRetryReport(input, new Map()), false);
  assert.equal(read.mock.callCount(), 2);
});

test("synchronized report checks reuse exact-run evidence until cursor, authorization, expiry or connection changes", async (t) => {
  const f = fixture(t);
  f.chat.canRetryReport = T3ChatCoordinator.prototype.canRetryReport;
  f.chat.synchronized = true;
  let at = Date.now();
  t.mock.method(Date, "now", () => at);
  const read = t.mock.method(f.chat.rpc, "request", async () => ({
    thread: { id: "main" }, runs: [{ id: "run", userMessageId: "message", status: "completed" }], messages: [],
  }));
  const input = { id: "retry", kind: "worker", phase: "terminal", createdAt: "2026-10-25", workId: "owner", sessionId: "chat", runId: "run", messageId: "message" };
  assert.equal(await f.chat.canRetryReport(input), true);
  assert.equal(await f.chat.canRetryReport(input), true);
  assert.equal(read.mock.callCount(), 1);
  f.store.set("chat-cursor:chat", 1);
  assert.equal(await f.chat.canRetryReport(input), true);
  assert.equal(read.mock.callCount(), 2);
  at += 30001;
  assert.equal(await f.chat.canRetryReport(input), true);
  assert.equal(read.mock.callCount(), 3);
  f.store.set("chat-t3-auth", { grantId: "renewed", expiresAt: at + 10000, endpoint: "http://127.0.0.1:4319" } as never);
  assert.equal(await f.chat.canRetryReport(input), true);
  assert.equal(read.mock.callCount(), 4);
  f.chat.synchronized = false;
  assert.equal(await f.chat.canRetryReport(input), true);
  assert.equal(await f.chat.canRetryReport(input), true);
  assert.equal(read.mock.callCount(), 6);
  f.chat.synchronized = true;
  f.store.set("chat-cursor:chat", 2);
  read.mock.mockImplementation(async () => { throw Error("Offline"); });
  await assert.rejects(f.chat.canRetryReport(input), /Offline/);
  await assert.rejects(f.chat.canRetryReport(input), /Offline/);
  assert.equal(read.mock.callCount(), 8, "failed reads never become cached evidence");
});

test("large retained report batches keep their exact-run checks across recovery passes", async (t) => {
  const f = fixture(t);
  f.chat.canRetryReport = T3ChatCoordinator.prototype.canRetryReport;
  f.chat.synchronized = true;
  const runs = Array.from({ length: 200 }, (_, i) => ({ id: `run-${i}`, userMessageId: `message-${i}`, status: "completed" }));
  const read = t.mock.method(f.chat.rpc, "request", async () => ({ thread: { id: "main" }, runs, messages: [] }));
  for (let pass = 0; pass < 2; pass++) {
    const reads = new Map();
    for (const run of runs) assert.equal(await f.chat.canRetryReport({
      id: `input-${run.id}`, kind: "worker", phase: "terminal", createdAt: "2026-10-25",
      workId: "owner", sessionId: "chat", runId: run.id, messageId: run.userMessageId,
    }, reads), true);
  }
  assert.equal(read.mock.callCount(), 1, "a working set larger than 128 must not evict itself every tick");
});

test("a screenshot follow-up report describes the symptom while preserving the original user words", async (t) => {
  const f = await completedControl(t);
  f.chat.update("owner", { request: "also seeing this." });
  const requestDescription =
    "Fix the desktop update indicator looking inactive while Tot prepares or verifies an update, as shown in the attached screenshot.";
  const prepared = await f.chat.tool("chat", "tot_task_update", {
    kind: "review",
    status: "local-review",
    requestDescription,
    summary: "The active update phases now show a busy spinner.",
  });
  assert.ok(prepared && typeof prepared === "object" && "text" in prepared && typeof prepared.text === "string");
  assert.ok(prepared.text.includes(`> Request: ${requestDescription}`));
  assert.ok(!prepared.text.includes("also seeing this"));
  const report = f.store.get(f.deliveries[0].events[0].reportKey!);
  assert.equal(report?.context?.request, "also seeing this.");
  assert.equal(report?.context?.requestDescription, requestDescription);
});

test("an older run's result is not delivered again once a later run of the same worker was assessed and shown", async (t) => {
  for (const guard of [
    "covered",
    "restart",
    "unassessed",
    "other-result",
    "assessed-before-capture",
    "other-thread",
    "question",
    "failed",
    "handoff",
    "stopped",
  ] as const) {
    await t.test(guard, async (t) => {
      const f = fixture(t);
      const runOne = workerMessage("Run one result.", {
        itemId: "one",
        runId: "run1",
        position: 0,
      });
      f.setMessages([runOne]);
      await f.receive("completed", 1);
      const first = f.deliveries[0].events[0];
      f.store.set(`provider-input:worker:${hash([first])}`, {
        ...f.store.get(`provider-input:worker:${hash([first])}`),
        phase: "terminal",
        status: "completed",
      });
      f.setRun("run2");
      const advanced = {
        environmentId: "regular",
        threadId: "worker",
        runId: "run2",
        projectId: "project",
        status: "running",
        assignmentWorkId: "owner",
      };
      f.store.set("workers:owner", [advanced]);
      f.setMessages([
        runOne,
        workerMessage("Run two result.", { itemId: "two", runId: "run2", position: 1 }),
      ]);
      await f.receive("completed", 2);
      const second = f.deliveries.at(-1)!.events[0];
      f.store.set(`provider-input:worker:${hash([second])}`, {
        ...f.store.get(`provider-input:worker:${hash([second])}`),
        phase: "terminal",
        status: "completed",
      });
      const later = f.store.get(second.reportKey!)!;
      f.store.set(second.reportKey!, {
        ...later,
        fact: {
          phase: "visible",
          messageId: "native-run2",
          text: "Run two result.",
          attempts: 1,
          visibleAt: new Date().toISOString(),
        },
      });
      f.store.set("provider-outcome:owner", {
        status: "completed",
        runtimeAssessment: 2,
        assessedAt:
          guard === "assessed-before-capture" ? "2000-01-01T00:00:00Z" : new Date().toISOString(),
        results: [
          {
            threadId: "worker",
            runId: "run2",
            itemId: later.terminal!.itemId,
            textHash: guard === "other-result" ? "different" : later.terminal!.textHash,
            status: "completed",
          },
        ],
      });
      if (guard === "unassessed") f.store.set("provider-outcome:owner", null);
      const earlier = f.store.get(first.reportKey!)!;
      if (guard === "question") earlier.event.update.kind = "question";
      if (guard === "failed") earlier.event.update.kind = "failed";
      if (guard === "handoff") earlier.event.update.kind = "worker-handoff";
      if (guard === "other-thread") {
        later.event.threadId = "other-worker";
        f.store.set(second.reportKey!, { ...f.store.get(second.reportKey!)!, event: later.event });
      }
      if (guard === "stopped") f.store.set("stop:owner", true);
      f.store.set(first.reportKey!, earlier);
      const before = f.deliveries.length;
      const stream =
        guard === "restart" ? workerStream(t, f.store, f.worker, f.chat, () => {}) : f.stream;
      await stream.wake();
      f.forceRetryDue();
      await (
        guard === "restart" ? workerStream(t, f.store, f.worker, f.chat, () => {}) : stream
      ).wake();
      const redelivered = f.deliveries
        .slice(before)
        .filter((delivery) => delivery.events[0].reportKey === first.reportKey);
      const old = f.store.get(first.reportKey!)!;
      if (guard === "covered" || guard === "restart") {
        assert.deepEqual(redelivered, []);
        assert.equal(old.phase, "dismissed");
        assert.equal(old.acknowledgement?.kind, "superseded-visible-result");
        assert.equal((f.store.get(old.key) as { phase: string }).phase, "delivered");
      } else {
        if (guard !== "stopped")
          assert.equal(redelivered.length > 0, true, "unproven work is still delivered");
        assert.equal(old.phase, "pending");
        assert.equal(old.acknowledgement, undefined);
      }
    });
  }
});

test("failed budget reads stop at a durable limit and explicit reconciliation preserves stops", async (t) => {
  const f = fixture(t);
  const read = t.mock.method(f.stream, "threadControls", async () => {
    throw new Error("unavailable");
  });
  const event = { workId: "owner", environmentId: "regular", threadId: "worker", runId: "run1" };
  for (let attempt = 0; attempt < RETRY_ATTEMPT_LIMIT; attempt++) {
    await f.stream.inspectBudget(event);
    dueNow(f);
  }
  assert.equal(f.store.get(inspectionKey)?.phase, "exhausted");
  const reads = read.mock.callCount();
  await f.stream.inspectBudget(event);
  assert.equal(read.mock.callCount(), reads);
  f.store.set("stop:owner", true);
  assert.equal(f.stream.retryExhausted().reset, 0);
  f.store.set("stop:owner", false);
  assert.ok(f.stream.retryExhausted().reset > 0);
  assert.equal(f.store.get(inspectionKey)?.phase, "pending");
});

test("native-resume read failures exhaust rather than polling a broken source forever", async (t) => {
  const f = fixture(t);
  f.store.set(inspectionKey, {
    workId: "owner",
    environmentId: "regular",
    threadId: "worker",
    runId: "run1",
    phase: "armed",
    attempts: 0,
    observedAt: "2026-10-25",
  });
  const read = t.mock.method(f.worker, "call", async () => {
    throw Error("unavailable");
  });
  for (let attempt = 0; attempt < RETRY_ATTEMPT_LIMIT; attempt++) {
    const saved = f.store.get(inspectionKey)!;
    f.store.set(inspectionKey, { ...saved, resumeCheckAt: undefined });
    await f.stream.observeNativeResumes();
  }
  assert.equal(f.store.get(inspectionKey)?.phase, "exhausted");
  const count = read.mock.callCount();
  await f.stream.observeNativeResumes();
  assert.equal(read.mock.callCount(), count);
  assert.ok(f.stream.retryExhausted().reset > 0);
  assert.equal(f.store.get(inspectionKey)?.resumeFailures, undefined);
});

test("visible-result failures park without dropping evidence or waking the model repeatedly", async (t) => {
  const f = fixture(t);
  f.setMessages([workerMessage("Saved result")]);
  f.setFactOutage("transport unavailable");
  await f.receive("completed", 1);
  for (let attempt = 0; attempt < RETRY_ATTEMPT_LIMIT; attempt++) {
    for (const row of f.store.db
      .prepare("SELECT key,value FROM settings WHERE key GLOB 'worker-report:*'")
      .all()) {
      const report = JSON.parse(String(row.value));
      if (report.fact)
        f.store.set(String(row.key), {
          ...report,
          fact: { ...report.fact, nextAttemptAt: undefined },
        });
    }
    await f.stream.deliverFacts(f.chat);
  }
  const row = f.store.db
    .prepare(
      "SELECT key,value FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.fact.phase')='exhausted'",
    )
    .get();
  assert.ok(row);
  const saved = JSON.parse(String(row.value));
  assert.equal(saved.terminal.text, "Saved result");
  const attempts = saved.fact.attempts;
  await f.stream.deliverFacts(f.chat);
  const after = JSON.parse(
    String(
      f.store.db.prepare("SELECT value FROM settings WHERE key=?").get(String(row.key))?.value ??
        row.value,
    ),
  );
  assert.equal(after.fact.attempts, attempts);
});

test("an update snapshot follows its native restart edge before observing the cancelled source run", t => {
  const f = fixture(t);
  t.mock.method(f.stream, "wake", async () => {});
  const target = [...f.stream.targets().values()][0];
  f.stream.receive(target, {
    kind: "snapshot", snapshotSequence: 10,
    projection: nativeProjection({ thread: nativeThread("worker"), runs: [
      nativeRun("run1", "worker", "cancelled"),
      nativeRun("resumed", "worker", "starting", { ordinal: 2, userMessageId: "message:restart-continuation:run1", restartContinuationOfRunId: "run1" }),
    ] }),
  });
  const worker = f.store.get("workers:owner", [])[0];
  assert.equal(worker.runId, "resumed");
  assert.equal(worker.status, "starting");
  assert.deepEqual(worker.continuations?.map(link => [link.from, link.to]), [["run1", "resumed"]]);
  assert.equal(f.deliveries.length, 0);
  assert.equal(f.store.all("work", "id=?", "owner")[0].status, "waiting_for_workers");
});

test("a cancelled update source cannot complete or cancel worker ownership before its native successor arrives", t => {
  const f = fixture(t);
  const wake = t.mock.method(f.stream, "wake", async () => {});
  const target = [...f.stream.targets().values()][0];
  f.store.set("chat-update-pause", { environmentId: "regular", runs: [{ threadId: "worker", runId: "run1" }] } as never);
  f.stream.receive(target, { kind: "event", sequence: 1, event: { type: "run.updated", payload: nativeRun("run1", "worker", "cancelled") } } as never);
  assert.equal(f.store.get("workers:owner", [])[0].runId, "run1");
  assert.equal(f.store.get("workers:owner", [])[0].status, "running");
  assert.equal(wake.mock.callCount(), 0);
  assert.equal(f.deliveries.length, 0);
});

test("a closed task's worker left running by a lost final event settles quietly to its real status", async (t) => {
  const f = fixture(t);
  // The task's own row closed while the worker record still says running, so no stream tracks it.
  f.store.put("work", { ...f.store.all("work").find((row) => row.id === "owner")!, status: "completed" });
  const wakes = () =>
    f.store.db.prepare("SELECT COUNT(*) AS n FROM worker_wakes").get() as { n: number };
  const before = wakes().n;
  await f.stream.settleUntrackedWorkers();
  assert.equal(f.store.get("workers:owner")![0].status, "running", "a run still running is left alone");
  f.setStatus("completed");
  await f.stream.settleUntrackedWorkers();
  assert.equal(f.store.get("workers:owner")![0].status, "completed");
  assert.equal(wakes().n, before, "settling a status wakes nothing and delivers nothing");
});

test("a pending result with promised follow-through retains actionable assignment ownership", async (t) => {
  const f = fixture(t);
  f.store.set("task-then:owner", {
    then: "Inspect the result and continue the accepted correction",
    sourceWorkId: "owner",
    recordedAt: "now",
  });
  f.setMessages([workerMessage("Ready for the next authorized step.")]);
  await f.receive("completed", 1);
  f.chat.update("owner", { status: "completed" });
  const event = { ...f.deliveries[0].events[0], key: "follow-through-retry", reportOnly: true };
  const control = f.chat.retainedEventWork(event);
  assert.equal(f.store.get(`report-only:${control.id}`), null);
  assert.equal(f.store.get(`work-source:${control.id}`)?.assignmentWorkId, "owner");
  assert.equal(f.chat.retainedEventWork(event).id, control.id, "the continuation is idempotent");
});

test("conflict news automatically continues current owned work after its conversation turn completed", async (t) => {
  const f = fixture(t);
  const call = f.worker.call;
  t.mock.method(f.worker, "call", async (name: T3ToolName, args: Record<string, unknown>) =>
    name === "t3_queue_list" ? { items: [], nextCursor: null } : call(name, args),
  );
  f.setMessages([workerMessage("PR is prepared; no merge approval.")]);
  await f.receive("completed", 1);
  f.chat.update("owner", { status: "completed" });
  f.store.set("pull-request-cards", [
    {
      id: "github.com/owner/repo#338",
      state: "open",
      mergeState: "DIRTY",
      workId: "owner",
      linkedThreadId: "worker",
      linkedEnvironmentId: "regular",
    },
  ] as never);
  await f.stream.wake();
  const delivery = f.deliveries.find((d) => d.events[0].wakeKey);
  assert.ok(delivery, "conflict news starts a coordinator continuation automatically");
  assert.equal(f.chat.work("owner").status, "waiting_for_workers");
  assert.equal(f.store.get(`work-source:${delivery.control.id}`)?.assignmentWorkId, "owner");
  assert.equal(f.store.get(`report-only:${delivery.control.id}`), null);
  f.chat.synchronized = true;
  f.chat.update(delivery.control.id, { run_id: "conflict-control-run" });
  f.store.set(`work-source:${delivery.control.id}`, {
    ...f.store.get(`work-source:${delivery.control.id}`), runId: "conflict-control-run",
  });
  Object.assign(f.session, { activeRunId: "conflict-control-run", state: "running" });
  f.chat.source({ workId: "owner", sourceWorkId: delivery.control.id, coordinatorRunId: "conflict-control-run" }).assertCurrent();
  assert.match(delivery.events[0].update.reason ?? "", /merge conflicts/);
  assert.match(delivery.events[0].update.guidance ?? "", /never authority to merge/);
  await f.stream.wake();
  assert.equal(f.deliveries.filter((d) => d.events[0].wakeKey).length, 1);
  assert.equal(
    f.calls.some((c) => /merge|launch/.test(c.name)),
    false,
  );
});

for (const boundary of [
  "hold",
  "stop",
  "question",
  "stale-run",
  "old-session",
  "review",
] as const) {
  test(`conflict continuation preserves ${boundary} after a result update`, async (t) => {
    const f = fixture(t);
    const call = f.worker.call;
    t.mock.method(f.worker, "call", async (name: T3ToolName, args: Record<string, unknown>) =>
      name === "t3_queue_list" ? { items: [], nextCursor: null } : call(name, args),
    );
    f.setMessages([workerMessage("PR prepared.")]);
    await f.receive("completed", 1);
    f.chat.update("owner", { status: "completed" });
    if (boundary === "hold")
      f.store.set("ordered-work", {
        version: 1,
        items: [{ id: "hold", workId: "owner", gate: "check", title: "Await approval" }],
      });
    if (boundary === "stop") f.store.set("stop:owner", { requestedAt: "now" });
    if (boundary === "question") f.question();
    if (boundary === "review")
      f.store.set("provider-outcome:owner", {
        status: "completed",
        review: { kind: "decision", needs: "User merge approval" },
      });
    if (boundary === "stale-run") f.setRun("new-native-run");
    if (boundary === "old-session")
      f.store.set("work-source:owner", { ...f.store.get("work-source:owner"), epoch: "old" });
    f.store.set("pull-request-cards", [
      {
        id: "repo#338",
        state: "open",
        mergeState: "DIRTY",
        workId: "owner",
        linkedThreadId: "worker",
        linkedEnvironmentId: "regular",
      },
    ] as never);
    await f.stream.wake();
    await f.stream.wake();
    assert.equal(f.deliveries.filter((d) => d.events[0].wakeKey).length, 0);
    assert.equal(f.chat.work("owner").status, "completed");
    assert.equal(
      f.calls.some((c) => /merge|launch/.test(c.name)),
      false,
    );
  });
}

test("worker start timing reaches the card feed on same-status stream updates", t => {
  const f = fixture(t);
  t.mock.method(f.stream, "wake", async () => {});
  const target = [...f.stream.targets().values()][0];
  const topics: string[] = [];
  f.store.subscribe((table, key) => topics.push(...changeTopics(table, key)));
  const startedAt = "2026-11-02T10:00:27Z";
  const requestedAt = "2026-11-02T10:00:00Z";
  f.stream.receive(target, { kind: "event", sequence: 1, event: {
    type: "run.updated", payload: { id: "run1", threadId: "worker", status: "running", startedAt, requestedAt },
  } } as never);
  const worker = f.store.get("workers:owner", []).find(row => row.runId === "run1");
  assert.equal(worker?.startedAt, startedAt);
  assert.equal(worker?.requestedAt, requestedAt);
  assert.ok(topics.includes("agents"));
  assert.deepEqual(f.store.statement("SELECT key FROM worker_wakes").all(), [], "timing alone does not wake task coordination");
});
