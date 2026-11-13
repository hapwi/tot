import test from "node:test";
import assert from "node:assert/strict";
import { seedTaskEvidence } from "./fixtures/task-evidence.ts";
import { T3 } from "../src/t3.ts";
import type { T3ToolName, T3ToolOutput } from "../src/shared/t3-contracts.ts";
import { isRecord } from "../src/shared/json.ts";
import { Store } from "../src/store.ts";
import { Engine } from "../src/engine.ts";
import { needsWorkVerification, type WorkExecution, workExecution } from "../src/work-execution.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-running-"));
  let store = new Store(dir);
  const calls: { name: T3ToolName; args: Record<string, unknown> }[] = [];
  store.set("discovery", {
    environmentId: "env",
    checkedAt: new Date().toISOString(),
    projects: [{ id: "project" }],
    providers: [
      {
        providerInstanceId: "codex",
        driverKind: "codex",
        canRunChildTask: true,
        models: [{ id: "model" }],
      },
    ],
  });
  store.set("selection", { providerId: "codex", modelId: "model" });
  store.put("coordinators", {
    id: "coord",
    project_id: "scratch",
    title: "Tot",
    thread_id: "parent",
    selection: JSON.stringify({
      scope: "workspace",
      providerId: "codex",
      modelId: "model",
      options: {},
      runtimeMode: "approval-required",
    }),
  });
  const work = {
    id: "original-request-aaa",
    project_id: "__workspace__",
    coordinator_id: "coord",
    thread_id: "parent",
    run_id: "report",
    message_id: "message:thread-send:tot-workers-aaa",
    request: "Fix UI",
    prompt: "",
    status: "waiting_for_workers",
    result: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
  store.put("work", work);
  store.set("work-environment:" + work.id, "env");
  store.set("coordinator-environment:coord", "env");
  store.set("workers:" + work.id, [
    {
      environmentId: "env",
      threadId: "worker",
      runId: "old-worker",
      status: "completed",
      projectId: "project",
      completedAt: "2026-01-01T01:00:00Z",
    },
  ]);
  seedTaskEvidence(store, work.id, store.get(`workers:${work.id}`)![0]);
  store.set("queue", [{ workId: work.id, kind: "request", status: "running" }]);
  store.set("waiting-workers:" + work.id + ":report", true);
  let assessment = true;
  const runs = new Map<string, { status: string; completedAt?: string }>([
    ["report", { status: "interrupted" }],
    ["verified", { status: "completed", completedAt: "2026-01-01T01:05:00Z" }],
    ["new-user", { status: "running" }],
  ]);
  const t3 = new T3({
    get get() {
      return store.get.bind(store);
    },
    set: (key, value) => store.set(key, value),
  });
  store.set("connection", { environmentId: "env", credentialId: "fixture" });
  t.mock.method(t3, "discover", async () => store.get("discovery"));
  type Call = (name: T3ToolName, args: Record<string, unknown>) => Promise<unknown>;
  let handler: Call = async (name, args) => {
    calls.push({ name, args });
    if (name === "list_thread_pull_requests") return { pullRequests: [] };
    if (name === "t3_thread_wait") return runs.get(String(args.runId)) ?? { status: "completed" };
    if (name === "t3_thread_send")
      return {
        runId: "new-user",
        messageId: args.clientRequestId,
        status: "running",
        delivery: "steered",
      };
    if (name === "t3_thread_read" && args.threadId === "worker")
      return {
        thread: { projectId: "project", latestRunId: "new-worker" },
        recentRuns: [
          { runId: "old-worker", status: "completed", completedAt: "2026-01-01T01:00:00Z" },
          { runId: "new-worker", status: "running" },
        ],
        items: [],
      };
    if (name === "t3_thread_read")
      return {
        thread: { projectId: "scratch", latestRunId: "new-user" },
        recentRuns: [...runs].map(([runId, value]) => ({ runId, ...value })),
        items: assessment
          ? [
              {
                itemId: "verified-result",
                position: 10,
                createdBy: "agent",
                type: "assistant_message",
                runId: "verified",
                updatedAt: "2026-01-01T01:05:00Z",
                text: `UI delivered. <tot-outcome work-id="${work.id}" status="completed">Served checks passed</tot-outcome>`,
              },
            ]
          : [],
        hasMore: false,
      };
    throw Error(name);
  };
  t.mock.method(t3, "call", (name: T3ToolName, args: Record<string, unknown>) =>
    handler(name, args),
  );
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    get store() {
      return store;
    },
    t3,
    get call() {
      return handler;
    },
    setCall(next: Call) {
      handler = next;
    },
    calls,
    work,
    runs,
    noAssessment() {
      assessment = false;
    },
    reopen() {
      store.close();
      store = new Store(dir);
    },
  };
}

test("completed scoped assessment is recovered before interrupted duplicate report, never adopts the new worker/run", async (t) => {
  const f = fixture(t);
  let e = new Engine(f.store, f.t3);
  e.stopped = true;
  assert.equal(await e.readWork(e.work(f.work.id)), "completed");
  assert.equal(e.work(f.work.id).run_id, "verified");
  assert.equal(f.store.get(`workers:${f.work.id}`, [])[0].runId, "old-worker");
  assert.equal(f.store.get("queue", [])[0].status, "completed");
  f.reopen();
  e = new Engine(f.store, f.t3);
  await e.readWork(e.work(f.work.id));
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_send").length, 0);
  assert.equal(f.store.all("messages").length, 1);
});

test("idle pending report, real execution, questions and unknown status are distinct", () => {
  const work = {
    status: "waiting_for_workers",
    run_id: "report",
    workers: [{ runId: "old", status: "completed" }],
  };
  assert.equal(workExecution(work, { runId: "report", status: "interrupted" }).phase, "idle");
  assert.equal(
    workExecution(
      { ...work, workers: [{ runId: "new", status: "running" }] },
      { runId: "report", status: "completed" },
    ).phase,
    "running",
  );
  assert.equal(workExecution(work, { runId: "report", status: "waiting" }).phase, "waiting");
  assert.equal(workExecution(work, { runId: "report", status: "unverified" }).phase, "unknown");
  assert.equal(workExecution(work, { runId: "unrelated", status: "running" }).coordinator, null);
  assert.equal(
    workExecution({ ...work, status: "recovering", workers: [{ status: "unverified" }] }).phase,
    "unknown",
  );
});

test("intake delivers B upstream before its ACK while A remains active, without polling or interrupt", async (t) => {
  const f = fixture(t);
  const e = new Engine(f.store, f.t3);
  f.noAssessment();
  f.runs.set("report", { status: "running" });
  const id = "new-user-request-bbb";
  let accept!: () => void;
  const gate = new Promise<void>((resolve) => {
    accept = resolve;
  });
  const upstream: Partial<T3ToolOutput<"t3_thread_read">["items"][number]>[] = [];
  const call = f.call;
  f.setCall(async (name, args) => {
    if (name === "t3_thread_read" && args.view === "messages")
      return {
        thread: { threadId: "parent", activeRunId: "report" },
        items: upstream,
        recentRuns: [{ runId: "report", status: "running" }],
        hasMore: false,
      };
    if (name !== "t3_thread_send") return call(name, args);
    assert.equal(args.mode, "auto");
    assert.equal(args.threadId, "parent");
    assert.ok(f.store.all("messages", "id=?", id)[0]);
    assert.ok(typeof args.clientRequestId === "string" && typeof args.message === "string");
    upstream.push({
      itemId: "user-input:" + id,
      messageId: args.clientRequestId,
      createdBy: "user",
      type: "user_message",
      text: args.message,
      runId: "report",
    });
    await gate;
    return { runId: "report", messageId: id, status: "running", delivery: "steered" };
  });
  await e.submit("New independent question", id);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(upstream.length, 1);
  assert.match(upstream[0].text ?? "", /New independent question/);
  assert.equal(f.store.get(`send-intent:${id}`)?.phase, "sending");
  assert.equal(e.work(id).run_id, null);
  assert.equal(f.runs.get("report")?.status, "running");
  assert.equal(
    f.calls.length,
    0,
    "no timeline scan, wait, discovery or interrupt ahead of native send",
  );
  const timeline = await e.timeline("parent", "messages");
  assert.equal(
    timeline.items[0].messageId,
    id,
    "the upstream timeline contains B before ACK and before A finishes",
  );
  assert.equal(timeline.items[0].runId, "report");
  assert.equal(timeline.thread.activeRunId, "report");
  e.stopped = true;
  accept();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(e.work(id).run_id, "report");
  assert.equal(f.store.get(`send-intent:${id}`)?.delivery, "steered");
  assert.equal(e.work(f.work.id).run_id, "report");
});

test("lost text ACK is reconciled from the exact upstream input after restart without a second send", async (t) => {
  const f = fixture(t);
  let e = new Engine(f.store, f.t3);
  e.stopped = true;
  const id = "lost-ack-request-bbb";
  await e.submit("Retain exact input", id);
  const call = f.call;
  const captured: { upstream?: Partial<T3ToolOutput<"t3_thread_read">["items"][number]> } = {};
  f.setCall(async (name, args) => {
    if (name === "t3_thread_send") {
      assert.ok(typeof args.message === "string");
      captured.upstream = {
        createdBy: "user",
        type: "user_message",
        text: args.message,
        runId: "report",
        messageId: id,
      };
      throw new Error("ACK transport lost");
    }
    if (name === "t3_thread_read" && args.threadId === "parent")
      return { items: [captured.upstream], hasMore: false };
    return call(name, args);
  });
  await assert.rejects(e.reconcileSend(e.work(id)), /ACK transport lost/);
  f.reopen();
  e = new Engine(f.store, f.t3);
  e.stopped = true;
  await e.reconcileSend(e.work(id));
  assert.equal(e.work(id).run_id, "report");
  assert.equal(f.store.get(`send-intent:${id}`)?.phase, "accepted");
  assert.equal(f.store.all("messages", "id=?", id).length, 1);
  await assert.rejects(e.submit("Different input", id), /different text/);
});

test("shared steered run never backfills an ambiguous handoff onto another request", async (t) => {
  const f = fixture(t);
  const e = new Engine(f.store, f.t3);
  e.stopped = true;
  f.store.put("work", { ...f.work, id: "independent-request-bbb", run_id: "later-report" });
  f.store.set("work-runs:independent-request-bbb", ["report", "later-report"]);
  f.store.set("worker-discovery:" + f.work.id, null);
  const call = f.call;
  f.setCall(async (name, args) => {
    const result = await call(name, args);
    if (name === "t3_thread_read" && args.threadId === "parent" && isRecord(result))
      result.items = [
        {
          type: "dynamic_tool",
          runId: "report",
          text: JSON.stringify({
            toolName: "t3-code.t3_thread_send",
            input: { threadId: "worker" },
            output: { threadId: "worker", runId: "old-worker" },
          }),
        },
      ];
    return result;
  });
  await e.restoreReferences();
  assert.equal(f.store.get("workers:independent-request-bbb", []).length, 0);
  assert.equal(f.store.get(`workers:${f.work.id}`, [])[0].runId, "old-worker");
});

test("an interrupted report retries only reporting and deduplicates across restart", async (t) => {
  const f = fixture(t);
  f.noAssessment();
  let e = new Engine(f.store, f.t3);
  e.stopped = true;
  f.store.set("completion-run:parent:report", { deliveryKey: "earlier-delivery" });
  assert.equal(await e.readWork(e.work(f.work.id)), "running");
  const reportRun = e.work(f.work.id).run_id;
  assert.equal(reportRun, "new-user");
  assert.equal(f.calls.filter((call) => call.name === "t3_thread_send").length, 1);
  f.reopen();
  e = new Engine(f.store, f.t3);
  e.stopped = true;
  await e.readWork(e.work(f.work.id));
  assert.equal(f.calls.filter((call) => call.name === "t3_thread_send").length, 1);
  assert.equal(f.calls.filter((call) => /interrupt|launch/.test(call.name)).length, 0);
});

test("uncertain attachment delivery retains its snapshot and refuses an unsafe second send", async (t) => {
  const f = fixture(t);
  f.noAssessment();
  let e = new Engine(f.store, f.t3);
  e.stopped = true;
  const id = "photo-followup-request-bbb";
  f.store.set("photo:image", {
    id: "image",
    attachmentId: "supported-attachment",
    type: "image",
    name: "fixture.png",
    mimeType: "image/png",
    sizeBytes: 100,
    uploadedAt: Date.now(),
    credentialId: "fixture",
  });
  await e.submit("Keep the image caption", id, ["image"]);
  const call = f.call;
  let sends = 0;
  f.setCall(async (name, args) => {
    if (name !== "t3_thread_send_attachments") return call(name, args);
    sends++;
    assert.equal(args.threadId, "parent");
    assert.ok(Array.isArray(args.attachments) && isRecord(args.attachments[0]));
    assert.equal(args.attachments[0].id, "supported-attachment");
    assert.ok(typeof args.message === "string");
    assert.match(args.message, /Keep the image caption/);
    throw new Error("Attachment ACK lost");
  });
  await assert.rejects(e.reconcileSend(e.work(id)), /Attachment ACK lost/);
  f.reopen();
  e = new Engine(f.store, f.t3);
  e.stopped = true;
  await assert.rejects(e.reconcileSend(e.work(id)), /no retry key/);
  assert.equal(sends, 1);
  assert.deepEqual(f.store.get("message-photos:" + id), ["image"]);
  assert.equal(f.store.all("messages", "id=?", id)[0].text, "Keep the image caption");
});

test("providers without verified native steering use an explicit queue, never restart fallback", async (t) => {
  const f = fixture(t);
  const e = new Engine(f.store, f.t3);
  e.stopped = true;
  const discovery = f.store.get("discovery");
  assert.ok(discovery);
  discovery.providers[0].driverKind = "other-provider";
  f.store.set("discovery", discovery);
  const call = f.call;
  f.setCall(async (name, args) => {
    const result = await call(name, args);
    return name === "t3_thread_send" && isRecord(result)
      ? { ...result, status: "queued", delivery: "queued" }
      : result;
  });
  const id = "unsupported-followup-bbb";
  await e.submit("Queue without interrupting", id);
  await e.reconcileSend(e.work(id));
  const send = f.calls.find((call) => call.name === "t3_thread_send");
  assert.ok(send);
  assert.equal(send.args.mode, "queue");
  assert.match(f.store.get(`send-intent:${id}`)?.reason ?? "", /without interrupting/);
  assert.equal(f.calls.filter((call) => /interrupt|restart/.test(call.name)).length, 0);
  f.store.set("photo:image", {
    id: "image",
    attachmentId: "supported-attachment",
    type: "image",
    name: "fixture.png",
    mimeType: "image/png",
    sizeBytes: 100,
    uploadedAt: Date.now(),
    credentialId: "fixture",
  });
  const photoId = "unsupported-photo-bbb";
  await e.submit("Retain my photo", photoId, ["image"]);
  await assert.rejects(e.reconcileSend(e.work(photoId)), /attachment send only supports auto/);
  assert.equal(f.store.get(`send-intent:${photoId}`)?.phase, "unconfirmed");
  assert.equal(f.calls.filter((call) => call.name === "t3_thread_send_attachments").length, 0);
});

test("normal send uses its authoritative ACK as the initial run observation", async (t) => {
  const f = fixture(t);
  const e = new Engine(f.store, f.t3);
  e.stopped = true;
  const id = "normal-send-status-bbb";
  await e.submit("An ordinary followup", id);
  let release!: () => void;
  const ack = new Promise<void>((resolve) => {
    release = resolve;
  });
  const call = f.call;
  f.setCall(async (name, args) => {
    if (name === "t3_thread_send") await ack;
    return call(name, args);
  });
  const pending = e.reconcileSend(e.work(id));
  await new Promise<void>((resolve) => setImmediate(resolve));
  const sending = workExecution(e.work(id), f.store.get(`run-state:${id}`));
  assert.equal(e.work(id).status, "sending");
  assert.equal(sending.phase, "unknown", "no execution is invented while the send is pending");
  assert.equal(needsWorkVerification({ ...e.work(id), execution: sending }), false);
  release();
  await pending;
  const accepted = workExecution(e.work(id), f.store.get(`run-state:${id}`));
  assert.equal(
    accepted.phase,
    "running",
    "the exact acknowledged native run is already authoritative before the first read",
  );
  assert.ok(accepted.coordinator);
  assert.equal(accepted.coordinator.runId, "new-user");
});

test("routine local intake is quiet but real verification and recovery remain visible", () => {
  const notice = (
    work: {
      status: string;
      run_id?: string | null;
      workers?: {
        runId?: string | null;
        status: string;
        purpose?: "request" | "report";
        observedAt?: string;
      }[];
    } & { execution?: WorkExecution; observation?: Parameters<typeof workExecution>[1] },
  ) => needsWorkVerification({ ...work, execution: workExecution(work, work.observation) });
  for (const status of ["saved", "sending", "queued"]) assert.equal(notice({ status }), false);
  assert.equal(notice({ status: "running", run_id: "saved-run" }), true);
  assert.equal(notice({ status: "recovering" }), true);
  assert.equal(
    notice({
      status: "running",
      run_id: "saved-run",
      observation: { runId: "saved-run", status: "unverified" },
    }),
    true,
  );
  assert.equal(notice({ status: "queued", workers: [{ status: "unverified" }] }), true);
  const queued = {
    status: "queued",
    run_id: "accepted",
    observation: { runId: "accepted", status: "queued" },
  };
  assert.equal(notice(queued), false);
  assert.equal(workExecution(queued, queued.observation).phase, "queued");
  const waiting = {
    status: "waiting",
    run_id: "question",
    observation: { runId: "question", status: "waiting" },
  };
  assert.equal(workExecution(waiting, waiting.observation).phase, "waiting");
});

test("a send recovered after restart remains visibly unconfirmed during upstream reconciliation", async (t) => {
  const f = fixture(t);
  const e = new Engine(f.store, f.t3);
  e.update(f.work.id, { run_id: null, status: "sending", credential_id: "fixture" });
  f.store.set("workers:" + f.work.id, []);
  let failRead!: (reason?: unknown) => void;
  const gate = new Promise<void>((resolve, reject) => {
    failRead = reject;
  });
  f.setCall(async (name) => {
    assert.equal(name, "t3_thread_read");
    return gate;
  });
  e.watch(f.work.id);
  await new Promise<void>((resolve) => setImmediate(resolve));
  e.stopped = true;
  const work = e.work(f.work.id);
  const visible = needsWorkVerification({ ...work, execution: workExecution(work) });
  failRead(new Error("Controlled reconciliation unavailable"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(
    visible,
    true,
    "a previous uncertain RPC attempt is verification, not fresh local intake",
  );
});

test("legacy completion without a queue still requires exact-run check evidence", async (t) => {
  const f = fixture(t);
  f.store.set("queue", []);
  seedTaskEvidence(f.store, f.work.id, f.store.get(`workers:${f.work.id}`)![0], [
    { command: "focused check", result: "not-run" },
  ]);
  const engine = new Engine(f.store, f.t3);
  engine.stopped = true;
  assert.equal(await engine.readWork(engine.work(f.work.id)), "blocked");
  assert.match(engine.work(f.work.id).result!, /executed passing check/);
});
