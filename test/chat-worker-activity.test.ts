import test from "node:test";
import assert from "node:assert/strict";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import type { NativeProviderSession, InputReceipt } from "../src/shared/settings.ts";
import type { T3ToolName } from "../src/shared/t3-contracts.ts";
import { ProviderCoordinator } from "../src/provider/coordinator.ts";

test("worker activity uses the supported T3 read arguments and retains exact-run filtering", async (t) => {
  const { coordinator: c, store, worker } = coordinatorFixture(t, ProviderCoordinator);
  const settings: [string, unknown][] = [
    [
      "provider-input:input",
      {
        id: "input",
        sessionId: "session",
        phase: "accepted",
        kind: "request",
        createdAt: "2026-10-20",
        workId: "work",
      } satisfies InputReceipt,
    ],
    [
      "workers:work",
      [{ threadId: "thread", runId: "run", environmentId: "env", projectId: "project" }],
    ],
    ["work-worker-environment:work", "env"],
  ];
  for (const [key, value] of settings) store.set(key, value);
  store.set("provider-session:session", {
    id: "session",
    backend: "tot-provider",
    epoch: "fixture",
    state: "running",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    activeInputId: "input",
    selection: {
      profileId: "fixture",
      modelId: "fixture",
      serviceTier: "auto",
      runtimeMode: "approval-required",
      selectionHash: "fixture",
    },
  } satisfies NativeProviderSession);
  store.put("work", {
    id: "work",
    project_id: "project",
    coordinator_id: "tot",
    request: "Inspect",
    prompt: "",
    status: "running",
    created_at: "2026-10-20",
    updated_at: "2026-10-20",
    run_id: "coordinator-run",
  });
  t.mock.method(c, "source", () => ({ assertCurrent() {}, verify: async () => {} }));
  t.mock.method(worker, "connection", () => ({ environmentId: "env" }));
  t.mock.method(worker, "call", async (name: unknown, args: unknown) => {
    assert.equal(name, "t3_thread_read");
    assert.deepEqual(args, {
      threadId: "thread",
      view: "activity",
      limit: 5,
      runLimit: 1,
      maxCharsPerItem: 1200,
    });
    return {
      thread: { threadId: "thread", projectId: "project" },
      items: [
        { type: "assistant_message", runId: "run", text: "Done" },
        { type: "assistant_message", runId: "other", text: "Unrelated" },
      ],
      nextPosition: 2,
      hasMore: false,
    };
  });
  const result = await c.tool("session", "tot_worker_activity", {
    workId: "work",
    threadId: "thread",
    runId: "run",
  });
  assert.ok(
    result && typeof result === "object" && "items" in result && Array.isArray(result.items),
  );
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].text, "Done");
});

test("accepted thread read includes newer provider runs without changing the accepted owner", async (t) => {
  const { coordinator: c, store, worker } = coordinatorFixture(t, ProviderCoordinator);
  const settings: [string, unknown][] = [
    [
      "provider-input:input",
      {
        id: "input",
        sessionId: "session",
        phase: "accepted",
        kind: "request",
        createdAt: "2026-10-20",
        workId: "work",
      } satisfies InputReceipt,
    ],
    [
      "workers:work",
      [{ threadId: "thread", runId: "original", environmentId: "env", projectId: "project" }],
    ],
    ["work-worker-environment:work", "env"],
  ];
  for (const [key, value] of settings) store.set(key, value);
  store.set("provider-session:session", {
    id: "session",
    backend: "tot-provider",
    epoch: "fixture",
    state: "running",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    activeInputId: "input",
    selection: {
      profileId: "fixture",
      modelId: "fixture",
      serviceTier: "auto",
      runtimeMode: "approval-required",
      selectionHash: "fixture",
    },
  } satisfies NativeProviderSession);
  store.put("work", {
    id: "work",
    project_id: "project",
    coordinator_id: "tot",
    request: "Inspect",
    prompt: "",
    status: "running",
    created_at: "2026-10-20",
    updated_at: "2026-10-20",
    run_id: "coordinator-run",
  });
  const calls: { maxCharsPerItem: number; afterPosition?: number }[] = [];
  t.mock.method(c, "source", () => ({ assertCurrent() {}, verify: async () => {} }));
  t.mock.method(worker, "connection", () => ({ environmentId: "env" }));
  t.mock.method(
    worker,
    "call",
    async (_name: T3ToolName, args: { maxCharsPerItem: number; afterPosition?: number }) => {
      calls.push(args);
      if (args.maxCharsPerItem === 1)
        return { thread: { threadId: "thread", projectId: "project", itemCount: 42 } };
      return {
        thread: {
          threadId: "thread",
          projectId: "project",
          latestRunId: "new-provider",
          activeRunId: "new-provider",
        },
        recentRuns: [{ runId: "new-provider", providerInstanceId: "claudeAgent" }],
        items: [
          {
            itemId: "reply",
            position: 41,
            type: "assistant_message",
            runId: "new-provider",
            text: "Continued here",
          },
          { type: "reasoning", runId: "new-provider", text: "private" },
        ],
        nextPosition: 41,
        hasMore: false,
      };
    },
  );
  const result = await c.tool("session", "tot_worker_activity", {
    workId: "work",
    threadId: "thread",
    runId: "original",
    scope: "thread",
    recent: true,
  });
  assert.equal(calls[1].afterPosition, 21);
  assert.ok(
    result && typeof result === "object" && "items" in result && Array.isArray(result.items),
  );
  assert.ok("runId" in result && "latestRunId" in result);
  assert.equal(result.runId, "original");
  assert.equal(result.latestRunId, "new-provider");
  assert.ok(result && "items" in result && Array.isArray(result.items));
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].text, "Continued here");
  await assert.rejects(
    c.tool("session", "tot_worker_activity", {
      workId: "work",
      threadId: "other-thread",
      runId: "original",
      scope: "thread",
    }),
    /exact accepted worker/,
  );
});

test("an advanced task rejects its superseded run, names the current accepted run, and reads earlier runs through it", async (t) => {
  const { coordinator: c, store, worker } = coordinatorFixture(t, ProviderCoordinator);
  store.set("provider-input:input", {
    id: "input",
    sessionId: "session",
    phase: "accepted",
    kind: "request",
    createdAt: "2026-10-20",
    workId: "work",
  } satisfies InputReceipt);
  store.set("workers:work", [
    { threadId: "thread", runId: "run2", environmentId: "env", projectId: "project" },
  ]);
  store.set("work-worker-environment:work", "env");
  store.set("provider-session:session", {
    id: "session",
    backend: "tot-provider",
    epoch: "fixture",
    state: "running",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    activeInputId: "input",
    selection: {
      profileId: "fixture",
      modelId: "fixture",
      serviceTier: "auto",
      runtimeMode: "approval-required",
      selectionHash: "fixture",
    },
  } satisfies NativeProviderSession);
  store.put("work", {
    id: "work",
    project_id: "project",
    coordinator_id: "tot",
    request: "Inspect",
    prompt: "",
    status: "running",
    created_at: "2026-10-20",
    updated_at: "2026-10-20",
    run_id: "coordinator-run",
  });
  const reads: unknown[] = [];
  t.mock.method(c, "source", () => ({ assertCurrent() {}, verify: async () => {} }));
  t.mock.method(worker, "connection", () => ({ environmentId: "env" }));
  t.mock.method(worker, "call", async (_name: T3ToolName, args: unknown) => {
    reads.push(args);
    return {
      thread: { threadId: "thread", projectId: "project", latestRunId: "run2" },
      items: [
        { itemId: "a", type: "assistant_message", runId: "run1", text: "First run" },
        { itemId: "b", type: "assistant_message", runId: "run2", text: "Follow-up run" },
      ],
      hasMore: false,
    };
  });
  await assert.rejects(
    c.tool("session", "tot_worker_activity", { workId: "work", threadId: "thread", runId: "run1" }),
    /current accepted run is run2/,
  );
  await assert.rejects(
    c.tool("session", "tot_worker_activity", { workId: "work", threadId: "other", runId: "run1" }),
    (error: Error) => /exact accepted worker/.test(error.message) && !/run2/.test(error.message),
  );
  assert.equal(reads.length, 0, "a stale reference reads nothing");
  const result = await c.tool("session", "tot_worker_activity", {
    workId: "work",
    threadId: "thread",
    runId: "run2",
    scope: "thread",
  });
  assert.ok(
    result && typeof result === "object" && "items" in result && Array.isArray(result.items),
  );
  assert.deepEqual(
    result.items.map((item: { text: string }) => item.text),
    ["First run", "Follow-up run"],
  );
});

type Thread = { position: number; runId: string; type: string; status: string; text: string }[];

function trackedWorker(t: test.TestContext) {
  const { coordinator: c, store, worker } = coordinatorFixture(t, ProviderCoordinator);
  store.set("provider-input:input", {
    id: "input",
    sessionId: "session",
    phase: "accepted",
    kind: "request",
    createdAt: "2026-10-20",
    workId: "work",
  } satisfies InputReceipt);
  store.set("workers:work", [
    { threadId: "thread", runId: "run2", environmentId: "env", projectId: "project" },
  ]);
  store.set("work-worker-environment:work", "env");
  store.set("provider-session:session", {
    id: "session",
    backend: "tot-provider",
    epoch: "fixture",
    state: "running",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    activeInputId: "input",
    selection: {
      profileId: "fixture",
      modelId: "fixture",
      serviceTier: "auto",
      runtimeMode: "approval-required",
      selectionHash: "fixture",
    },
  } satisfies NativeProviderSession);
  store.put("work", {
    id: "work",
    project_id: "project",
    coordinator_id: "tot",
    request: "Inspect",
    prompt: "",
    status: "running",
    created_at: "2026-10-20",
    updated_at: "2026-10-20",
    run_id: "coordinator-run-1",
  });
  const thread: Thread = [];
  const reads: Record<string, unknown>[] = [];
  t.mock.method(c, "source", () => ({ assertCurrent() {}, verify: async () => {} }));
  t.mock.method(worker, "connection", () => ({ environmentId: "env" }));
  t.mock.method(worker, "call", async (_name: T3ToolName, args: Record<string, unknown>) => {
    reads.push(args);
    const after = typeof args.afterPosition === "number" ? args.afterPosition : -1;
    const page = args.itemId
      ? thread.filter((item) => `item-${item.position}` === args.itemId)
      : thread.filter((item) => item.position > after).slice(0, Number(args.limit));
    const rest = thread.filter((item) => item.position > (page.at(-1)?.position ?? after));
    return {
      thread: {
        threadId: "thread",
        projectId: "project",
        latestRunId: "run2",
        itemCount: thread.length,
      },
      items: page.map((item) => ({
        ...item,
        itemId: `item-${item.position}`,
        textTruncated: item.text.length > 20 && !args.itemId,
        nextTextOffset: item.text.length > 20 && !args.itemId ? 20 : null,
        text: args.itemId ? item.text.slice(Number(args.textOffset ?? 0)) : item.text.slice(0, 20),
      })),
      nextPosition: page.at(-1)?.position ?? null,
      hasMore: !args.itemId && rest.length > 0,
    };
  });
  const read = async (args: Record<string, unknown> = {}) => {
    const result = await c.tool("session", "tot_worker_activity", {
      workId: "work",
      threadId: "thread",
      runId: "run2",
      ...args,
    });
    return result as {
      items: { itemId: string; text: string; status: string }[];
      unchanged?: boolean;
      nextPosition: number | null;
    };
  };
  const add = (text: string, extra: Partial<Thread[number]> = {}) =>
    thread.push({
      position: thread.length,
      runId: "run2",
      type: "assistant_message",
      status: "completed",
      text,
      ...extra,
    });
  return { c, store, worker, read, add, reads, thread };
}

test("accepted legacy results use their original connected environment and retain exact task/run scope", async (t) => {
  const f = trackedWorker(t);
  f.add("Legacy result");
  const legacy = {
    connection: () => ({ environmentId: "env" }),
    call: f.worker.call.bind(f.worker),
  };
  t.mock.method(f.worker, "connection", () => ({ environmentId: "native" }));
  f.worker.roles = {
    workerEnvironmentClient: (id: string) => (id === "env" ? legacy : null),
  } as never;
  t.mock.method(f.worker, "call", async () => {
    throw new Error("Read reached the native environment");
  });
  const result = await f.read();
  assert.equal(result.items[0].text, "Legacy result");
  assert.equal((await f.read({ itemId: "item-0", textOffset: 7 })).items[0].text, "result");
  for (const args of [{ workId: "other" }, { runId: "other" }, { threadId: "other" }])
    await assert.rejects(f.read(args), /accepted worker|accepted run/);
  f.store.set("work-worker-environment:work", "other");
  await assert.rejects(f.read(), /accepted worker/);
  f.store.set("work-worker-environment:work", "env");
  legacy.connection = () => ({ environmentId: "changed" });
  await assert.rejects(f.read(), /environment/);
});

test("a default worker read returns only new content in its exact scope, while explicit reads and replay stay whole", async (t) => {
  const f = trackedWorker(t);
  f.add("Older run", { runId: "run1" });
  f.add("First");
  f.add("Second");
  const texts = (page: { items: { text: string }[] }) => page.items.map((item) => item.text);
  assert.deepEqual(texts(await f.read()), ["First", "Second"]);
  assert.equal(f.reads.at(-1)!.afterPosition, undefined, "the first read starts at the beginning");
  const repeat = await f.read();
  assert.equal(repeat.unchanged, true);
  assert.deepEqual(repeat.items, []);
  assert.equal(f.reads.at(-1)!.afterPosition, 2, "the repeat continues after what was inspected");
  f.add("Third");
  assert.deepEqual(texts(await f.read()), ["Third"]);
  assert.deepEqual(texts(await f.read({ replay: true })), ["First", "Second", "Third"]);
  assert.equal(f.reads.at(-1)!.afterPosition, undefined);
  assert.deepEqual(texts(await f.read({ afterPosition: 1 })), ["Second", "Third"]);
  assert.equal(f.reads.at(-1)!.afterPosition, 1, "an explicit cursor is honored as given");
  assert.equal(
    (await f.read()).unchanged,
    true,
    "explicit and replay reads do not move the cursor",
  );
  assert.deepEqual(
    texts(await f.read({ scope: "thread" })),
    ["Older run", "First", "Second", "Third"],
    "the thread scope has its own cursor",
  );
  assert.equal((await f.read({ scope: "thread" })).unchanged, true);
});

test("a default read repeats an unfinished or truncated item until it is whole, and a new coordinator run or rolled-back thread reads again", async (t) => {
  const f = trackedWorker(t);
  f.add("Working on the answer", { status: "running" });
  assert.equal((await f.read()).items[0].status, "running");
  f.thread[0].status = "completed";
  f.thread[0].text = "The finished answer text that is long";
  const settled = await f.read();
  assert.equal(settled.items[0].status, "completed", "the unfinished item is returned again");
  assert.equal((await f.read()).unchanged, true);
  const [truncated] = settled.items as { itemId: string; textTruncated?: boolean }[];
  assert.equal(truncated.textTruncated, true);
  const rest = await f.read({ itemId: truncated.itemId, textOffset: 20 });
  assert.equal(rest.items[0].text, "text that is long");
  assert.equal((await f.read()).unchanged, true, "reading the rest of an item keeps the cursor");
  f.add("Two");
  f.add("Three");
  assert.deepEqual(
    (await f.read()).items.map((item) => item.text),
    ["Two", "Three"],
  );
  f.c.update("work", { run_id: "coordinator-run-2" });
  assert.equal((await f.read()).items.length, 3, "a new coordinator run reads the worker again");
  f.thread.length = 0;
  f.add("After a rollback");
  const rolledBack = await f.read();
  assert.equal(
    rolledBack.items[0].text,
    "After a rollback",
    "a shorter thread is read from the start",
  );
});

test("after a restart, a request check in Tot's conversation inspects only its own task's results", async (t) => {
  const { Store } = await import("../src/store.ts");
  const { T3 } = await import("../src/t3.ts");
  const { T3ChatCoordinator } = await import("../src/chat/coordinator.ts");
  const f = coordinatorFixture(t, T3ChatCoordinator);
  const parent = {
    id: "main",
    backend: "tot-t3",
    epoch: "main-epoch",
    environmentId: "env",
    threadId: "main-thread",
    projectId: "scratch",
    state: "running",
    activeInputId: "control",
    activeRunId: "control-run",
    createdAt: "2026-10-25",
    updatedAt: "2026-10-25",
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelId: "model",
      modelTitle: "Model",
      runtimeMode: "approval-required",
    },
  } as const;
  f.store.set("coordinator-backend", "tot-t3");
  f.store.set("chat-current-session", parent.id);
  f.store.set("chat-session:main", parent);
  const row = {
    id: "task",
    project_id: "project",
    coordinator_id: "tot-t3:main",
    request: "Fix the UI",
    prompt: "",
    status: "waiting_for_workers",
    run_id: "original-run",
    created_at: "2026-10-25",
    updated_at: "2026-10-25",
  };
  f.store.put("work", row);
  const originalSource = {
    backend: "tot-t3",
    sessionId: parent.id,
    epoch: parent.epoch,
    environmentId: parent.environmentId,
    threadId: parent.threadId,
    runId: "original-run",
    messageId: "original-message",
  } as const;
  f.store.set("work-source:task", originalSource);
  const owner = {
    environmentId: "env",
    projectId: "project",
    threadId: "worker",
    runId: "worker-run",
    status: "completed",
  };
  f.store.set("workers:task", [owner]);
  f.store.set("work-worker-environment:task", "env");
  const pending = {
    workId: "task",
    sessionId: parent.id,
    epoch: parent.epoch,
    threadId: parent.threadId,
    runId: "original-run",
    retained: true,
    status: "pending",
    reason: null,
    revision: 2,
  } as const;
  f.store.set("chat-retained-request:task", pending);
  f.store.put("work", { ...row, id: "control", run_id: "control-run", status: "running" });
  f.store.set("work-kind:control", "request-control");
  f.store.set("work-source:control", {
    ...originalSource,
    runId: "control-run",
    messageId: "control-message",
    assignmentWorkId: "task",
  });
  f.store.set("provider-input:control", {
    id: "control",
    workId: "control",
    sessionId: parent.id,
    phase: "accepted",
    kind: "tool-result",
    assignmentWorkId: "task",
    runId: "control-run",
    createdAt: "2026-10-25",
  });
  f.store.set("chat-request-focus:control", { workId: "task", revision: 2 });
  f.store.set("chat-request-control:control", "review-run");
  const scopeTo = (store: InstanceType<typeof Store>, workIds: string[]) =>
    store.set(
      "chat-request-review:main:review-run" as never,
      { sessionId: parent.id, epoch: parent.epoch, runId: "review-run", workIds } as never,
    );
  scopeTo(f.store, ["task"]);
  const receipt = {
    taskId: "child-task",
    childThreadId: "child-thread",
    sessionId: parent.id,
    environmentId: "env",
    threadId: parent.threadId,
    sourceWorkId: "task",
    parentRunId: "original-run",
    accepted: true,
  };
  f.store.set("chat-child-receipt:child-task", receipt);
  // Open the persisted database through a fresh coordinator, with no borrowed in-memory authority.
  const reopened = new Store(f.directory),
    worker = new T3(reopened);
  const chat = new T3ChatCoordinator(
    reopened,
    worker,
    f.directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  t.after(() => {
    chat.close();
    reopened.close();
  });
  chat.synchronized = true;
  // A reopened coordinator holds the session unverified until its stream reports the live run again.
  reopened.set("chat-session:main", { ...reopened.get("chat-session:main")!, state: "running" });
  let workerReads = 0;
  t.mock.method(worker, "connection", () => ({ environmentId: "env" }));
  t.mock.method(worker, "call", async (name: any, args: any) => {
    workerReads++;
    assert.equal(name, "t3_thread_read");
    assert.equal(args.threadId, owner.threadId);
    return {
      thread: { threadId: owner.threadId, projectId: owner.projectId, itemCount: 1 },
      items: [
        {
          itemId: "result",
          position: 0,
          runId: owner.runId,
          type: "assistant_message",
          status: "completed",
          text: "Original worker result",
        },
      ],
      nextPosition: 0,
      hasMore: false,
    };
  });
  const binding = { workId: "task", sourceWorkId: "control", coordinatorRunId: "control-run" };
  assert.doesNotThrow(() => chat.source(binding).assertCurrent());
  const activity = await chat.tool(parent.id, "tot_worker_activity", {
    workId: "task",
    threadId: owner.threadId,
    runId: owner.runId,
  });
  assert.ok(
    activity &&
      typeof activity === "object" &&
      "items" in activity &&
      Array.isArray(activity.items),
  );
  assert.equal(activity.items[0].text, "Original worker result");
  assert.deepEqual(chat.nativeMcp.requestChildren("task").items, [
    { taskId: "child-task", childThreadId: "child-thread" },
  ]);
  for (const patch of [
    { runId: "wrong-run" },
    { threadId: "wrong-thread" },
    { workId: "other-task" },
  ])
    await assert.rejects(
      chat.tool(parent.id, "tot_worker_activity", {
        workId: "task",
        threadId: owner.threadId,
        runId: owner.runId,
        ...patch,
      }),
    );
  scopeTo(reopened, ["other-task"]);
  await assert.rejects(
    chat.tool(parent.id, "tot_worker_activity", {
      workId: "task",
      threadId: owner.threadId,
      runId: owner.runId,
    }),
    /outside the tasks this notification concerns/,
  );
  scopeTo(reopened, ["task"]);
  reopened.set("stop:task", true);
  assert.throws(() => chat.source(binding), /exact active/);
  assert.equal(workerReads, 1);
  assert.deepEqual(reopened.get("work-source:task"), originalSource);
  assert.deepEqual(reopened.get("workers:task"), [owner]);
  assert.deepEqual(reopened.get("chat-retained-request:task"), pending);
  assert.deepEqual(reopened.get("chat-child-receipt:child-task"), receipt);
  assert.equal(reopened.all("work").length, 2, "result reads must not create or replay tasks");
});
