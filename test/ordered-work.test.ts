import { requestProgress } from "../src/request-owner.ts";
import { isRecord } from "../src/shared/json.ts";
import { T3 } from "../src/t3.ts";
import type { T3ToolName } from "../src/shared/t3-contracts.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import type { WorkRow } from "../src/shared/records.ts";
import type { OrderedContinuationEvent } from "../src/shared/task-records.ts";
import type { TotToolArguments } from "../src/shared/tool-contracts.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import {
  OrderedFollowThrough,
  orderedWork,
  orderedWorkSummary,
  readOrderedWork,
  updateOrderedWork,
  assertOrderedContinuation,
  bindOrderedContinuation,
  stopOrderedWork,
} from "../src/ordered-work.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { prepareDeveloperBrief } from "../src/chat/developer-brief.ts";
import { WorkerMcp } from "../src/chat/worker-mcp.ts";
import { WorkerStream } from "../src/provider/worker-stream.ts";
import { providerInstructions } from "../src/provider/instructions.ts";
import { writeSessionInstructions } from "../src/chat/session-instructions.ts";
import { readFileSync } from "node:fs";

const alpha3Thread = "mcp:2b6f0d02-7d0b-458a-bee3-dd971e8dc124";
const devThread = "mcp:da4bc02c-7ace-4193-b1ea-68c2e86c77d2";
const request =
  "Ship alpha3 first, then check whether I am ready for the isolated dev/hot-reload/reset/preview task. Keep that worker stopped and hold README and distribution.";
type TaskInput = NonNullable<TotToolArguments["tot_followthrough"]["items"]>[number];
const task = (
  id: string,
  gate: TaskInput["gate"] = "continue",
  workId: string | null = null,
): TaskInput => ({
  id,
  title: id,
  request: `Complete ${id}`,
  finishCriteria: `Verified ${id} result`,
  completion: "outcome",
  gate,
  ...(workId ? { workId } : {}),
});

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-ordered-"));
  let store = new Store(directory);
  let closeChat = () => {};
  t.after(() => {
    closeChat();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const source: WorkRow = {
    message_id: null,
    credential_id: null,
    result: null,
    error: null,
    id: "user",
    project_id: "__workspace__",
    coordinator_id: "tot-t3:chat",
    request,
    prompt: "",
    status: "completed",
    thread_id: "main",
    run_id: "user-run",
    activity: "[]",
    created_at: "2026-10-19T00:00:00Z",
    updated_at: "2026-10-19T00:00:00Z",
  };
  store.set("connection", { environmentId: "regular" });
  store.set("discovery", { projects: [{ id: "tot", workspaceRoot: "/tot" }] });
  store.put("work", source);
  store.set("work-source:user", {
    backend: "tot-t3",
    sessionId: "chat",
    epoch: "epoch",
    environmentId: "native",
    threadId: "main",
    runId: "user-run",
  });
  function accepted(id: string, threadId: string, status = "completed") {
    store.put("work", { ...source, id, request: id, status, created_at: "2026-10-18T00:00:00Z" });
    store.set(`work-source:${id}`, store.get("work-source:user"));
    store.set(`work-worker-environment:${id}`, "regular");
    store.set(`workers:${id}`, [
      { environmentId: "regular", projectId: "tot", threadId, runId: `${id}-run`, status },
    ]);
  }
  accepted("alpha3", alpha3Thread);
  accepted("dev", devThread, "interrupted");
  store.set("stop:dev", { completed: true });
  store.set("provider-outcome:alpha3", {
    status: "completed",
    evidence: "Exact result inspected.",
  });
  const session: ChatProviderSession = {
    backend: "tot-t3",
    projectId: "tot",
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelId: "fixture",
      modelTitle: "Fixture",
    },
    createdAt: source.created_at,
    updatedAt: source.updated_at,
    id: "chat",
    epoch: "epoch",
    environmentId: "native",
    threadId: "main",
    state: "idle",
  };
  const deliveries: { control: WorkRow; events: OrderedContinuationEvent[] }[] = [],
    calls: { name: T3ToolName; input: Record<string, unknown> }[] = [];
  let lost = false,
    afterRead: (() => void) | null = null;
  type Page = {
    thread: {
      threadId: string;
      projectId: string;
      latestRunId: string;
      activeRunId: string | null;
      pendingRequestCount: number;
    };
    recentRuns: { runId: string; status: string }[];
  };
  const pages = new Map<string, Page>([
    [
      alpha3Thread,
      {
        thread: {
          threadId: alpha3Thread,
          projectId: "tot",
          latestRunId: "alpha3-run",
          activeRunId: null,
          pendingRequestCount: 0,
        },
        recentRuns: [{ runId: "alpha3-run", status: "completed" }],
      },
    ],
  ]);
  const worker = new T3({
    get get() {
      return store.get.bind(store);
    },
    set: (key, value) => store.set(key, value),
  });
  t.mock.method(worker, "call", async (name: T3ToolName, input: Record<string, unknown>) => {
    calls.push({ name, input });
    if (name === "t3_project_read") return { id: "tot", workspaceRoot: "/tot" };
    if (name === "t3_thread_read") {
      assert.ok(typeof input.threadId === "string");
      const page = pages.get(input.threadId);
      afterRead?.();
      return page;
    }
    if (name === "t3_pending_request_list") return { requestIds: [] };
    if (name === "t3_queue_list") return { items: [], nextCursor: null };
    throw Error(name);
  });
  const chat = new T3ChatCoordinator(store, worker, directory, "http://127.0.0.1:4317", () => {});
  closeChat = () => chat.close();
  t.mock.method(chat, "session", () => session);
  t.mock.method(chat, "active", () => true);
  t.mock.method(chat, "refreshInstructions", async () => {});
  t.mock.method(chat, "pending", () => []);
  t.mock.method(chat, "source", () => ({
    assertCurrent() {},
    verify: async () => ({ thread: { runtimeMode: "full-access" }, provenance: {} }),
  }));
  t.mock.method(chat, "dispatch", async (control: WorkRow, events: OrderedContinuationEvent[]) => {
    deliveries.push({ control, events });
    const delivery = orderedWork(store).items.find(
      (item) => item.id === events[0].itemId,
    )?.delivery;
    assert.ok(delivery);
    store.set(`provider-input:${delivery.inputId}`, {
      id: delivery.inputId,
      workId: control.id,
      phase: lost ? "uncertain" : "accepted",
    });
    if (lost) throw Error("Acknowledgement lost");
  });
  const service = () => new OrderedFollowThrough(store, worker, chat);
  const update = (items: TaskInput[]) =>
    updateOrderedWork(store, source, {
      version: orderedWork(store).version,
      evidence: request,
      items,
    });
  const ship = () => {
    store.set("release-events", [{ id: "release", workId: "alpha3", status: "shipped" }]);
    store.set("release-source:release", {
      environmentId: "regular",
      threadId: alpha3Thread,
      runId: "alpha3-run",
      verification: "github_default_branch_and_package_version",
    });
  };
  return {
    get store() {
      return store;
    },
    source,
    chat,
    worker,
    session,
    deliveries,
    calls,
    pages,
    service,
    update,
    ship,
    accepted,
    lose() {
      lost = true;
    },
    afterRead(fn: (() => void) | null) {
      afterRead = fn;
    },
    restart() {
      store.close();
      store = new Store(directory);
      chat.store = store;
    },
    directory,
  };
}

test("alpha3 verified shipment surfaces stopped isolated development once across wakes and restart; held scope survives", async (t) => {
  const f = fixture(t);
  f.update([
    { ...task("alpha3", "continue", "alpha3"), completion: "shipment" },
    {
      ...task("dev", "stopped", "dev"),
      request: "Isolated dev/hot-reload/reset/preview in feat/isolated-tot-dev",
    },
    task("README", "deferred"),
    task("distribution", "deferred"),
  ]);
  await f.service().pump();
  assert.equal(f.deliveries.length, 0);
  f.ship();
  const stream = new WorkerStream(f.store, f.worker, f.chat, () => {});
  stream.followthrough = f.service();
  // Follow-through does not require a worker stream pairing or an executing model.
  await stream.wake();
  assert.equal(f.deliveries.length, 1);
  assert.deepEqual(
    f.deliveries[0].events.map(({ kind, itemId, action, workId }) => ({
      kind,
      itemId,
      action,
      workId,
    })),
    [{ kind: "ordered-next", itemId: "dev", action: "ask", workId: "dev" }],
  );
  assert.equal(f.store.get("workers:dev")![0].threadId, devThread);
  assert.equal(f.store.get("stop:dev")!.completed, true);
  assert.equal(f.deliveries[0].events[0].prerequisite!.title, "alpha3");
  assert.throws(() => assertOrderedContinuation(f.store, f.deliveries[0].control.id), /stopped/);
  f.restart();
  await f.service().pump();
  await f.service().pump();
  assert.equal(f.deliveries.length, 1);
  assert.deepEqual(
    orderedWork(f.store).items.map((item) => [item.id, item.gate]),
    [
      ["alpha3", "continue"],
      ["dev", "stopped"],
      ["README", "deferred"],
      ["distribution", "deferred"],
    ],
  );
  assert.equal(f.calls.filter((call) => call.input.threadId === devThread).length, 0);
});

test("reordering and cancellation change the next action without dropping deferred scope", async (t) => {
  const f = fixture(t);
  f.update([task("first", "deferred"), task("second"), task("held", "deferred")]);
  await f.service().pump();
  assert.equal(f.deliveries.length, 0);
  f.update([task("second"), task("first", "deferred"), task("held", "deferred")]);
  await f.service().pump();
  assert.equal(f.deliveries[0].events[0].itemId, "second");
  assert.equal(f.deliveries[0].events[0].action, "continue");
  f.update([task("second", "cancelled"), task("first", "check"), task("held", "deferred")]);
  assert.throws(() => assertOrderedContinuation(f.store, f.deliveries[0].control.id), /changed/);
  await f.service().pump();
  assert.deepEqual(
    f.deliveries.map((d) => [d.events[0].itemId, d.events[0].action]),
    [
      ["second", "continue"],
      ["first", "ask"],
    ],
  );
  assert.throws(
    () => f.update([task("first", "check")]),
    /Keep unfinished scope and retained history/,
  );
  assert.equal(orderedWork(f.store).items.length, 3);
});

test("an isolated stop stays quiet; a prerequisite can make it ready to discuss, never ready to restart", async (t) => {
  const f = fixture(t);
  f.update([task("dev", "continue", "dev")]);
  assert.equal(orderedWork(f.store).items[0].gate, "stopped");
  await f.service().pump();
  assert.equal(f.deliveries.length, 0);
  f.update([task("alpha3", "continue", "alpha3"), task("dev", "continue", "dev")]);
  await f.service().pump();
  assert.equal(f.deliveries[0].events[0].action, "ask");
  assert.equal(f.store.get("stop:dev")!.completed, true);
});

test("an accepted owner bound during prerequisite verification is never overwritten or launched again", async (t) => {
  const f = fixture(t);
  f.update([task("alpha3", "continue", "alpha3"), task("next"), task("README", "deferred")]);
  f.accepted("accepted-next", "accepted-next-thread", "running");
  const version = orderedWork(f.store).version;
  f.afterRead(() => {
    f.afterRead(null);
    bindOrderedContinuation(f.store, "user", "accepted-next");
    assert.equal(orderedWork(f.store).version, version);
  });
  await f.service().pump();
  const plan = orderedWork(f.store);
  assert.equal(plan.items[1].workId, "accepted-next");
  assert.equal(plan.items[2].gate, "deferred");
  assert.equal(f.deliveries.length, 0);
});

test("terminal turns, unverified shipments, newer runs, questions and queued follow-ups cannot satisfy prerequisites", async (t) => {
  for (const condition of [
    "no-assessment",
    "coordinator-response",
    "shipment",
    "new-run",
    "active-run",
    "question",
    "saved-question",
    "queue",
    "failed-run",
    "unfinished-part",
    "stopped-run",
  ])
    await t.test(condition, async (t) => {
      const f = fixture(t);
      f.update([task("alpha3", "continue", "alpha3"), task("next", "check")]);
      const page = f.pages.get(alpha3Thread);
      assert.ok(page);
      if (condition === "no-assessment" || condition === "coordinator-response")
        f.store.set("provider-outcome:alpha3", null);
      if (condition === "coordinator-response")
        f.store.set("queue", [
          { workId: "alpha3", status: "completed", completion: "coordinator_response" },
        ]);
      if (condition === "shipment") f.store.set("release-required:alpha3", true);
      if (condition === "new-run") page.thread.latestRunId = "iphone-icon-investigation";
      if (condition === "active-run") page.thread.activeRunId = "iphone-icon-investigation";
      if (condition === "question") page.thread.pendingRequestCount = 1;
      if (condition === "saved-question")
        f.store.set("pending-input-records", [
          { environmentId: "regular", threadId: alpha3Thread, status: "unverified" },
        ]);
      if (condition === "queue") {
        const call = f.worker.call;
        t.mock.method(f.worker, "call", (name: T3ToolName, args: Record<string, unknown>) =>
          name === "t3_queue_list" ? { items: [{ id: "queued" }] } : call(name, args),
        );
      }
      if (condition === "failed-run") page.recentRuns[0].status = "failed";
      if (condition === "unfinished-part")
        f.store.set("goal:alpha3", { parts: [{ state: "local-review" }] });
      if (condition === "stopped-run") f.store.set("stopped-run:alpha3-run", true);
      await f.service().pump();
      assert.equal(
        f.deliveries.some((d) => d.events[0].itemId === "next"),
        false,
      );
      f.store.set("provider-outcome:alpha3", { status: "completed" });
      f.store.set("queue", []);
      f.store.set("release-required:alpha3", false);
      f.store.set("pending-input-records", []);
      f.store.set("goal:alpha3", null);
      f.store.set("stopped-run:alpha3-run", false);
      Object.assign(page.thread, {
        latestRunId: "alpha3-run",
        activeRunId: null,
        pendingRequestCount: 0,
      });
      page.recentRuns[0].status = "completed";
      if (condition === "queue")
        t.mock.method(f.worker, "call", async (name: T3ToolName) =>
          name === "t3_thread_read"
            ? page
            : name === "t3_queue_list"
              ? { items: [] }
              : { requestIds: [] },
        );
      await f.service().pump();
      assert.equal(f.deliveries.at(-1)!.events[0].itemId, "next");
    });
});

test("priority steering during verification and stops revoke continuation durably", async (t) => {
  const f = fixture(t);
  f.update([task("alpha3", "continue", "alpha3"), task("next")]);
  f.afterRead(() => {
    f.store.put("work", {
      ...f.source,
      id: "steering",
      request: "Stop and do something else first",
      status: "running",
      created_at: "2026-10-19T01:00:00Z",
    });
  });
  await f.service().pump();
  assert.equal(f.deliveries.length, 0);
  f.afterRead(null);
  f.store.put("work", {
    ...f.source,
    id: "steering",
    request: "Stop and do something else first",
    status: "completed",
    created_at: "2026-10-19T01:00:00Z",
  });
  f.update([task("alpha3", "continue", "alpha3"), task("next", "check")]);
  await f.service().pump();
  assert.equal(f.deliveries[0].events[0].action, "ask");
  stopOrderedWork(f.store, f.deliveries[0].control.id);
  f.restart();
  assert.equal(orderedWork(f.store).items[1].gate, "stopped");
  assert.throws(() => assertOrderedContinuation(f.store, f.deliveries[0].control.id), /stopped/);
});

test("uncertain dispatch and a crash before input preparation reuse durable delivery identities", async (t) => {
  const f = fixture(t);
  f.update([task("next", "check")]);
  f.lose();
  await f.service().pump();
  f.restart();
  await f.service().pump();
  assert.equal(f.deliveries.length, 1);
  assert.equal(orderedWork(f.store).items[0].delivery!.phase, "uncertain");
  const g = fixture(t);
  g.update([task("next", "check")]);
  t.mock.method(g.chat, "dispatch", async () => {
    throw Error("Crash before input preparation");
  });
  await g.service().pump();
  const plan = orderedWork(g.store);
  plan.items[0].delivery!.phase = "dispatching";
  g.store.set("ordered-work", plan);
  const retried: { delivery?: { control: WorkRow; events: OrderedContinuationEvent[] } } = {};
  t.mock.method(
    g.chat,
    "dispatch",
    async (control: WorkRow, events: OrderedContinuationEvent[]) => {
      retried.delivery = { control, events };
    },
  );
  g.restart();
  for (const row of g.store.db
    .prepare("SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:ordered-*'")
    .all()) {
    const wake = JSON.parse(String(row.value));
    g.store.set(String(row.key), { ...wake, nextAttemptAt: "2000-01-01T00:00:00Z" });
  }
  await g.service().pump();
  assert.ok(retried.delivery);
  assert.equal(retried.delivery.control.id, plan.items[0].delivery!.controlWorkId);
  assert.equal(retried.delivery.events[0].itemId, "next");
});

test("a confirmed native notification rejection retries the same delivery through existing recovery receipts", async (t) => {
  const f = fixture(t);
  f.update([task("next", "check")]);
  await f.service().pump();
  const receipt = orderedWork(f.store).items[0].delivery;
  assert.ok(receipt);
  f.store.set(`provider-input:${receipt.inputId}`, {
    phase: "rejected",
    rejection: "empty-worker-notification",
  });
  await f.service().pump();
  await f.service().pump();
  assert.equal(f.deliveries.length, 2);
  assert.equal(f.deliveries[0].control.id, f.deliveries[1].control.id);
  assert.deepEqual(f.deliveries[0].events, f.deliveries[1].events);
  const wake = f.store.db
    .prepare("SELECT value FROM worker_wakes WHERE key LIKE 'worker-wake:ordered-%'")
    .get();
  assert.ok(wake);
  assert.equal(JSON.parse(String(wake.value)).inputId, receipt.inputId);
  assert.equal(JSON.parse(String(wake.value)).phase, "accepted");
});

test("the live tool saves exact user ordering idempotently; notification authority cannot rewrite it", async (t) => {
  const f = fixture(t);
  Object.assign(f.session, { activeInputId: "user" });
  f.store.set("provider-input:user", { workId: "user" });
  const input = { version: 0, evidence: request, items: [task("next", "check")] };
  const receipt = await f.chat.tool("chat", "tot_followthrough", input);
  assert.ok(receipt && typeof receipt === "object" && "version" in receipt);
  assert.equal(receipt.version, 1);
  assert.deepEqual(await f.chat.tool("chat", "tot_followthrough", input), receipt);
  await assert.rejects(
    f.chat.tool("chat", "tot_followthrough", { ...input, items: [task("other")] }),
    /different content/,
  );
  await assert.rejects(
    f.chat.tool("chat", "tot_followthrough", {
      ...input,
      version: 1,
      evidence: "Invented authorization",
    }),
    /exact words/,
  );
  await f.service().pump();
  const control = f.deliveries[0].control;
  f.store.put("work", { ...control, run_id: "notice-run", status: "running" });
  f.session.activeInputId = "notice";
  f.store.set("provider-input:notice", { workId: control.id });
  await assert.rejects(
    f.chat.tool("chat", "tot_followthrough", {
      version: 1,
      evidence: request,
      items: [task("next")],
    }),
    /current user/,
  );
  const saved = await f.chat.tool("chat", "tot_followthrough", {});
  assert.ok(
    saved &&
      typeof saved === "object" &&
      "items" in saved &&
      Array.isArray(saved.items) &&
      saved.items.every(isRecord),
  );
  assert.equal(saved.items[0].gate, "check");
});

test("readiness cannot launch a worker; authorized continuation keeps the accepted goal owner", async (t) => {
  const f = fixture(t);
  f.update([task("next", "check")]);
  await f.service().pump();
  const bridge = new WorkerMcp(f.chat);
  bridge.tools = async () => [{ name: "t3_thread_launch" }, { name: "orchestrator_capabilities" }];
  let routed = 0;
  f.worker.rpc = async () => {
    routed++;
    return {
      structuredContent: {
        threadId: "new-worker",
        runId: "new-run",
        projectId: "tot",
        status: "running",
      },
    };
  };
  const binding = (control: WorkRow) => ({
    workId: control.id,
    sourceWorkId: control.id,
    coordinatorRunId: "control-run",
  });
  await assert.rejects(
    bridge.call(binding(f.deliveries[0].control), "t3_thread_launch", {
      projectId: "tot",
      message: "Do next",
    }),
    /stopped/,
  );
  assert.equal(routed, 0);
  f.update([task("next")]);
  await f.service().pump();
  f.chat.modelSelection = () => ({ instanceId: "codex", model: "model", options: [] });
  f.session.selection = { ...f.session.selection, runtimeMode: "full-access" };
  const call = f.worker.call;
  t.mock.method(f.worker, "call", (name: T3ToolName, args: Record<string, unknown>) =>
    name === "orchestrator_capabilities" ? { runtimeMode: "full-access" } : call(name, args),
  );
  const control = f.deliveries.at(-1)!.control;
  const brief = prepareDeveloperBrief(
    f.store,
    { ...control, run_id: "control-run" },
    {
      projectId: "tot",
      intendedBehavior: "Do next",
      context: "Ordered task",
      acceptanceCriteria: ["Finish next"],
    },
  );
  await bridge.call(binding(control), "t3_thread_launch", {
    projectId: "tot",
    message: brief.message,
  });
  assert.equal(routed, 1);
  assert.equal(orderedWork(f.store).items[0].workId, control.id);
  assert.equal(requestProgress(f.store, `${control.id}`)!.ownerWorkId, control.id);
  await f.service().pump();
  assert.equal(f.deliveries.length, 2);
});

test("initial user routing binds the ordered task before a subsequent wake can launch it again", async (t) => {
  const f = fixture(t);
  f.update([task("first"), task("held", "deferred")]);
  const bridge = new WorkerMcp(f.chat);
  bridge.tools = async () => [{ name: "t3_thread_launch" }];
  f.chat.modelSelection = () => ({ instanceId: "codex", model: "model", options: [] });
  f.session.selection = { ...f.session.selection, runtimeMode: "full-access" };
  t.mock.method(f.worker, "call", async (name: string) =>
    name === "t3_project_read"
      ? { id: "tot", workspaceRoot: "/tot" }
      : { runtimeMode: "full-access" },
  );
  f.worker.rpc = async () => ({
    structuredContent: {
      threadId: "initial-worker",
      runId: "initial-run",
      projectId: "tot",
      status: "running",
    },
  });
  f.store.set("provider-input:user", { nativeClient: true });
  const brief = prepareDeveloperBrief(f.store, f.store.all("work", "id=?", "user")[0], {
    projectId: "tot",
    intendedBehavior: "Complete first",
    context: "Ordered task",
    acceptanceCriteria: ["Finish first"],
  });
  await bridge.call(
    { workId: "user", sourceWorkId: "user", coordinatorRunId: "user-run" },
    "t3_thread_launch",
    { projectId: "tot", message: brief.message },
  );
  assert.equal(orderedWork(f.store).items[0].workId, "user");
  await f.service().pump();
  assert.equal(f.deliveries.length, 0);
  assert.equal(f.store.get("workers:user")![0].threadId, "initial-worker");
});

test("authoritative policy and generated compatibility files retain bounded ordered context", async (t) => {
  const f = fixture(t);
  f.update(
    Array.from({ length: 8 }, (_, index) => ({
      ...task(`task-${index}`, "deferred"),
      title: "t".repeat(160),
      request: "r".repeat(4000),
      finishCriteria: "f".repeat(1000),
    })),
  );
  assert.equal(readOrderedWork(f.store, 0).nextOffset, 4);
  assert.equal(readOrderedWork(f.store, 4).items.length, 4);
  const policy = providerInstructions(f.store);
  assert.match(policy.guides.tasks, /Record direct\/deferred work and order with tot_requests order/);
  assert.doesNotMatch(policy.text, /Ordered work v1/);
  assert.match(orderedWorkSummary(f.store), /Ordered work v1/);
  assert.ok(Buffer.byteLength(policy.text) <= 12000, String(Buffer.byteLength(policy.text)));
  const instructionsFile = join(f.directory, "instructions");
  await writeSessionInstructions({ workspace: f.directory, instructionsFile }, policy);
  assert.equal(readFileSync(instructionsFile, "utf8"), policy.text);
  assert.equal(
    readFileSync(join(f.directory, "AGENTS.md"), "utf8"),
    readFileSync(join(f.directory, "CLAUDE.md"), "utf8"),
  );
});

test("a task absent from the ordered plan points to task controls without a global paging repair", (t) => {
  const f = fixture(t);
  assert.throws(
    () => readOrderedWork(f.store, undefined, "ordinary-task"),
    /not in the ordered plan.*tot_agent_control amend.*Do not page or replace/,
  );
});

test("managed workflow startup fits task context without dropping saved approval gates", async (t) => {
  const f = fixture(t);
  const commit = "a".repeat(40);
  f.store.set("coordinator-backend", "tot-t3");
  f.store.set("hapstack-effective", {
    source: "app-managed",
    version: "0.5.3",
    commit,
    entryPath: `/managed/hapstack/versions/${commit}/skills/hap-mode/SKILL.md`,
  });
  f.update([
    {
      ...task("mobile-fixes-local-testing"),
      title: "Finish mobile fixes and load for user testing",
    },
    {
      ...task("next-release-after-user-testing", "check"),
      title: "Ship next version after user testing",
      completion: "shipment",
    },
  ]);
  const saved = orderedWork(f.store);
  const policy = providerInstructions(f.store);
  assert.ok(Buffer.byteLength(policy.text) <= 12000, String(Buffer.byteLength(policy.text)));
  assert.match(
    orderedWorkSummary(f.store, 128),
    /Use tot_requests order for scope and approval gates/,
  );
  for (const budget of [-1, 0, 1, 40, 80, 128])
    assert.ok(Buffer.byteLength(orderedWorkSummary(f.store, budget)) <= Math.max(0, budget));
  await writeSessionInstructions(
    { workspace: f.directory, instructionsFile: join(f.directory, "instructions") },
    policy,
  );
  assert.deepEqual(orderedWork(f.store), saved);
  assert.equal(orderedWork(f.store).items[1].gate, "check");
});

test("a successful route binds its accepted owner without a receipt phase on the native result", async (t) => {
  const f = fixture(t);
  f.update([task("next"), task("held", "deferred")]);
  f.session.activeInputId = "user";
  f.store.set("provider-input:user", { workId: "user", phase: "accepted" });
  f.chat.router = {
    dispatch: async () => ({
      threadId: "accepted-owner",
      runId: "accepted-run",
      delivery: "started",
      messageId: "accepted-message",
      status: "running",
    }),
  };
  const result = await f.chat.tool("chat", "tot_route", {
    routeId: "accepted-route-1234",
    projectId: "tot",
    workspaceRoot: "/tot",
    intent: "new",
    message: "Complete next",
  });
  assert.ok(result && typeof result === "object" && "threadId" in result);
  assert.equal(result.threadId, "accepted-owner");
  assert.equal(orderedWork(f.store).items[0].workId, "user");
  assert.equal(orderedWork(f.store).items[1].gate, "deferred");
});

test("compact task reads and single gate changes preserve other scope and reject stale revisions", (t) => {
  const f = fixture(t);
  f.update(
    Array.from({ length: 29 }, (_, i) => ({ ...task(`task-${i}`), request: "r".repeat(4000) })),
  );
  const before = orderedWork(f.store);
  const index = readOrderedWork(f.store);
  assert.equal(index.items.length, 29);
  assert.equal(index.nextOffset, null);
  assert.equal("request" in index.items[0], false);
  assert.ok(JSON.stringify(index).length < 6000);
  const detail = readOrderedWork(f.store, undefined, "ordered:task-4");
  assert.equal(detail.items.length, 1);
  assert.equal((detail.items[0] as any).request, "r".repeat(4000));
  const input = {
    version: before.version,
    evidence: request,
    taskId: "task-4",
    gate: "deferred" as const,
  };
  const receipt = updateOrderedWork(f.store, f.source, input);
  assert.deepEqual(updateOrderedWork(f.store, f.source, input), receipt);
  assert.equal(orderedWork(f.store).items[4].gate, "deferred");
  assert.deepEqual(
    orderedWork(f.store).items.filter((_, i) => i !== 4),
    before.items.filter((_, i) => i !== 4),
  );
  assert.throws(
    () => updateOrderedWork(f.store, f.source, { ...input, taskId: "task-5" }),
    /different content/,
  );
  assert.throws(() => updateOrderedWork(f.store, f.source, { ...input, version: 7 }), /changed/);
  assert.throws(
    () => updateOrderedWork(f.store, f.source, { ...input, version: 2, gate: "invalid" as never }),
    /Each task/,
  );
  assert.equal(orderedWork(f.store).version, 2);
});

test("finished tasks stay out of the default index but retain explicit history and receipts", (t) => {
  const f = fixture(t);
  f.update([
    task("done", "continue", "alpha3"),
    task("cancelled", "cancelled"),
    task("pending", "deferred"),
  ]);
  const saved = orderedWork(f.store);
  assert.deepEqual(
    readOrderedWork(f.store).items.map((item) => item.id),
    ["pending"],
  );
  assert.equal(readOrderedWork(f.store).hiddenFinishedCount, 2);
  assert.equal(readOrderedWork(f.store).historyOffset, 0);
  assert.equal(readOrderedWork(f.store, undefined, "done").items[0].workId, "alpha3");
  assert.throws(
    () =>
      updateOrderedWork(f.store, f.source, {
        version: saved.version,
        evidence: request,
        items: [task("pending", "deferred")],
      }),
    /Missing ids: done, cancelled.*offset: 0/,
  );
  assert.equal(readOrderedWork(f.store, 0).items.length, 3);
  assert.deepEqual(orderedWork(f.store), saved);
  assert.equal(f.store.get("provider-outcome:alpha3")?.status, "completed");
});
