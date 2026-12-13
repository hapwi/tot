import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { Engine } from "../src/engine.ts";
import { T3 } from "../src/t3.ts";
import type { T3ToolName, T3ToolOutput } from "../src/shared/t3-contracts.ts";
import { agents, workerReferences } from "../src/agents.ts";
import { controlAgent, resumeAgent, stopAgent } from "../src/job-control.ts";

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-requests-"));
  let store = new Store(dir);
  store.set("selection", { providerId: "codex", modelId: "model" });
  const discovery = {
    environmentId: "test-environment",
    projects: [{ id: "project-a", title: "Project A" }],
    providers: [
      {
        providerInstanceId: "codex",
        canRunChildTask: true,
        driverKind: "codex",
        models: [{ id: "model" }],
      },
    ],
  };
  store.set("discovery", discovery);
  const calls: { name: T3ToolName; args: Record<string, unknown> }[] = [];
  const runs = new Map<
    string,
    { status: string; items: Partial<T3ToolOutput<"t3_thread_read">["items"][number]>[] }
  >();
  let workerStatus = "running";
  const t3 = new T3({
    get get() {
      return store.get.bind(store);
    },
    set: (key, value) => store.set(key, value),
  });
  store.set("connection", { credentialId: "test", environmentId: "test-environment" });
  t.mock.method(t3, "discover", async () => discovery);
  type Call = (name: T3ToolName, args: Record<string, unknown>) => Promise<unknown>;
  let handler: Call = async (name, args) => {
    calls.push({ name, args });
    if (name === "t3_thread_launch") return { threadId: "coordinator", projectId: "scratch" };
    if (name === "t3_thread_send")
      return { runId: `run-${args.clientRequestId}`, status: "running" };
    if (name === "t3_thread_interrupt") {
      if (args.threadId === "worker-a") workerStatus = "interrupted";
      else {
        const run = runs.get(String(args.runId));
        if (run) run.status = "interrupted";
      }
      return {};
    }
    if (name === "t3_thread_wait")
      return { status: runs.get(String(args.runId))?.status ?? workerStatus };
    if (name === "t3_thread_organize") return {};
    if (name === "t3_thread_read" && args.threadId === "worker-a")
      return {
        thread: {
          threadId: "worker-a",
          projectId: "project-a",
          title: "Implement A",
          latestRunId: "worker-run",
          status: workerStatus,
          providerInstanceId: "codex",
        },
        recentRuns: [{ runId: "worker-run", status: workerStatus }],
        items: [],
        hasMore: false,
      };
    if (name === "t3_thread_read")
      return {
        thread: {
          threadId: "coordinator",
          projectId: "scratch",
          latestRunId: [...runs.keys()].at(-1),
          status: "completed",
        },
        recentRuns: [...runs].map(([runId, run]) => ({ runId, status: run.status })),
        items: [...runs].flatMap(([runId, run]) => run.items.map((i) => ({ ...i, runId }))),
        hasMore: false,
      };
    throw new Error(name);
  };
  t.mock.method(t3, "call", (name: T3ToolName, args: Record<string, unknown>) =>
    handler(name, args),
  );
  let engine = new Engine(store, t3);
  engine.stopped = true;
  t.after(() => {
    engine.stopped = true;
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    get store() {
      return store;
    },
    get engine() {
      return engine;
    },
    t3,
    get call() {
      return handler;
    },
    setCall(next: Call) {
      handler = next;
    },
    runs,
    calls,
    async start(id: string) {
      const work = engine.work(id);
      engine.update(id, { thread_id: await engine.ensureThread(work) });
      await engine.reconcileSend(engine.work(id));
    },
    workerDone() {
      workerStatus = "completed";
    },
    workerWaiting() {
      workerStatus = "waiting";
    },
    reopen() {
      store.close();
      store = new Store(dir);
      engine = new Engine(store, t3);
      engine.stopped = true;
    },
  };
}
const ordinary = {
  itemId: "send-a",
  type: "dynamic_tool",
  text: JSON.stringify({
    toolName: "t3-code.t3_thread_send",
    input: { threadId: "worker-a" },
    output: { threadId: "worker-a", runId: "worker-run", status: "running" },
  }),
};
const message = (
  itemId: string,
  text: string,
  status: NonNullable<T3ToolOutput<"t3_thread_read">["items"][number]["status"]> = "completed",
): Partial<T3ToolOutput<"t3_thread_read">["items"][number]> => ({
  itemId,
  type: "assistant_message",
  createdBy: "agent",
  text,
  status,
});

test("visual-only completion is a durable result without a missing-assistant warning or duplicate text bubble", async (t) => {
  const f = fixture(t),
    id = "visual-only-request-aa";
  await f.engine.submit("Publish the visual.", id);
  await f.start(id);
  f.runs.set(`run-${id}`, {
    status: "completed",
    items: [
      {
        itemId: "published-tool",
        type: "dynamic_tool",
        status: "completed",
        text: JSON.stringify({
          toolName: "t3-code.html_render",
          input: { html: "<button>Try</button>" },
          output: { htmlRender: { attachmentId: "published-html", title: "Visual", height: 120 } },
        }),
      },
    ],
  });
  await f.engine.readWork(f.engine.work(id));
  assert.equal(f.engine.work(id).result, "Published Visual.");
  const replies = f.store.all("messages", "role='assistant'");
  assert.equal(replies.length, 1);
  assert.equal(replies[0].text, "");
  assert.ok(f.store.get(`message-final:${replies[0].id}`));
  f.reopen();
  await f.engine.readWork(f.engine.work(id));
  assert.equal(f.store.all("messages", "role='assistant'").length, 1);
});

test("active job order stays stable as tool events change thread update times", async (t) => {
  const f = fixture(t);
  f.store.put("work", {
    id: "tracked",
    project_id: "project-a",
    coordinator_id: "tot",
    request: "Work",
    prompt: "",
    status: "running",
    created_at: "2026-10-17",
    updated_at: "2026-10-17",
  });
  f.store.set(
    "workers:tracked",
    ["a", "b", "c"].map((threadId) => ({ threadId, runId: threadId, projectId: "project-a" })),
  );
  let reverse = false,
    partial = false,
    added = false;
  const t3 = new T3(f.store);
  t.mock.method(t3, "connection", () => f.t3.connection());
  t.mock.method(t3, "call", async (name: string, args: Record<string, unknown>) => {
    if (name === "t3_project_list") return { projects: [{ id: "project-a", title: "A" }] };
    if (name === "t3_thread_list")
      return {
        threads: (added ? ["c", "b", "a"] : reverse ? ["b", "a"] : ["a", "b"]).map(
          (threadId, index) => ({
            threadId,
            title: threadId,
            status: "running",
            latestRunId: threadId,
            updatedAt: String(reverse ? index : 2 - index),
          }),
        ),
      };
    if (partial && args.threadId === "a") throw new Error("Partial refresh");
    return {
      thread: { activeRunId: args.threadId, status: "running" },
      recentRuns: [
        {
          runId: args.threadId,
          status: "running",
          startedAt: `2026-10-17T0${args.threadId === "a" ? 0 : args.threadId === "b" ? 1 : 2}:00:00Z`,
        },
      ],
    };
  });
  assert.deepEqual(
    (await agents(t3, f.store)).agents.map((a) => a.threadId),
    ["a", "b"],
  );
  reverse = true;
  assert.deepEqual(
    (await agents(t3, f.store)).agents.map((a) => a.threadId),
    ["a", "b"],
  );
  f.reopen();
  partial = true;
  added = true;
  const refreshed = (await agents(t3, f.store)).agents;
  assert.deepEqual(
    refreshed.map((a) => a.threadId),
    ["a", "b", "c"],
  );
  assert.equal(refreshed[0].startedAt, "2026-10-17T00:00:00Z");
  assert.equal(refreshed[0].runId, "a");
});

test("ordinary T3 dotted tool names establish workers, user text never does", () => {
  assert.deepEqual(workerReferences([ordinary]), ["worker-a"]);
  assert.deepEqual(workerReferences([{ ...ordinary, type: "user_message" }]), []);
});

test("a conversational followup dispatches without interrupting the active coordinator or its project worker", async (t) => {
  const f = fixture(t),
    a = "yield-request-aaaaa",
    b = "yield-question-bbbb";
  await f.engine.submit("Implement A.", a);
  await f.start(a);
  f.runs.set(`run-${a}`, {
    status: "running",
    items: [ordinary, message("progress", "A is working.")],
  });
  await f.engine.readWork(f.engine.work(a));
  await f.engine.submit("Who are you?", b);
  assert.equal(await f.engine.yieldForConversation(f.engine.work(b)), true);
  assert.equal(f.engine.work(a).status, "running");
  assert.equal(f.store.get(`workers:${a}`, [])[0].status, "running");
  assert.equal(await f.engine.readWork(f.engine.work(a)), "running");
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_interrupt").length, 0);
  await f.start(b);
  f.runs.set(`run-${b}`, {
    status: "completed",
    items: [message("answer", "A real model response is represented here by the test fixture.")],
  });
  await f.engine.readWork(f.engine.work(b));
  assert.equal(f.engine.work(b).status, "completed");
  f.reopen();
  await f.engine.readWork(f.engine.work(a));
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_interrupt").length, 0);
  assert.equal(f.engine.work(a).result, null);
});

test("a question leaves coordinator result assembly intact while its own durable input is dispatched", async (t) => {
  const f = fixture(t),
    a = "assembly-original-aa",
    b = "assembly-question-b";
  await f.engine.submit("Implement A.", a);
  await f.start(a);
  f.runs.set(`run-${a}`, { status: "completed", items: [ordinary] });
  await f.engine.readWork(f.engine.work(a));
  f.workerDone();
  await f.engine.readWork(f.engine.work(a));
  const assembling = f.engine.work(a).run_id;
  assert.ok(assembling);
  f.runs.set(assembling, {
    status: "running",
    items: [message("partial-result", "I have the project result.")],
  });
  await f.engine.submit("What is the status?", b);
  assert.equal(await f.engine.yieldForConversation(f.engine.work(b)), true);
  await f.engine.readWork(f.engine.work(a));
  assert.equal(f.engine.work(a).run_id, assembling, "no result requeue ahead of the new question");
  await f.start(b);
  f.runs.set(`run-${b}`, {
    status: "completed",
    items: [message("answer-now", "Fixture answer while A remains owned.")],
  });
  await f.engine.readWork(f.engine.work(b));
  await f.engine.readWork(f.engine.work(a));
  assert.equal(f.engine.work(a).run_id, assembling);
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_interrupt").length, 0);
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_launch").length, 1);
  assert.ok(f.store.all("messages").some((m) => m.text === "I have the project result."));
});

test("explicit dependencies do not yield unrelated coordinator work", async (t) => {
  const f = fixture(t),
    a = "depends-request-aaa",
    b = "depends-request-bbb";
  await f.engine.submit("Implement A.", a);
  await f.start(a);
  f.runs.set(`run-${a}`, { status: "running", items: [ordinary] });
  await f.engine.readWork(f.engine.work(a));
  await f.engine.submit("B after A.", b);
  const queue = f.store.get("queue", []);
  const dependent = queue.find((item) => item.workId === b);
  assert.ok(dependent);
  dependent.dependsOn = [a];
  f.store.set("queue", queue);
  assert.equal(await f.engine.yieldForConversation(f.engine.work(b)), false);
  assert.equal(f.engine.canDispatch(f.engine.work(b)), false);
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_interrupt").length, 0);
});

test("guidance is durable before transport and retry keeps one message and exact worker target", async (t) => {
  const f = fixture(t),
    a = "guided-request-aaaa",
    g = "guidance-message-aaa";
  await f.engine.submit("Implement A.", a);
  await f.start(a);
  f.runs.set(`run-${a}`, { status: "completed", items: [ordinary] });
  await f.engine.readWork(f.engine.work(a));
  const call = f.call;
  let failed = true;
  f.setCall(async (name, args) => {
    if (name === "t3_thread_send" && args.clientRequestId === g) {
      assert.equal(f.store.all("messages", "id=?", g)[0].text, "Keep the existing design.");
      assert.equal(args.threadId, "worker-a");
      assert.equal(args.mode, "steer");
      if (failed) throw new Error("Transport unavailable");
    }
    return call(name, args);
  });
  await assert.rejects(f.engine.steer(a, "Keep the existing design.", g), /Transport unavailable/);
  failed = false;
  await f.engine.steer(a, "Keep the existing design.", g);
  await f.engine.steer(a, "Keep the existing design.", g);
  assert.equal(f.store.all("messages", "id=?", g).length, 1);
  assert.equal(f.store.get(`guidance:${g}`)?.sent, true);
});

test("a rapid followup burst survives an uncertain send in receive order without merging independent outcomes", async (t) => {
  const f = fixture(t),
    a = "burst-original-aaaa",
    first = "burst-guidance-aaa",
    correction = "burst-correction-bbb",
    question = "burst-question-cccc",
    other = "burst-project-dddd";
  await f.engine.submit("Implement A with Bun and preserve keyboard support.", a);
  await f.start(a);
  f.runs.set(`run-${a}`, { status: "completed", items: [ordinary] });
  await f.engine.readWork(f.engine.work(a));
  const accepted = new Map<string, { runId: string; status: string }>(),
    order: string[] = [];
  const call = f.call;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let lose = true;
  f.setCall(async (name, args) => {
    if (
      name === "t3_thread_send" &&
      typeof args.clientRequestId === "string" &&
      [first, correction].includes(args.clientRequestId)
    ) {
      if (!accepted.has(args.clientRequestId)) {
        accepted.set(args.clientRequestId, { runId: "worker-run", status: "running" });
        assert.ok(typeof args.message === "string");
        order.push(args.message);
      }
      if (args.clientRequestId === first && lose) {
        await gate;
        lose = false;
        throw new Error("Accepted response lost");
      }
      return accepted.get(args.clientRequestId);
    }
    return call(name, args);
  });
  const sending = f.engine.steer(a, "Make the accent red.", first);
  const correcting = f.engine.steer(
    a,
    "Correction: blue instead of red. Keep Bun and keyboard support.",
    correction,
  );
  const outcomes = Promise.allSettled([sending, correcting]);
  await f.engine.submit("What is the status?", question);
  await f.engine.submit("Inspect the other project independently.", other);
  assert.equal(f.store.all("messages", "id=?", correction).length, 1);
  release();
  await outcomes;
  f.reopen();
  await f.engine.deliverGuidance(a);
  assert.deepEqual(order, [
    "Make the accent red.",
    "Correction: blue instead of red. Keep Bun and keyboard support.",
  ]);
  assert.equal(accepted.size, 2);
  assert.equal(f.engine.work(a).request, "Implement A with Bun and preserve keyboard support.");
  assert.equal(f.engine.work(question).request, "What is the status?");
  assert.notEqual(f.engine.work(other).id, f.engine.work(question).id);
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_launch").length, 1);
  assert.equal(f.store.all("messages", "role='user'").length, 5);
});

test("a real waiting-worker transition wakes one conversational update across restart", async (t) => {
  const f = fixture(t),
    id = "attention-request-aaa";
  await f.engine.submit("Implement A.", id);
  await f.start(id);
  f.runs.set(`run-${id}`, { status: "completed", items: [ordinary] });
  await f.engine.readWork(f.engine.work(id));
  f.workerWaiting();
  await f.engine.readWork(f.engine.work(id));
  const updated = f.engine.work(id).run_id;
  assert.ok(updated);
  assert.notEqual(updated, `run-${id}`);
  f.runs.set(updated, {
    status: "completed",
    items: [message("blocker", "I need your answer to the project question.")],
  });
  await f.engine.readWork(f.engine.work(id));
  f.reopen();
  await f.engine.readWork(f.engine.work(id));
  assert.equal(
    f.calls.filter(
      (c) =>
        c.name === "t3_thread_send" &&
        typeof c.args.clientRequestId === "string" &&
        c.args.clientRequestId.startsWith("tot-update-"),
    ).length,
    1,
  );
  assert.equal(
    f.store.all("messages").filter((m) => m.text === "I need your answer to the project question.")
      .length,
    1,
  );
  assert.equal(f.engine.work(id).status, "waiting_for_workers");
});

test("completion waits for an archived coordinator without reopening it or creating a conversation", async (t) => {
  const f = fixture(t),
    id = "archived-request-aaa";
  await f.engine.submit("Implement A.", id);
  await f.start(id);
  f.runs.set(`run-${id}`, { status: "completed", items: [ordinary] });
  await f.engine.readWork(f.engine.work(id));
  f.workerDone();
  let archived = true;
  const call = f.call;
  f.setCall(async (name, args) => {
    if (name === "t3_thread_send" && archived)
      throw new Error("Thread coordinator is archived and cannot receive messages.");
    if (name === "t3_thread_organize" && args.action === "unarchive") archived = false;
    return call(name, args);
  });
  await f.engine.readWork(f.engine.work(id));
  assert.equal(archived, true);
  assert.equal(f.engine.work(id).status, "waiting_for_workers");
  assert.match(f.store.get(`completion-intent:${id}`)?.error ?? "", /archived/);
  archived = false;
  await f.engine.readWork(f.engine.work(id));
  assert.ok(f.engine.work(id).run_id?.startsWith("run-tot-workers-"));
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_launch").length, 1);
});

test("stale archived state recovers intake and sends on the existing coordinator after restart", async (t) => {
  const f = fixture(t),
    id = "stale-archive-request";
  await f.engine.submit("Continue the saved request.", id);
  const threadId = await f.engine.ensureThread(f.engine.work(id));
  assert.ok(threadId);
  f.engine.update(id, { thread_id: threadId });
  f.reopen();
  const call = f.call;
  f.setCall(async (name, args) => {
    if (name === "t3_thread_organize") throw new Error(`Thread ${args.threadId} is not archived.`);
    return call(name, args);
  });
  f.store.set(`coordinator-archived:${threadId}`, true);
  assert.equal(await f.engine.ensureThread(f.engine.work(id)), threadId);
  assert.equal(f.store.get(`coordinator-archived:${threadId}`), false);
  f.store.set(`coordinator-archived:${threadId}`, true);
  await f.engine.reconcileSend(f.engine.work(id));
  assert.equal(f.store.get(`coordinator-archived:${threadId}`), false);
  assert.equal(f.engine.work(id).run_id, `run-${id}`);
  f.store.set(`coordinator-archived:${threadId}`, true);
  await f.engine.sendCoordinator(threadId, {
    message: "Worker completion.",
    clientRequestId: "stable-completion",
  });
  assert.equal(f.store.get(`coordinator-archived:${threadId}`), false);
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_launch").length, 1);
  assert.deepEqual(
    f.calls.filter((c) => c.name === "t3_thread_send").map((c) => c.args.clientRequestId),
    [id, "stable-completion"],
  );
});

test("unarchive failures keep saved state and prevent sends", async (t) => {
  const f = fixture(t);
  for (const message of [
    "T3 authorization expired.",
    "Thread other is not archived.",
    "Thread coordinator does not exist.",
  ]) {
    f.store.set("coordinator-archived:coordinator", true);
    f.setCall(async () => {
      throw new Error(message);
    });
    await assert.rejects(
      f.engine.sendCoordinator("coordinator", {
        message: "Continue.",
        clientRequestId: "saved-request",
      }),
      { message },
    );
    assert.equal(f.store.get("coordinator-archived:coordinator"), true);
  }
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_send").length, 0);
});

test("A survives new B, committed progress persists, ordinary worker completion wakes A exactly once across restart", async (t) => {
  const f = fixture(t),
    a = "request-aaaaaaaaaaaa",
    b = "request-bbbbbbbbbbbb";
  await f.engine.submit("Implement A in Project A.", a);
  await f.start(a);
  f.runs.set(`run-${a}`, {
    status: "running",
    items: [message("progress-1", "Checking the affected code."), ordinary],
  });
  await f.engine.readWork(f.engine.work(a));
  await f.engine.submit("What is the status? Then address B.", b);
  assert.equal(f.engine.work(b).status, "queued");
  assert.equal(f.engine.canDispatch(f.engine.work(b)), false);
  const progress = f.runs.get(`run-${a}`);
  assert.ok(progress);
  progress.items.push(message("progress-2", "The focused fix is in progress.", "running"));
  await f.engine.readWork(f.engine.work(a));
  const messages = f.store.all("messages", "role='assistant'");
  assert.equal(messages.length, 2);
  assert.equal(messages[0].text, "Checking the affected code.");
  const active = f.runs.get(`run-${a}`);
  assert.ok(active);
  active.status = "completed";
  assert.equal(await f.engine.readWork(f.engine.work(a)), "waiting_for_workers");
  assert.equal(f.engine.canDispatch(f.engine.work(b)), true);
  await f.start(b);
  f.runs.set(`run-${b}`, {
    status: "completed",
    items: [message("answer-b", "A is running; B remains queued.")],
  });
  await f.engine.readWork(f.engine.work(b));
  assert.equal(f.engine.work(a).status, "waiting_for_workers");
  assert.equal(f.store.get(`workers:${a}`, [])[0].projectId, "project-a");
  f.reopen();
  f.workerDone();
  await f.engine.readWork(f.engine.work(a));
  const followup = f.calls.filter(
    (c) =>
      c.name === "t3_thread_send" &&
      typeof c.args.clientRequestId === "string" &&
      c.args.clientRequestId.startsWith("tot-workers-"),
  );
  assert.equal(followup.length, 1);
  const runId = f.engine.work(a).run_id;
  assert.ok(runId);
  f.runs.set(runId, {
    status: "completed",
    items: [
      message(
        "final-a",
        'A verified and complete. <tot-outcome status="completed">Focused check passed.</tot-outcome>',
      ),
    ],
  });
  await f.engine.readWork(f.engine.work(a));
  const finalMessage = f.store.all("messages").find((m) => m.text === "A verified and complete.");
  assert.ok(finalMessage);
  const finalEvent = f.store.get(`message-final:${finalMessage.id}`);
  assert.ok(finalEvent);
  assert.ok(Date.parse(finalEvent.eventAt));
  f.reopen();
  await f.engine.readWork(f.engine.work(a));
  assert.deepEqual(f.store.get(`message-final:${finalMessage.id}`), finalEvent);
  assert.equal(
    f.calls.filter(
      (c) =>
        c.name === "t3_thread_send" &&
        typeof c.args.clientRequestId === "string" &&
        c.args.clientRequestId.startsWith("tot-workers-"),
    ).length,
    1,
  );
  assert.equal(
    f.store.all("messages").filter((m) => m.text === "A verified and complete.").length,
    1,
  );
  assert.ok(f.store.all("messages").some((m) => m.text === "Checking the affected code."));
});

test("stopping a worker reaches its exact T3 run and survives recovery without a completion wake", async (t) => {
  const f = fixture(t),
    id = "request-stop-aaaaaaa";
  await f.engine.submit("Implement A.", id);
  await f.start(id);
  f.runs.set(`run-${id}`, { status: "completed", items: [ordinary] });
  await f.engine.readWork(f.engine.work(id));
  const stoppedRun = f.engine.work(id).run_id;
  assert.ok(stoppedRun);
  await f.engine.stop(id, stoppedRun);
  assert.ok(
    f.calls.some(
      (c) =>
        c.name === "t3_thread_interrupt" &&
        c.args.threadId === "worker-a" &&
        c.args.runId === "worker-run",
    ),
  );
  f.reopen();
  await f.engine.readWork(f.engine.work(id));
  assert.equal(f.engine.work(id).status, "cancelled");
  assert.equal(
    f.calls.filter(
      (c) =>
        c.name === "t3_thread_send" &&
        typeof c.args.clientRequestId === "string" &&
        c.args.clientRequestId.startsWith("tot-workers-"),
    ).length,
    0,
  );
});

test("a photo and file sent during A are owned by new B and retained across restart", async (t) => {
  const f = fixture(t),
    a = "photo-active-aaaaaaa",
    b = "photo-request-bbbbbb";
  await f.engine.submit("Implement A.", a);
  await f.start(a);
  for (const [id, type, mimeType] of [
    ["image", "image", "image/png"],
    ["notes", "file", "text/plain"],
  ])
    f.store.set(`photo:${id}`, {
      id,
      type,
      mimeType,
      attachmentId: `t3-${id}`,
      name: id,
      sizeBytes: 100,
      uploadedAt: Date.now(),
      credentialId: "test",
    });
  await f.engine.submit("Screenshot and notes caption.", b, ["image", "notes"]);
  assert.equal(f.engine.work(b).status, "queued");
  assert.equal(f.engine.work(a).request, "Implement A.");
  f.reopen();
  assert.deepEqual(f.store.get(`message-photos:${b}`), ["image", "notes"]);
  assert.equal(f.store.get("photo:image")?.claimed, b);
  assert.equal(f.store.all("messages", "id=?", b)[0].text, "Screenshot and notes caption.");
  await f.engine.submit("Screenshot and notes caption.", b, ["image", "notes"]);
  assert.equal(f.store.all("messages", "id=?", b).length, 1);
});

test("explicit continuation preserves work identity/thread and deduplicates resume after restart", async (t) => {
  const f = fixture(t),
    id = "resume-request-aaaaa";
  await f.engine.submit("Implement A.", id);
  await f.start(id);
  f.runs.set(`run-${id}`, { status: "completed", items: [ordinary] });
  await f.engine.readWork(f.engine.work(id));
  const stoppedRun = f.engine.work(id).run_id;
  assert.ok(stoppedRun);
  await f.engine.stop(id, stoppedRun);
  f.reopen();
  f.store.put("work", { ...f.engine.work(id), request: "Resume this task and remove the demos." });
  f.store.set(`provider-input:${id}`, { kind: "user" } as never);
  const control = {
    action: "resume" as const,
    threadId: "worker-a",
    runId: "worker-run",
    evidence: "Resume this task and remove the demos.",
  };
  await assert.rejects(
    controlAgent(f.store, f.t3, id, { ...control, evidence: "unrelated" }),
    /current user/,
  );
  await assert.rejects(
    controlAgent(f.store, f.t3, id, { ...control, environmentId: "other" }),
    /Tot-owned/,
  );
  await assert.rejects(
    controlAgent(f.store, f.t3, id, control, () => {
      throw Error("Source changed");
    }),
    /Source changed/,
  );
  const priorPlan = f.store.get("ordered-work");
  f.store.set("ordered-work", {
    version: 1,
    items: [{ id: "hold", workId: id, gate: "deferred" }],
  } as never);
  await assert.rejects(controlAgent(f.store, f.t3, id, control), /manual hold/);
  f.store.set("ordered-work", priorPlan);
  const result = await controlAgent(f.store, f.t3, id, control);
  assert.equal(f.engine.work(id).status, "waiting_for_workers");
  assert.equal(f.store.get(`workers:${id}`, [])[0].runId, result.runId);
  assert.equal(f.store.get(`workers:${id}`, [])[0].threadId, "worker-a");
  f.reopen();
  await controlAgent(f.store, f.t3, id, control);
  f.store.set(`provider-input:${id}`, { kind: "notification" } as never);
  await assert.rejects(controlAgent(f.store, f.t3, id, control), /current user/);
  assert.equal(
    f.calls.filter(
      (call) =>
        call.name === "t3_thread_send" &&
        typeof call.args.clientRequestId === "string" &&
        call.args.clientRequestId.startsWith("tot-resume-"),
    ).length,
    1,
  );
  assert.equal(f.calls.filter((call) => call.name === "t3_thread_launch").length, 1);
  await assert.rejects(
    resumeAgent(f.store, f.t3, { threadId: "worker-a", runId: "successful-run" }),
    /user-stopped/,
  );
});

test("multiple requests sharing one worker deliver one completion and one durable response", async (t) => {
  const f = fixture(t),
    a = "shared-request-aaaaa",
    b = "shared-request-bbbbb";
  await f.engine.submit("Implement A.", a);
  await f.start(a);
  f.runs.set(`run-${a}`, { status: "completed", items: [ordinary] });
  await f.engine.readWork(f.engine.work(a));
  await f.engine.submit("Also include B.", b);
  await f.start(b);
  f.runs.set(`run-${b}`, { status: "completed", items: [ordinary] });
  await f.engine.readWork(f.engine.work(b));
  f.workerDone();
  await f.engine.readWork(f.engine.work(a));
  await f.engine.readWork(f.engine.work(b));
  assert.equal(f.engine.work(a).run_id, f.engine.work(b).run_id);
  const acceptedRun = f.engine.work(a).run_id;
  assert.ok(acceptedRun);
  f.runs.set(acceptedRun, {
    status: "completed",
    items: [message("shared-final", "A and B are complete.")],
  });
  await f.engine.readWork(f.engine.work(a));
  await f.engine.readWork(f.engine.work(b));
  assert.equal(
    f.store.all("messages").filter((message) => message.text === "A and B are complete.").length,
    1,
  );
  assert.equal(
    f.calls.filter(
      (call) =>
        call.name === "t3_thread_send" &&
        typeof call.args.clientRequestId === "string" &&
        call.args.clientRequestId.startsWith("tot-workers-"),
    ).length,
    1,
  );
});

test("a temporarily unreadable accepted worker remains unfinished and is retried", async (t) => {
  const f = fixture(t),
    id = "unverified-request-a";
  await f.engine.submit("Implement A.", id);
  await f.start(id);
  f.runs.set(`run-${id}`, { status: "completed", items: [ordinary] });
  const call = f.call;
  f.setCall((name, args) =>
    name === "t3_thread_read" && args.threadId === "worker-a"
      ? Promise.reject(new Error("Temporary read failure"))
      : call(name, args),
  );
  assert.equal(await f.engine.readWork(f.engine.work(id)), "waiting_for_workers");
  assert.equal(f.engine.work(id).result, null);
  assert.equal(f.store.get(`workers:${id}`, [])[0].status, "unverified");
  assert.equal(f.store.get(`workers:${id}`, [])[0].environmentId, "test-environment");
  f.setCall(call);
  await f.engine.readWork(f.engine.work(id));
  assert.equal(f.store.get(`workers:${id}`, [])[0].status, "running");
});

async function notificationSteering(t: test.TestContext) {
  const { T3ChatCoordinator } = await import("../src/chat/coordinator.ts");
  const { coordinatorFixture } = await import("./fixtures/coordinator.ts");
  const { nativeRun, nativeMessage, nativeProjection } =
    await import("./fixtures/native-projection.ts");
  const { store, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  const session = {
    backend: "tot-t3",
    id: "chat",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "main",
    projectId: "project",
    state: "running",
    activeInputId: "notice",
    activeRunId: "notification-run",
    createdAt: "2026-10-25",
    updatedAt: "2026-10-25",
    selection: { providerId: "codex", modelId: "model", runtimeMode: "approval-required" },
  };
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", "chat");
  store.set("chat-session:chat", session);
  store.set("chat-native-client-since", "2026-10-24T00:00:00Z");
  store.put("work", {
    id: "notice",
    project_id: "__workspace__",
    coordinator_id: "tot-t3:chat",
    request: "close this out",
    prompt: "",
    status: "running",
    thread_id: "main",
    run_id: "notification-run",
    activity: "[]",
    created_at: "2026-10-25T00:00:00Z",
    updated_at: "2026-10-25T00:00:00Z",
  });
  store.set("work-kind:notice", "provider-control");
  store.set("work-source:notice", {
    backend: "tot-t3",
    sessionId: "chat",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "main",
    messageId: "tot-event",
    runId: "notification-run",
  });
  store.set("provider-input:notice", {
    id: "notice",
    workId: "notice",
    sessionId: "chat",
    messageId: "tot-event",
    runId: "notification-run",
    phase: "accepted",
    kind: "tool-result",
  });
  store.set("chat-message-work:chat:tot-event", "notice");
  store.set("chat-message-input:chat:tot-event", "notice");
  const run = nativeRun("notification-run", "main", "running", { userMessageId: "tot-event" });
  const message = nativeMessage("genuine-steer", {
    threadId: "main",
    runId: run.id,
    role: "user",
    createdBy: "user",
    creationSource: "web",
    text: "close this out",
    createdAt: "2026-10-25T00:01:00Z",
  });
  chat.synchronized = true;
  t.mock.method(chat, "recover", () => {});
  t.mock.method(chat, "refreshInstructions", async () => {});
  t.mock.method(chat.rpc, "request", async () =>
    nativeProjection({
      thread: { id: "main" } as never,
      runs: [run],
      messages: [message],
    }),
  );
  return { chat, store, run, message };
}

test("genuine steering received before its notification run keeps exact user authority", async (t) => {
  const { chat, store, run, message } = await notificationSteering(t);
  chat.receiveMessage(message);
  chat.receiveRun(run);
  chat.receiveMessage(message);
  assert.equal(chat.requireSession().activeInputId, message.id);
  assert.equal(store.get(`work-source:${message.id}`)?.primaryMessageId, "tot-event");
  let authority: unknown;
  chat.taskLifecycle = {
    command: async (_args: unknown, source: unknown) => {
      authority = source;
      return { status: "done" };
    },
    enqueueCompletion: (_args: unknown, source: unknown) => {
      authority = source;
      return { status: "queued" };
    },
  } as never;
  await chat.tool("chat", "tot_lifecycle", {
    action: "complete",
    requestId: "close-exact",
    workId: "original-owner",
    evidence: "close this out",
    reason: "Verify the selected task.",
  });
  assert.equal((authority as { workId: string }).workId, message.id);
  assert.equal((authority as { source: { messageId: string } }).source.messageId, message.id);
  const session = chat.requireSession();
  chat.saveSession({ ...session, activeInputId: "notice" });
  await assert.rejects(
    chat.tool("chat", "tot_lifecycle", {
      action: "complete",
      requestId: "notice-close",
      workId: "original-owner",
      evidence: "close this out",
      reason: "A notification cannot authorize this.",
    }),
    /exact current user authority/,
  );
});

test("slow background completion leaves the conversation available and retains original authority", async (t) => {
  const { TaskLifecycle } = await import("../src/task-lifecycle.ts");
  const { seedTaskEvidence } = await import("./fixtures/task-evidence.ts");
  const { chat, store, run, message } = await notificationSteering(t);
  chat.receiveMessage(message);
  chat.receiveRun(run);
  store.set("connection", { environmentId: "regular" });
  const owner = "cleanup-owner";
  store.put("work", {
    ...chat.work("notice"),
    id: owner,
    status: "completed",
    request: "Finish the exact cleanup task",
  });
  const worker = {
    threadId: "cleanup-thread",
    runId: "cleanup-run",
    environmentId: "regular",
    projectId: "project",
    status: "completed",
  };
  store.set(`workers:${owner}`, [worker]);
  store.set(`provider-outcome:${owner}`, {
    status: "completed",
    evidence: "Verified scoped result.",
  });
  seedTaskEvidence(store, owner, worker);
  const originalWorkers = store.get(`workers:${owner}`);
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  t.mock.method(chat.worker, "call", async (name: string) => {
    if (name === "t3_pending_request_list") return { requestIds: [] };
    if (name === "t3_queue_list") return { items: [], nextCursor: null };
    if (name === "list_thread_pull_requests") return { pullRequests: [] };
    assert.equal(name, "t3_thread_read");
    entered.resolve();
    await gate.promise;
    return {
      thread: {
        threadId: worker.threadId,
        projectId: "project",
        latestRunId: worker.runId,
        activeRunId: null,
        pendingRequestCount: 0,
      },
      recentRuns: [{ runId: worker.runId, status: "completed" }],
      items: [
        {
          itemId: "cleanup-result",
          runId: worker.runId,
          sourceThreadId: worker.threadId,
          type: "assistant_message",
          createdBy: "agent",
          visibility: "local",
          text: "Cleanup evidence.",
          textTruncated: false,
        },
      ],
    };
  });
  const service = new TaskLifecycle(store, chat.worker);
  t.after(() => service.close());
  chat.taskLifecycle = service;
  const queued = await chat.tool("chat", "tot_lifecycle", {
    action: "complete",
    requestId: "slow-completion",
    workId: owner,
    evidence: "close this out",
    reason: "Verify the exact cleanup result.",
    results: [{ threadId: worker.threadId, runId: worker.runId, itemId: "cleanup-result" }],
  });
  assert.equal((queued as any).status, "queued");
  assert.equal(store.get(`chat-retained-request:${message.id}`)?.retained, true);
  assert.equal(store.get("task-lifecycle:cleanup-owner"), null);
  const background = service.reconcileCommands();
  await entered.promise;
  try {
    chat.receiveMessage({
      ...message,
      id: "new-question",
      text: "Hello, are you available?",
      createdAt: "2026-10-25T00:02:00Z",
    });
    chat.receiveRun(run);
    assert.equal(chat.requireSession().activeInputId, "new-question");
    chat.receiveMessage({
      id: "prompt-reply",
      threadId: "main",
      runId: run.id,
      role: "assistant",
      text: "I'm here. The cleanup check is running in the background.",
      streaming: false,
      createdAt: "2026-10-25T00:03:00Z",
    });
    assert.equal(
      store.all("messages", "id=?", "tot-chat-message:tot:prompt-reply")[0].text,
      "I'm here. The cleanup check is running in the background.",
    );
    assert.equal(store.get("task-lifecycle-command:slow-completion")?.receipt.status, "running");
    await chat.requestToolCall("chat", {
      action: "addressed",
      reason: "Delivered the availability answer.",
    });
    chat.receiveRun({ ...run, status: "completed" });
    assert.equal(store.get(`chat-retained-request:${message.id}`)?.status, "pending");
    assert.equal(store.get("chat-request-review:chat:notification-run"), null);
    assert.equal(chat.recoverRequests(), false);
  } finally {
    gate.resolve();
    await background;
  }
  const receipt = store.get("task-lifecycle-command:slow-completion")!.receipt;
  assert.equal(receipt.status, "done");
  assert.equal(store.get("chat-request-review:chat:notification-run")?.phase, "pending");
  assert.deepEqual(store.get("chat-request-review:chat:notification-run")?.workIds, [message.id]);
  assert.equal(receipt.workId, owner);
  assert.equal(receipt.authority!.workId, message.id);
  assert.deepEqual(store.get(`workers:${owner}`), originalWorkers);
  assert.equal(store.get("workers:new-question"), null);
});

test("pause and stop retain different composer visibility without resuming or completing the task", async (t) => {
  const f = fixture(t),
    id = "stop-mode-request-aaaa";
  await f.engine.submit("Implement A.", id);
  await f.start(id);
  f.runs.set(`run-${id}`, { status: "completed", items: [ordinary] });
  await f.engine.readWork(f.engine.work(id));
  f.store.set(`provider-input:${id}`, { kind: "user" } as never);
  const sentBefore = f.calls.filter((call) => call.name === "t3_thread_send").length;
  const target = { threadId: "worker-a", runId: "worker-run" };
  f.store.put("work", { ...f.engine.work(id), request: "Pause this project." });
  await controlAgent(f.store, f.t3, id, {
    ...target,
    action: "pause",
    evidence: "Pause this project.",
  });
  assert.equal(f.store.get("paused-agents", [])[0]?.stopMode, "pause");
  const interrupted = f.calls.filter((call) => call.name === "t3_thread_interrupt").length;
  f.store.put("work", { ...f.engine.work(id), request: "Stop working on this project for now." });
  await controlAgent(f.store, f.t3, id, {
    ...target,
    action: "stop",
    evidence: "Stop working on this project for now.",
  });
  const saved = f.store.get("paused-agents", [])[0];
  const stopped = f.store.get(`stopped-run:${target.runId}`);
  assert.ok(stopped && typeof stopped === "object");
  assert.equal(stopped.stopMode, "stop");
  assert.equal(saved?.stopMode, "stop");
  assert.equal(saved?.resumable, true, "history retains its resume ability");
  assert.equal(
    f.calls.filter((call) => call.name === "t3_thread_interrupt").length,
    interrupted,
    "an already stopped run is not interrupted again",
  );
  assert.notEqual(f.engine.work(id).status, "completed");
  assert.equal(
    f.calls.filter((call) => call.name === "t3_thread_send").length,
    sentBefore,
    "no continuation starts",
  );
  f.reopen();
  assert.equal(f.store.get("paused-agents", [])[0]?.stopMode, "stop");
});

test("a pending pause keeps its Play chip intent through stop confirmation after restart", async (t) => {
  const f = fixture(t),
    id = "pending-pause-aaaa";
  await f.engine.submit("Implement A.", id);
  await f.start(id);
  f.runs.set(`run-${id}`, { status: "completed", items: [ordinary] });
  await f.engine.readWork(f.engine.work(id));
  const call = f.call;
  t.mock.method(f.t3, "call", (name: T3ToolName, args: Record<string, unknown>) =>
    name === "t3_thread_wait" && args.threadId === "worker-a"
      ? (Promise.resolve({ status: "running" }) as never)
      : (call(name, args) as never),
  );
  const target = { threadId: "worker-a", runId: "worker-run" };
  assert.equal((await stopAgent(f.store, f.t3, target)).status, "pending");
  f.reopen();
  assert.equal((await stopAgent(f.store, f.t3, target, false)).status, "confirmed");
  assert.equal(f.store.get("paused-agents", [])[0]?.stopMode, "pause");
});
