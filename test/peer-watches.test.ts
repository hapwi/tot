import test from "node:test";
import assert from "node:assert/strict";
import { TotHostLinks } from "../src/host-links.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { ThreadWatchHost } from "../src/chat/thread-watch-host.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import type { FleetWatchEvent, FleetWatchThread } from "../src/shared/host-links.ts";
import type { ChatCommand } from "../src/chat/contracts.ts";

const origin = "https://main.tailnet.ts.net",
  environmentId = "peer-environment";
const thread = (status: FleetWatchThread["status"] = "running"): FleetWatchThread => ({
  id: "shared-thread",
  projectId: "project",
  title: "Peer work",
  latestRunId: "shared-run",
  status,
  pendingRuntimeRequest: null,
  lastError: null,
  latestVisibleMessage: {
    id: "reply",
    role: "assistant",
    text: "Worker result",
    updatedAt: "2026-11-09T00:00:00Z",
  },
});
function fixture(t: test.TestContext) {
  const { coordinator: chat, store } = coordinatorFixture(t, T3ChatCoordinator);
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", "main");
  store.set("chat-session:main", {
    backend: "tot-t3",
    id: "main",
    epoch: "epoch",
    threadId: "coordinator",
    projectId: "private",
    environmentId: "primary-environment",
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
  store.set(
    "tot-host-links",
    ["a", "b"].map((id) => ({
      id,
      label: `Host ${id}`,
      instanceId: `instance-${id}`,
      endpoint: `https://${id}.tailnet.ts.net`,
      origin,
      environmentId,
      deviceId: `device-${id}`,
      accessToken: "a".repeat(43),
      scopes: ["read"],
      expiresAt: null,
    })),
  );
  chat.hostLinks = new TotHostLinks(store, () => origin);
  chat.synchronized = true;
  t.mock.method(chat, "refreshInstructions", async () => {});
  t.mock.method(chat.hostLinks, "watchSnapshot", async () => ({
    snapshotSequence: 10,
    threads: [thread()],
    archivedThreads: [],
  }));
  const streams = new Map<
    string,
    {
      item: (event: FleetWatchEvent) => void;
      end: (reason: string) => void;
      cursor: number | undefined;
      closed: boolean;
    }
  >();
  t.mock.method(
    chat.hostLinks,
    "subscribe",
    (...[id, cursor, item, end]: Parameters<typeof chat.hostLinks.subscribe>) => {
      const stream = { item, end, cursor, closed: false };
      streams.set(id, stream);
      return {
        close() {
          stream.closed = true;
        },
      };
    },
  );
  const commands: ChatCommand[] = [];
  t.mock.method(chat, "command", async (command: Parameters<typeof chat.command>[0]) => {
    commands.push(command);
    return { sequence: 30 };
  });
  const snapshot = (id: string, sequence = 10, status: FleetWatchThread["status"] = "running") => {
    const stream = streams.get(id)!;
    stream.item({ kind: "snapshot-start", environmentId, sequence });
    stream.item({
      kind: "snapshot-part",
      environmentId,
      sequence,
      archived: false,
      threads: [thread(status)],
    });
    stream.item({ kind: "snapshot-end", environmentId, sequence });
  };
  return { chat, store, streams, commands, snapshot };
}

test("peer namespaces keep identical IDs separate and deliver into the primary conversation", async (t) => {
  const { chat, store, streams, commands, snapshot } = fixture(t);
  await chat.threadWatchHost.peers.configure({ hostId: "a", action: "watch_all" }, () => {});
  await chat.threadWatchHost.peers.configure({ hostId: "b", action: "watch_all" }, () => {});
  await chat.threadWatchHost.tick();
  snapshot("a");
  snapshot("b");
  assert.equal(commands.length, 0, "known history is not a new report");
  streams.get("a")!.item({
    kind: "thread",
    environmentId,
    sequence: 11,
    archived: false,
    thread: thread("completed"),
  });
  streams.get("b")!.item({
    kind: "thread",
    environmentId,
    sequence: 11,
    archived: false,
    thread: thread("failed"),
  });
  await chat.threadWatchHost.tick();
  chat.saveSession({ ...chat.requireSession(), state: "idle", activeInputId: null });
  await chat.threadWatchHost.tick();
  assert.equal(commands.length, 2);
  assert.notEqual(commands[0]!.commandId, commands[1]!.commandId);
  assert.ok(commands.every((command) => command.threadId === "coordinator"));
  assert.match((commands[0] as Extract<ChatCommand, { type: "message.dispatch" }>).text, /Host a/);
  assert.match((commands[1] as Extract<ChatCommand, { type: "message.dispatch" }>).text, /Host b/);
  const sources = store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'work-source:thread-report:*'")
    .all();
  assert.ok(
    sources.every((row) => JSON.parse(String(row.value)).environmentId === "primary-environment"),
  );
  assert.equal(
    chat.threadWatchHost.peers.view().reduce((sum, view) => sum + view.pendingReports, 0),
    0,
  );
});

test("partial peer snapshots retain the saved cursor and reconnect without a history flood", async (t) => {
  const { chat, store, streams, commands, snapshot } = fixture(t);
  await chat.threadWatchHost.peers.configure({ hostId: "a", action: "watch_all" }, () => {});
  await chat.threadWatchHost.tick();
  snapshot("a");
  streams.get("a")!.item({ kind: "snapshot-start", environmentId, sequence: 20 });
  streams.get("a")!.item({
    kind: "snapshot-part",
    environmentId,
    sequence: 20,
    archived: false,
    threads: [thread("completed")],
  });
  assert.equal(store.get(`chat-thread-watches:main:host:a`)?.cursor, 10);
  streams.get("a")!.end("Peer disconnected");
  chat.threadWatchHost.close();
  chat.threadWatchHost = new ThreadWatchHost(chat);
  await chat.threadWatchHost.tick();
  assert.equal(streams.get("a")!.cursor, 10);
  snapshot("a", 21, "completed");
  await chat.threadWatchHost.tick();
  assert.equal(commands.length, 1);
  assert.equal(store.get(`chat-thread-watches:main:host:a`)?.cursor, 21);
});

test("uncertain cross-host reports retain their exact command through service recreation", async (t) => {
  const { chat, streams, commands, snapshot } = fixture(t);
  t.mock.method(chat, "command", async (command: Parameters<typeof chat.command>[0]) => {
    commands.push(command);
    if (commands.length === 1) throw new Error("uncertain acceptance");
    return { sequence: 30 };
  });
  await chat.threadWatchHost.peers.configure({ hostId: "a", action: "watch_all" }, () => {});
  await chat.threadWatchHost.tick();
  snapshot("a");
  streams.get("a")!.item({
    kind: "thread",
    environmentId,
    sequence: 11,
    archived: false,
    thread: thread("completed"),
  });
  await chat.threadWatchHost.tick();
  assert.equal(chat.threadWatchHost.peers.view()[0]!.pendingReports, 1);
  chat.threadWatchHost.close();
  chat.threadWatchHost = new ThreadWatchHost(chat);
  await chat.threadWatchHost.tick();
  snapshot("a", 11, "completed");
  await chat.threadWatchHost.tick();
  assert.equal(commands.length, 2);
  assert.deepEqual(commands[1], commands[0]);
  assert.equal(chat.threadWatchHost.peers.view()[0]!.pendingReports, 0);
});

test("unwatch-all cancels an enrollment already in flight", async (t) => {
  const { chat } = fixture(t);
  let resolve!: (snapshot: {
    snapshotSequence: number;
    threads: FleetWatchThread[];
    archivedThreads: FleetWatchThread[];
  }) => void;
  t.mock.method(
    chat.hostLinks!,
    "watchSnapshot",
    () =>
      new Promise((value) => {
        resolve = value;
      }),
  );
  const enrolling = chat.threadWatchHost.peers.configure(
    { hostId: "a", action: "watch_all" },
    () => {},
  );
  chat.threadWatchHost.peers.clear(() => {});
  resolve({ snapshotSequence: 20, threads: [thread()], archivedThreads: [] });
  await assert.rejects(enrolling, /settings changed during enrollment/);
  assert.equal(chat.threadWatchHost.peers.view()[0]!.all, false);
});

test("removed peers cannot deliver late callbacks", async (t) => {
  const { chat, store, streams, commands, snapshot } = fixture(t);
  await chat.threadWatchHost.peers.configure({ hostId: "a", action: "watch_all" }, () => {});
  await chat.threadWatchHost.tick();
  snapshot("a");
  const prior = streams.get("a")!;
  store.set("tot-host-links", []);
  await chat.threadWatchHost.tick();
  prior.item({
    kind: "thread",
    environmentId,
    sequence: 11,
    archived: false,
    thread: thread("completed"),
  });
  assert.equal(prior.closed, true);
  assert.equal(commands.length, 0);
  assert.equal(store.get(`chat-thread-watches:main:host:a`)?.cursor, 10);
});

test("pausing suspends peer delivery and resumes from its retained baseline", async (t) => {
  const { chat, store, streams, commands, snapshot } = fixture(t);
  await chat.threadWatchHost.peers.configure({ hostId: "a", action: "watch_all" }, () => {});
  await chat.threadWatchHost.tick();
  snapshot("a");
  const prior = streams.get("a")!;
  store.set("chat-automation:main", { paused: true, at: "2026-11-09T00:00:00Z" });
  await chat.threadWatchHost.tick();
  prior.item({
    kind: "thread",
    environmentId,
    sequence: 11,
    archived: false,
    thread: thread("completed"),
  });
  assert.equal(prior.closed, true);
  assert.equal(commands.length, 0);
  assert.equal(store.get(`chat-thread-watches:main:host:a`)?.cursor, 10);
  store.set("chat-automation:main", { paused: false, at: "2026-11-09T00:00:01Z" });
  await chat.threadWatchHost.tick();
  snapshot("a", 12, "completed");
  await chat.threadWatchHost.tick();
  assert.equal(commands.length, 1);
});

test("a peer organization request never falls back to a local thread with the same ID", async (t) => {
  const { chat, commands } = fixture(t);
  await assert.rejects(
    chat.threadWatchHost.call("tot_thread_organize", {
      hostId: "a",
      threadId: "shared-thread",
      action: "archive",
      clientRequestId: "archive",
    }),
    /no local fallback/i,
  );
  assert.equal(commands.length, 0);
});
