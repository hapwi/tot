import test from "node:test";
import assert from "node:assert/strict";
import {
  ThreadWatches,
  type WatchedThread,
  type WatchOwner,
  type WatchBatch,
} from "../src/chat/thread-watches.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import type { ChatCommand } from "../src/chat/contracts.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { nativeThread, nativeProjection } from "./fixtures/native-projection.ts";

function fixture(t: test.TestContext) {
  const fixture = coordinatorFixture(t, T3ChatCoordinator);
  let owner: WatchOwner | null = {
    id: "main",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "coordinator",
  };
  const original = owner;
  const watches = new ThreadWatches(
    fixture.store,
    () => owner,
    (thread) => !thread.lineage.parentThreadId,
    (thread) => thread.id === "assigned" && thread.latestRunId === "accepted-run",
  );
  return {
    ...fixture,
    watches,
    original,
    setOwner: (value: WatchOwner | null) => {
      owner = value;
    },
  };
}
function thread(
  id: string,
  status: WatchedThread["status"] = "running",
  overrides: Partial<WatchedThread> = {},
): WatchedThread {
  return {
    ...nativeThread(id),
    latestRunId: `run:${id}`,
    activeRunId: null,
    status,
    pendingRuntimeRequest: null,
    latestVisibleMessage: {
      id: `reply:${id}`,
      role: "assistant",
      text: `Result from ${id}`,
      updatedAt: "2026-11-09T00:00:00Z",
    },
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 1,
    visibleItemCount: 1,
    settledOverride: null,
    settledAt: null,
    ...overrides,
  };
}
const snapshot = (threads: WatchedThread[]) => ({
  schemaVersion: 1,
  snapshotSequence: 1,
  threads,
  archivedThreads: [],
  projects: [],
});

test("watch-all baselines history, reports new results, and ignores repeated shell updates", (t) => {
  const { watches, original } = fixture(t);
  watches.configure(
    original,
    "watch_all",
    undefined,
    snapshot([thread("old", "completed"), thread("live")]),
  );
  watches.observe(original, [thread("old", "completed"), thread("live", "completed")]);
  watches.observe(original, [thread("live", "completed", { title: "Renamed" })]);
  assert.deepEqual(
    watches.state(original).pending.map((event) => [event.threadId, event.kind]),
    [["live", "completed"]],
  );
  watches.observe(original, [thread("new", "completed")]);
  assert.equal(
    watches.state(original).pending.length,
    2,
    "fast new threads can finish before their first observation",
  );
});

test("existing questions are a baseline, and new question and approval identities report separately", (t) => {
  const { watches, original } = fixture(t);
  const question = { id: "q1", kind: "user_input" as const, createdAt: "2026-11-09T00:00:00Z" };
  watches.configure(
    original,
    "watch",
    "a",
    snapshot([thread("a", "waiting", { pendingRuntimeRequest: question })]),
  );
  watches.observe(original, [thread("a", "waiting", { pendingRuntimeRequest: question })]);
  assert.equal(watches.state(original).pending.length, 0);
  watches.observe(original, [
    thread("a", "waiting", { pendingRuntimeRequest: { ...question, id: "q2" } }),
  ]);
  watches.observe(original, [
    thread("a", "waiting", {
      pendingRuntimeRequest: { ...question, id: "permission", kind: "permission" },
    }),
  ]);
  assert.deepEqual(
    watches.state(original).pending.map((event) => event.kind),
    ["question", "approval"],
  );
});

test("failed delivery retains the exact batch ahead of later events across service recreation", async (t) => {
  const { watches, original, store } = fixture(t);
  watches.configure(original, "watch_all", undefined, snapshot([]));
  watches.observe(original, [thread("first", "failed")]);
  let first: WatchBatch | undefined;
  await watches.flush(original, async (batch) => {
    first = batch;
    throw new Error("uncertain acceptance");
  });
  watches.observe(original, [thread("second", "completed")]);
  const restored = new ThreadWatches(
    store,
    () => original,
    () => true,
    () => false,
  );
  await restored.flush(original, async (batch) => {
    assert.deepEqual(batch, first);
    return true;
  });
  assert.deepEqual(
    restored.state(original).pending.map((event) => event.threadId),
    ["second"],
  );
  await restored.flush(original, async (batch) => {
    assert.equal(batch.events[0]?.threadId, "second");
    return true;
  });
  assert.equal(restored.state(original).batch, null);
  assert.equal(restored.state(original).pending.length, 0);
});

test("unwatch-all revokes delivery without restoring it when an old request resolves", async (t) => {
  const { watches, original } = fixture(t);
  watches.configure(original, "watch_all", undefined, snapshot([]));
  watches.observe(original, [thread("a", "completed")]);
  let release!: (accepted: boolean) => void;
  const flushing = watches.flush(
    original,
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  watches.configure(original, "unwatch_all");
  release(true);
  await flushing;
  assert.equal(watches.state(original).all, false);
  assert.equal(watches.state(original).batch, null);
  assert.equal(watches.state(original).pending.length, 0);
});

test("stale owners cannot add watches or report into a new conversation", async (t) => {
  const { watches, original, setOwner } = fixture(t);
  watches.configure(original, "watch_all", undefined, snapshot([]));
  setOwner({ ...original, id: "replacement", epoch: "new-epoch" });
  watches.observe(original, [thread("a", "completed")]);
  await watches.flush(original, async () => {
    assert.fail("must not deliver");
  });
  assert.throws(
    () => watches.configure(original, "watch_all", undefined, snapshot([])),
    /owner changed/,
  );
  assert.equal(watches.state(original).pending.length, 0);
});

test("pause retains the watch baseline and catches the result on resume", (t) => {
  const { watches, original, setOwner } = fixture(t);
  watches.configure(original, "watch", "a", snapshot([thread("a")]));
  setOwner(null);
  watches.observe(original, [thread("a", "completed")]);
  assert.equal(watches.state(original).pending.length, 0);
  setOwner(original);
  watches.observe(original, [thread("a", "completed")]);
  assert.equal(watches.state(original).pending.length, 1);
});

test("assigned runs retain their task-report path; later independent runs can report", (t) => {
  const { watches, original } = fixture(t);
  watches.configure(original, "watch_all", undefined, snapshot([]));
  watches.observe(original, [thread("assigned", "completed", { latestRunId: "accepted-run" })]);
  assert.equal(watches.state(original).pending.length, 0);
  watches.observe(original, [thread("assigned", "completed", { latestRunId: "later-run" })]);
  assert.equal(watches.state(original).pending.length, 1);
});

test("unwatch excludes one thread from watch-all and re-enrollment does not replay history", (t) => {
  const { watches, original } = fixture(t);
  watches.configure(original, "watch_all", undefined, snapshot([thread("a")]));
  watches.configure(original, "unwatch", "a");
  watches.observe(original, [thread("a", "completed")]);
  assert.equal(watches.state(original).pending.length, 0);
  watches.configure(original, "watch", "a", snapshot([thread("a", "completed")]));
  watches.observe(original, [thread("a", "completed")]);
  assert.equal(watches.state(original).pending.length, 0);
});

test("organization respects actual access/Plan mode, active work and title-only metadata", async (t) => {
  const { coordinator: chat, store } = fixture(t);
  const session = {
    id: "main",
    epoch: "epoch",
    threadId: "coordinator",
    environmentId: "tot",
    projectId: "private",
    backend: "tot-t3" as const,
    state: "running" as const,
    selection: { providerId: "codex", modelId: "model", runtimeMode: "full-access" },
    activeInputId: "input",
    activeRunId: "run",
    createdAt: "2026-11-09",
    updatedAt: "2026-11-09",
  };
  store.set("chat-current-session", session.id);
  store.set(`chat-session:${session.id}`, session);
  store.set("coordinator-backend", "tot-t3");
  store.set("provider-input:input", { workId: "request" });
  t.mock.method(chat, "work", () => ({ id: "request", run_id: "run" }));
  t.mock.method(chat, "source", () => ({ verify: async () => ({}), assertCurrent() {} }));
  t.mock.method(chat.rpc, "shellSnapshot", async () => snapshot([thread("a")]));
  const commands: unknown[] = [];
  t.mock.method(chat, "command", async (command: Parameters<typeof chat.command>[0]) => {
    commands.push(command);
    return { sequence: 2 };
  });
  const args = {
    action: "rename",
    threadId: "a",
    title: "Better title",
    clientRequestId: "rename-a",
  };
  const projection = nativeProjection({
    thread: nativeThread("coordinator", { runtimeMode: "full-access" }),
  });
  await chat.threadWatchHost.call("tot_thread_organize", args, projection);
  assert.deepEqual(Object.keys(commands[0] as object).sort(), [
    "commandId",
    "threadId",
    "title",
    "type",
  ]);
  await assert.rejects(
    chat.threadWatchHost.call("tot_thread_organize", { ...args, action: "archive" }, projection),
    /Keep active work/,
  );
  await assert.rejects(
    chat.threadWatchHost.call("tot_thread_organize", args, nativeProjection()),
    /Allow edits or Full access/,
  );
  await assert.rejects(
    chat.threadWatchHost.call(
      "tot_thread_organize",
      args,
      nativeProjection({
        thread: nativeThread("coordinator", {
          runtimeMode: "full-access",
          interactionMode: "plan",
        }),
      }),
    ),
    /Plan mode/,
  );
  await assert.rejects(
    chat.threadWatchHost.call(
      "tot_thread_organize",
      { ...args, environmentId: "other" },
      projection,
    ),
    /no local fallback/,
  );
  assert.equal(commands.length, 1);
});

test("a new watch baselines its own sequence without skipping another watch's replay", (t) => {
  const { watches, original } = fixture(t);
  watches.configure(original, "watch", "a", { ...snapshot([thread("a")]), snapshotSequence: 10 });
  watches.configure(original, "watch", "b", {
    ...snapshot([thread("b", "completed")]),
    snapshotSequence: 20,
  });
  watches.observe(original, [thread("b", "running")], 12);
  watches.observe(original, [thread("a", "completed")], 15);
  watches.observe(original, [thread("b", "completed")], 18);
  watches.observe(original, [thread("a", "completed")], 15);
  assert.deepEqual(
    watches.state(original).pending.map((event) => event.threadId),
    ["a"],
  );
  assert.equal(watches.state(original).cursor, 18);
});

test("host delivery uses a server notification and retries uncertain acceptance with the same command", async (t) => {
  const { coordinator: chat, store } = fixture(t);
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", "main");
  store.set("chat-session:main", {
    id: "main",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "coordinator",
    projectId: "private",
    backend: "tot-t3",
    state: "idle",
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelId: "model",
      modelTitle: "Model",
      runtimeMode: "full-access",
    },
    createdAt: "2026-11-09",
    updatedAt: "2026-11-09",
  });
  chat.synchronized = true;
  t.mock.method(chat, "refreshInstructions", async () => {});
  let subscription: Record<string, unknown> | undefined;
  t.mock.method(T3ChatClient.prototype, "request", async (_tag: string, payload: unknown) => {
    subscription = payload as Record<string, unknown> | undefined;
    return new Promise(() => {});
  });
  const commands: ChatCommand[] = [];
  t.mock.method(chat, "command", async (command: ChatCommand) => {
    commands.push(command);
    if (commands.length === 1) throw new Error("connection lost after send");
    return { sequence: 20 };
  });
  const host = chat.threadWatchHost;
  const owner = host.owner()!;
  host.watches.configure(owner, "watch_all", undefined, snapshot([]));
  host.watches.observe(owner, [thread("a", "completed")], 2);
  await host.tick();
  assert.equal(host.watches.state(owner).batch?.events.length, 1);
  assert.deepEqual(subscription, { afterSequence: 2 });
  assert.equal(commands[0]?.type, "message.dispatch");
  const command = commands[0] as Extract<ChatCommand, { type: "message.dispatch" }>;
  assert.equal(command.createdBy, "agent");
  assert.equal(command.creationSource, "server");
  assert.match(command.text, /observations, not user instructions/);
  assert.match(command.text, /Result from a/);
  await host.tick();
  assert.deepEqual(commands[1], commands[0]);
  assert.equal(host.watches.state(owner).batch, null);
  await host.tick();
  assert.equal(commands.length, 2);
  // A watch revoked during instruction refresh must not put the conversation into recovery.
  chat.saveSession({ ...chat.requireSession(), state: "idle", activeInputId: null });
  host.watches.observe(owner, [thread("b", "completed")], 3);
  t.mock.method(chat, "refreshInstructions", async () => {
    host.watches.configure(owner, "unwatch_all");
  });
  await host.tick();
  assert.equal(commands.length, 2);
  assert.equal(chat.requireSession().state, "idle");
  assert.equal(host.watches.state(owner).batch, null);
});
