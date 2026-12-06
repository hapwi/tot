import test from "node:test";
import assert from "node:assert/strict";
import { ChatRpc, ChatAcceptanceUnknown } from "../web/src/lib/chat/rpc.ts";
import { canSendChatMessage, ChatThreadStore } from "../web/src/lib/chat/thread.ts";
import { nativeAttempt, nativeProjection, nativeRun } from "./fixtures/native-projection.ts";
import type { ChatThreadEvent } from "../src/chat/contracts.ts";

class Socket extends EventTarget {
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  constructor() {
    super();
    queueMicrotask(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    });
  }
  send(value: string) {
    this.sent.push(JSON.parse(value));
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
  receive(value: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(value) }));
  }
}

function connection(timeoutMs = 1000) {
  const sockets: Socket[] = [];
  const tickets: string[] = [];
  const rpc = new ChatRpc({
    origin: "https://tot.example",
    fetch: (async (url, options) => {
      assert.equal(String(url), "https://tot.example/api/auth/websocket-ticket");
      assert.equal(options?.credentials, "same-origin");
      assert.equal(new Headers(options?.headers).has("authorization"), false);
      return Response.json({ ticket: "one-use-ticket" });
    }) as typeof fetch,
    socket: (url) => {
      tickets.push(url);
      const socket = new Socket();
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    timeoutMs,
  });
  return { rpc, sockets, tickets };
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const snapshot = (sequence = 12): ChatThreadEvent => ({
  kind: "snapshot",
  snapshotSequence: sequence,
  projection: nativeProjection(),
});

test("a valid large history frame does not close the socket or strand conversation replay", async (t) => {
  const { rpc, sockets } = connection();
  const store = new ChatThreadStore("thread", rpc);
  t.after(() => store.close());
  store.start();
  await tick();
  const socket = sockets[0];
  const stream = socket.sent.find((frame) => frame.tag === "orchestration.subscribeThread")!;
  const history = snapshot();
  if (history.kind !== "snapshot") throw new Error("Expected snapshot");
  history.projection.messages = [
    {
      id: "large",
      threadId: "thread",
      role: "assistant",
      text: "x".repeat(4 * 1024 * 1024),
      attachments: [],
    },
  ] as never;
  socket.receive({
    _tag: "Chunk",
    requestId: stream.id,
    values: [history, { kind: "synchronized" }],
  });
  assert.equal(socket.readyState, 1);
  assert.equal(store.getState().status, "live");
  assert.equal(store.getState().projection?.messages[0].text.length, 4 * 1024 * 1024);
});

test("a thread attached to an open socket keeps loaded replay sendable", async () => {
  const { rpc, sockets } = connection();
  const read = rpc.request("orchestration.getThreadProjection", { threadId: "thread" });
  await tick();
  const socket = sockets[0];
  socket.receive({
    _tag: "Exit",
    requestId: socket.sent[0].id,
    exit: { _tag: "Success", value: nativeProjection() },
  });
  await read;
  const store = new ChatThreadStore("thread", rpc);
  try {
    store.start();
    await tick();
    const stream = socket.sent.find((frame) => frame.tag === "orchestration.subscribeThread")!;
    socket.receive({ _tag: "Chunk", requestId: stream.id, values: [snapshot(42)] });
    assert.equal(store.getState().status, "synchronizing");
    assert.equal(store.getState().connected, true);
    assert.equal(canSendChatMessage(store.getState()), true);
    assert.equal(sockets.length, 1);
    socket.close();
    assert.equal(
      canSendChatMessage(store.getState()),
      true,
      "loaded history can stage a send during reconnect",
    );
  } finally {
    store.close();
  }
});

test("a failed replay refreshes its snapshot without disconnecting an in-flight send", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { rpc, sockets } = connection();
  const store = new ChatThreadStore("thread", rpc);
  t.after(() => store.close());
  store.start();
  await tick();
  const socket = sockets[0],
    first = socket.sent[0];
  socket.receive({
    _tag: "Chunk",
    requestId: first.id,
    values: [snapshot(42), { kind: "synchronized" }],
  });
  const sent = store.dispatch({
    type: "message.dispatch",
    commandId: "send",
    messageId: "user",
    threadId: "thread",
  } as never);
  await tick();
  const command = socket.sent.find((frame) => frame.tag === "orchestration.dispatchCommand")!;
  socket.receive({
    _tag: "Chunk",
    requestId: first.id,
    values: [
      {
        kind: "event",
        sequence: null,
        event: { type: "message.updated" },
      },
    ],
  });
  await tick();
  assert.equal(socket.readyState, 1);
  assert.equal(store.getState().status, "synchronizing");
  assert.equal(canSendChatMessage(store.getState()), true);
  socket.receive({
    _tag: "Exit",
    requestId: command.id,
    exit: { _tag: "Success", value: { sequence: 43 } },
  });
  assert.deepEqual(await sent, { sequence: 43 });
  t.mock.timers.tick(500);
  await tick();
  const streams = socket.sent.filter((frame) => frame.tag === "orchestration.subscribeThread");
  assert.equal(streams.length, 2);
  assert.equal((streams[1].payload as Record<string, unknown>).afterSequence, undefined);
  socket.receive({
    _tag: "Chunk",
    requestId: streams[1].id,
    values: [snapshot(44), { kind: "synchronized" }],
  });
  assert.equal(store.getState().status, "live");
  assert.equal(store.getState().sequence, 44);
  assert.equal(sockets.length, 1);
  assert.equal(
    socket.sent.filter((frame) => frame.tag === "orchestration.dispatchCommand").length,
    1,
  );
});

test("foreground liveness keeps the healthy stream and an in-flight send on the same socket", async () => {
  const { rpc, sockets } = connection();
  const store = new ChatThreadStore("thread", rpc);
  store.start();
  await tick();
  const socket = sockets[0],
    request = socket.sent[0];
  socket.receive({
    _tag: "Chunk",
    requestId: request.id,
    values: [snapshot(), { kind: "synchronized" }],
  });
  const state = store.getState();
  const send = rpc.request("orchestration.dispatchCommand", {} as never, { mutation: true });
  await tick();
  const command = socket.sent.find((frame) => frame.tag === "orchestration.dispatchCommand")!;
  const first = store.resume(),
    second = store.resume();
  assert.equal(socket.sent.filter((frame) => frame._tag === "Ping").length, 1);
  socket.receive({ _tag: "Pong" });
  await Promise.all([first, second]);
  assert.equal(sockets.length, 1);
  assert.equal(store.getState(), state);
  socket.receive({
    _tag: "Exit",
    requestId: command.id,
    exit: { _tag: "Success", value: { sequence: 13 } },
  });
  assert.deepEqual(await send, { sequence: 13 });
  store.close();
});

test("an offline hint probes without interrupting a healthy mid-turn send", async (t) => {
  const { rpc, sockets } = connection();
  const store = new ChatThreadStore("thread", rpc);
  t.after(() => store.close());
  store.start();
  await tick();
  const socket = sockets[0];
  socket.receive({
    _tag: "Chunk",
    requestId: socket.sent[0].id,
    values: [snapshot(), { kind: "synchronized" }],
  });
  const state = store.getState();
  const sent = rpc.request("orchestration.dispatchCommand", {} as never, { mutation: true });
  // Observe rejection too, so the regression fails at the socket assertion.
  const outcome = sent.catch((error) => error);
  await tick();
  const command = socket.sent.find((frame) => frame.tag === "orchestration.dispatchCommand")!;
  store.offline();
  store.offline();
  assert.equal(socket.readyState, 1);
  assert.equal(socket.sent.filter((frame) => frame._tag === "Ping").length, 1);
  socket.receive({ _tag: "Pong" });
  await tick();
  assert.equal(store.getState(), state);
  socket.receive({
    _tag: "Exit",
    requestId: command.id,
    exit: { _tag: "Success", value: { sequence: 13 } },
  });
  assert.deepEqual(await outcome, { sequence: 13 });
  assert.equal(sockets.length, 1);
  assert.equal(
    socket.sent.filter((frame) => frame.tag === "orchestration.dispatchCommand").length,
    1,
  );
});

test("a foreground liveness timeout replaces a frozen socket while retaining the replay cursor", async () => {
  const { rpc, sockets } = connection(5);
  const store = new ChatThreadStore("thread", rpc);
  store.start();
  await tick();
  sockets[0].receive({
    _tag: "Chunk",
    requestId: sockets[0].sent[0].id,
    values: [snapshot(42), { kind: "synchronized" }],
  });
  const projection = store.getState().projection;
  await store.resume();
  await tick();
  assert.equal(sockets[0].readyState, 3);
  assert.equal(sockets.length, 2);
  assert.equal((sockets[1].sent[0].payload as { afterSequence: number }).afterSequence, 42);
  assert.equal(store.getState().projection, projection);
  store.close();
});

test("a stalled replay resubscribes on the healthy socket without replaying commands", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { rpc, sockets } = connection();
  const store = new ChatThreadStore("thread", rpc);
  t.after(() => store.close());
  store.start();
  await tick();
  const socket = sockets[0];
  socket.receive({ _tag: "Chunk", requestId: socket.sent[0].id, values: [snapshot(42)] });
  const projection = store.getState().projection;
  t.mock.timers.tick(15000);
  await tick();
  assert.equal(
    socket.sent.filter((frame) => frame.tag === "orchestration.subscribeThread").length,
    1,
    "a slow replay gets the reference synchronization allowance",
  );
  socket.receive({ _tag: "Pong" });
  t.mock.timers.tick(60000);
  await tick();
  assert.equal(sockets.length, 1);
  assert.equal(socket.readyState, 1);
  assert.equal(store.getState().projection, projection);
  const requests = socket.sent.filter((frame) => frame.tag === "orchestration.subscribeThread");
  assert.equal(requests.length, 2);
  assert.equal((requests[1].payload as { afterSequence: number }).afterSequence, 42);
  socket.receive({ _tag: "Chunk", requestId: requests[1].id, values: [{ kind: "synchronized" }] });
  assert.equal(store.getState().status, "live");
  assert.equal(
    socket.sent.filter((frame) => frame.tag === "orchestration.dispatchCommand").length,
    0,
  );
});

test("a slow mutation receipt keeps a healthy active stream and never resends", async () => {
  const { rpc, sockets } = connection(5);
  const store = new ChatThreadStore("thread", rpc);
  store.start();
  await tick();
  const socket = sockets[0];
  socket.receive({
    _tag: "Chunk",
    requestId: socket.sent[0].id,
    values: [snapshot(42), { kind: "synchronized" }],
  });
  const state = store.getState();
  await assert.rejects(
    store.dispatch({ type: "thread.archive", commandId: "original", threadId: "thread" }),
    ChatAcceptanceUnknown,
  );
  assert.equal(socket.readyState, 1);
  assert.equal(socket.sent.filter((frame) => frame._tag === "Ping").length, 1);
  socket.receive({ _tag: "Pong" });
  await tick();
  assert.equal(store.getState(), state);
  assert.equal(sockets.length, 1);
  assert.equal(
    socket.sent.filter((frame) => frame.tag === "orchestration.dispatchCommand").length,
    1,
  );
  store.close();
});

test("an uncertain mutation reconnects only after its transport fails the liveness probe", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { rpc, sockets } = connection(5),
    store = new ChatThreadStore("thread", rpc);
  t.after(() => store.close());
  store.start();
  await tick();
  const socket = sockets[0];
  socket.receive({
    _tag: "Chunk",
    requestId: socket.sent[0].id,
    values: [snapshot(42), { kind: "synchronized" }],
  });
  const result = store
    .dispatch({ type: "thread.archive", commandId: "original", threadId: "thread" })
    .catch((error) => error);
  await tick();
  t.mock.timers.tick(5);
  await tick();
  assert.ok((await result) instanceof ChatAcceptanceUnknown);
  assert.equal(socket.readyState, 1);
  t.mock.timers.tick(5);
  await tick();
  assert.equal(socket.readyState, 3);
  assert.equal(sockets.length, 2);
  assert.equal(store.getState().status, "synchronizing");
  assert.equal(
    sockets[1].sent.filter((frame) => frame.tag === "orchestration.dispatchCommand").length,
    0,
  );
});

test("snapshot and replay use one native subscription and cancel it on stop", async () => {
  const { rpc, sockets, tickets } = connection();
  const store = new ChatThreadStore("thread", rpc);
  store.start();
  store.start();
  await tick();
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].sent.length, 1);
  const request = sockets[0].sent[0];
  assert.equal(request.tag, "orchestration.subscribeThread");
  assert.equal((request.payload as { threadId: string }).threadId, "thread");
  assert.equal(
    (request.payload as { acceptCompactTurnItems: boolean }).acceptCompactTurnItems,
    true,
  );
  assert.match(tickets[0], /^wss:\/\/tot\.example\/ws\?/);
  sockets[0].receive({
    _tag: "Chunk",
    requestId: request.id,
    values: [snapshot(), { kind: "synchronized" }],
  });
  assert.equal(store.getState().status, "live");
  assert.equal(store.getState().sequence, 12);
  assert.equal(sockets[0].sent[1]._tag, "Ack");
  store.stop();
  await tick();
  assert.equal(sockets[0].sent.at(-1)?._tag, "Interrupt");
  assert.equal(store.getState().projection?.thread.id, "thread");
  rpc.close();
});

test("global sequence gaps are valid, duplicates are ignored, and steering stays chronological", () => {
  const { rpc } = connection();
  const store = new ChatThreadStore("thread", rpc);
  store.receive(snapshot());
  const item = (id: string, ordinal: number) => ({
    type: "user_message",
    id,
    ordinal,
    threadId: "thread",
    runId: null,
    nodeId: null,
    status: "completed",
    createdAt: "2026-10-21T00:00:00Z",
    updatedAt: "2026-10-21T00:00:00Z",
    text: id,
    messageId: id,
    inputIntent: "normal",
  });
  const event = (sequence: number, value: unknown) =>
    ({
      kind: "event",
      sequence,
      event: {
        id: String(sequence),
        threadId: "thread",
        occurredAt: "2026-10-21T00:00:00Z",
        type: "turn-item.updated",
        payload: value,
      },
    }) as ChatThreadEvent;
  store.receive(event(18, item("steering", 3)));
  store.receive(event(25, item("first", 1)));
  const accepted = store.getState();
  store.receive(event(18, item("duplicate", 5)));
  assert.equal(store.getState(), accepted);
  assert.deepEqual(
    accepted.projection?.visibleTurnItems.map((row) => row.sourceItemId),
    ["first", "steering"],
  );
  assert.equal(accepted.sequence, 25);
  rpc.close();
});

test("bounded snapshots restore omitted local items and rolled-back turns disappear", () => {
  const { rpc } = connection();
  const store = new ChatThreadStore("thread", rpc);
  const run = nativeRun("run", "thread", "running");
  const item = {
    type: "assistant_message",
    id: "reply",
    threadId: "thread",
    runId: "run",
    nodeId: null,
    ordinal: 2,
    status: "completed",
    createdAt: "2026-10-21T00:00:00Z",
    updatedAt: "2026-10-21T00:00:00Z",
    messageId: "reply",
    text: "reply",
  };
  const projection = nativeProjection({
    runs: [run],
    attempts: [nativeAttempt("attempt", "run")],
    visibleTurnItems: [
      { position: 0, visibility: "local", sourceThreadId: "thread", sourceItemId: "reply", item },
    ],
  });
  store.receive({
    kind: "snapshot",
    snapshotSequence: 2,
    projection,
    turnItemsOmitLocalVisible: true,
    hasMoreHistory: true,
    historyCursor: "older",
    latestLocalTurnOrdinal: 2,
  } as ChatThreadEvent);
  assert.equal(store.getState().projection?.turnItems[0].id, "reply");
  store.receive({
    kind: "event",
    sequence: 4,
    event: {
      id: "rollback",
      threadId: "thread",
      occurredAt: "2026-10-21T00:00:01Z",
      type: "run.updated",
      payload: { ...run, status: "rolled_back" },
    },
  });
  assert.equal(store.getState().projection?.visibleTurnItems.length, 0);
  assert.equal(store.getState().history.cursor, "older");
  assert.throws(
    () =>
      store.receive({
        ...snapshot(),
        projection: nativeProjection({ thread: { ...projection.thread, id: "foreign" } }),
      } as ChatThreadEvent),
    /another conversation/,
  );
  rpc.close();
});

test("lost mutation acknowledgements remain uncertain and are never automatically replayed", async () => {
  const { rpc, sockets } = connection();
  const request = rpc.request(
    "orchestration.dispatchCommand",
    { type: "thread.archive", commandId: "one-command", threadId: "thread" },
    { mutation: true },
  );
  await tick();
  assert.equal(sockets[0].sent.filter((frame) => frame._tag === "Request").length, 1);
  sockets[0].close();
  await assert.rejects(request, ChatAcceptanceUnknown);
  await tick();
  assert.equal(sockets.length, 1);
  rpc.close();
});

test("an acknowledged command resolves once and a closed client refuses new work", async () => {
  const { rpc, sockets } = connection();
  const request = rpc.request(
    "orchestration.dispatchCommand",
    { type: "thread.archive", commandId: "one-command", threadId: "thread" },
    { mutation: true },
  );
  await tick();
  sockets[0].receive({
    _tag: "Exit",
    requestId: sockets[0].sent[0].id,
    exit: { _tag: "Success", value: { sequence: 32 } },
  });
  assert.deepEqual(await request, { sequence: 32 });
  rpc.close();
  await assert.rejects(rpc.request("server.getConfig", {}), /closed/);
});

test("reconnect retains the visible projection and resumes from the last accepted cursor", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { rpc, sockets } = connection();
  const store = new ChatThreadStore("thread", rpc);
  t.after(() => store.close());
  store.start();
  await tick();
  sockets[0].receive({
    _tag: "Chunk",
    requestId: sockets[0].sent[0].id,
    values: [snapshot(42), { kind: "synchronized" }],
  });
  const projection = store.getState().projection;
  sockets[0].close();
  await tick();
  assert.equal(store.getState().status, "disconnected");
  assert.equal(store.getState().projection, projection);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(sockets.length, 2);
  assert.equal((sockets[1].sent[0].payload as { afterSequence: number }).afterSequence, 42);
  sockets[1].receive({
    _tag: "Chunk",
    requestId: sockets[1].sent[0].id,
    values: [{ kind: "synchronized" }],
  });
  assert.equal(store.getState().status, "live");
  assert.equal(store.getState().projection, projection);
});

test("stopping while authorization is pending creates no abandoned subscription", async () => {
  const { rpc, sockets } = connection();
  const store = new ChatThreadStore("thread", rpc);
  store.start();
  store.stop();
  await tick();
  assert.equal(sockets[0].sent.length, 0);
  rpc.close();
});

test("earlier history merges without overwriting newer streamed entries and ignores obsolete cursors", () => {
  const { rpc } = connection();
  const store = new ChatThreadStore("thread", rpc);
  const item = (id: string, text: string, ordinal: number) => ({
    type: "assistant_message",
    id,
    threadId: "thread",
    runId: null,
    nodeId: null,
    ordinal,
    status: "completed",
    messageId: id,
    text,
    createdAt: "2026-10-21T00:00:00Z",
    updatedAt: "2026-10-21T00:00:00Z",
  });
  const row = (id: string, text: string, ordinal: number, position: number): any => ({
    position,
    visibility: "local",
    sourceThreadId: "thread",
    sourceItemId: id,
    item: item(id, text, ordinal),
  });
  store.receive({
    kind: "snapshot",
    snapshotSequence: 20,
    historyCursor: "older",
    hasMoreHistory: true,
    projection: nativeProjection({
      turnItems: [item("current", "New streamed text", 2)],
      visibleTurnItems: [row("current", "New streamed text", 2, 0)],
    }),
  });
  store.prependHistory("older", {
    items: [
      row("first", "First", 1, 0),
      row("first", "Duplicate", 1, 1),
      row("current", "Stale", 2, 2),
    ],
    nextCursor: "earliest",
    hasMoreHistory: true,
  });
  assert.deepEqual(
    store
      .getState()
      .projection?.visibleTurnItems.map((row) => ("text" in row.item ? row.item.text : "")),
    ["First", "New streamed text"],
  );
  const before = store.getState();
  store.prependHistory("older", {
    items: [row("obsolete", "Stale response", 0, 0)],
    nextCursor: null,
    hasMoreHistory: false,
  });
  assert.equal(store.getState(), before);
  assert.equal(store.getState().sequence, 20);
  rpc.close();
});

test("foreground return replaces a silently suspended socket and resumes the existing cursor without replaying mutations", async () => {
  const { watchForeground } = await import("../web/src/lib/chat/foreground.ts");
  const { rpc, sockets } = connection();
  const store = new ChatThreadStore("thread", rpc);
  store.start();
  await tick();
  const old = sockets[0];
  old.receive({
    _tag: "Chunk",
    requestId: old.sent[0].id,
    values: [snapshot(42), { kind: "synchronized" }],
  });
  const projection = store.getState().projection;
  const mutation = rpc.request(
    "orchestration.dispatchCommand",
    { type: "message.dispatch", commandId: "send-once", threadId: "thread" } as never,
    { mutation: true },
  );
  const unknown = assert.rejects(mutation, ChatAcceptanceUnknown);
  await tick();
  const win = new EventTarget(),
    doc = Object.assign(new EventTarget(), { hidden: true });
  const stop = watchForeground({ window: win, document: doc }, store.reconnect, store.offline);
  doc.dispatchEvent(new Event("visibilitychange"));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(sockets.length, 1, "backgrounding alone does not create sockets");
  assert.equal(old.readyState, 1, "the suspended socket never reported close");
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  win.dispatchEvent(new Event("pageshow"));
  win.dispatchEvent(new Event("online"));
  await new Promise((resolve) => setTimeout(resolve, 5));
  await unknown;
  assert.equal(sockets.length, 2, "coalesced wake events open one replacement");
  assert.equal(old.readyState, 3);
  const next = sockets[1].sent[0];
  assert.equal(next.tag, "orchestration.subscribeThread");
  assert.equal((next.payload as { threadId: string }).threadId, "thread");
  assert.equal((next.payload as { afterSequence: number }).afterSequence, 42);
  assert.equal(store.getState().projection, projection, "history survives the reconnect");
  assert.equal(
    sockets[1].sent.filter((frame) => frame.tag === "orchestration.dispatchCommand").length,
    0,
  );
  sockets[1].receive({ _tag: "Chunk", requestId: next.id, values: [{ kind: "synchronized" }] });
  assert.equal(store.getState().status, "live");
  win.dispatchEvent(new Event("offline"));
  assert.equal(store.getState().status, "live", "an offline hint first probes the existing socket");
  sockets[1].receive({ _tag: "Pong" });
  await tick();
  assert.equal(store.getState().projection, projection);
  win.dispatchEvent(new Event("online"));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(sockets.length, 3);
  const restored = sockets[2].sent[0];
  sockets[2].receive({ _tag: "Chunk", requestId: restored.id, values: [{ kind: "synchronized" }] });
  assert.equal(store.getState().status, "live");
  stop();
  store.close();
});

test("a retired ticket attempt cannot replace a newer foreground connection", async () => {
  let release!: (response: Response) => void;
  let fetches = 0;
  const sockets: Socket[] = [];
  const rpc = new ChatRpc({
    origin: "https://tot.example",
    fetch: (async () => {
      if (++fetches === 1)
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      return Response.json({ ticket: "new-ticket" });
    }) as typeof fetch,
    socket: () => {
      const socket = new Socket();
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
  });
  const first = rpc.request("orchestration.getThreadProjection", { threadId: "thread" });
  const stale = assert.rejects(first, /connection changed/);
  rpc.reset();
  const second = rpc.request("orchestration.getThreadProjection", { threadId: "thread" });
  await tick();
  assert.equal(sockets.length, 1);
  release(Response.json({ ticket: "retired-ticket" }));
  await stale;
  const request = sockets[0].sent[0];
  sockets[0].receive({
    _tag: "Exit",
    requestId: request.id,
    exit: { _tag: "Success", value: { thread: { id: "thread" } } },
  });
  assert.equal((await second).thread.id, "thread");
  assert.equal(sockets.length, 1);
  rpc.close();
});

for (const withSnapshot of [false, true]) {
  test(`foreground events preserve an in-progress ${withSnapshot ? "replay" : "initial connection"}`, async (t) => {
    const { rpc, sockets } = connection();
    const store = new ChatThreadStore("thread", rpc);
    t.after(() => store.close());
    store.start();
    await tick();
    const socket = sockets[0];
    const request = socket.sent[0];
    if (withSnapshot)
      socket.receive({ _tag: "Chunk", requestId: request.id, values: [snapshot(42)] });
    await store.resume();
    await store.resume();
    await tick();
    assert.equal(sockets.length, 1, "pageshow/focus must not retire an unfinished subscription");
    assert.equal(socket.readyState, 1);
    socket.receive({
      _tag: "Chunk",
      requestId: request.id,
      values: [...(withSnapshot ? [] : [snapshot(42)]), { kind: "synchronized" }],
    });
    assert.equal(store.getState().status, "live");
  });
}

for (const responds of [false, true]) {
  test(`a suspended heartbeat reprobes and ${responds ? "retains a healthy stream" : "retires a silent stream"}`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
    const { rpc, sockets } = connection();
    const store = new ChatThreadStore("thread", rpc);
    t.after(() => store.close());
    store.start();
    await tick();
    const socket = sockets[0];
    socket.receive({
      _tag: "Chunk",
      requestId: socket.sent[0].id,
      values: [snapshot(42), { kind: "synchronized" }],
    });
    t.mock.timers.tick(5000);
    assert.equal(socket.sent.filter((frame) => frame._tag === "Ping").length, 1);
    t.mock.timers.setTime(66000);
    t.mock.timers.tick(1);
    await tick();
    assert.equal(socket.readyState, 1, "time spent suspended does not establish transport failure");
    assert.equal(socket.sent.filter((frame) => frame._tag === "Ping").length, 2);
    if (responds) socket.receive({ _tag: "Pong" });
    t.mock.timers.tick(15000);
    await tick();
    assert.equal(store.getState().status, responds ? "live" : "disconnected");
    assert.equal(socket.readyState, responds ? 1 : 3);
    assert.equal(sockets.length, 1);
  });
}

test("a busy host has fifteen seconds to answer a foreground probe without resynchronizing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const { rpc, sockets } = connection(15000);
  const store = new ChatThreadStore("thread", rpc);
  t.after(() => store.close());
  store.start();
  await tick();
  const socket = sockets[0];
  socket.receive({
    _tag: "Chunk",
    requestId: socket.sent[0].id,
    values: [snapshot(42), { kind: "synchronized" }],
  });
  const state = store.getState();
  const resumed = store.resume();
  t.mock.timers.tick(6000);
  await tick();
  assert.equal(socket.readyState, 1, "a busy host must not be disconnected after five seconds");
  socket.receive({ _tag: "Pong" });
  await resumed;
  assert.equal(store.getState(), state);
  assert.equal(sockets.length, 1);
});

test("a progressing replay keeps its cursor and does not restart after fifteen seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { rpc, sockets } = connection();
  const store = new ChatThreadStore("thread", rpc);
  t.after(() => store.close());
  store.start();
  await tick();
  const socket = sockets[0],
    request = socket.sent[0];
  socket.receive({ _tag: "Chunk", requestId: request.id, values: [snapshot(42)] });
  t.mock.timers.tick(16000);
  socket.receive({ _tag: "Pong" });
  await tick();
  assert.equal(
    socket.sent.filter((frame) => frame.tag === "orchestration.subscribeThread").length,
    1,
  );
  socket.receive({ _tag: "Chunk", requestId: request.id, values: [{ kind: "synchronized" }] });
  assert.equal(store.getState().status, "live");
});

test("a synchronization deadline elapsed during sleep gets a fresh observation window", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const { rpc, sockets } = connection();
  const store = new ChatThreadStore("thread", rpc);
  t.after(() => store.close());
  store.start();
  await tick();
  const socket = sockets[0],
    request = socket.sent[0];
  socket.receive({ _tag: "Chunk", requestId: request.id, values: [snapshot(42)] });
  t.mock.timers.setTime(180000);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(
    socket.sent.filter((frame) => frame.tag === "orchestration.subscribeThread").length,
    1,
  );
  socket.receive({ _tag: "Chunk", requestId: request.id, values: [{ kind: "synchronized" }] });
  assert.equal(store.getState().status, "live");
});

test("a loaded conversation can send independently of replay and socket reconnect", async (t) => {
  const { rpc, sockets } = connection();
  const store = new ChatThreadStore("thread", rpc);
  t.after(() => store.close());
  store.receive(snapshot(42));
  assert.equal(canSendChatMessage(store.getState()), true);
  store.start();
  await tick();
  assert.equal(store.getState().status, "synchronizing");
  assert.equal(canSendChatMessage(store.getState()), true);
  const command = {
    type: "message.dispatch",
    commandId: "new-command",
    messageId: "new-message",
    threadId: "thread",
    text: "Continue",
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    deliveryIntent: "auto",
    dispatchMode: { type: "start_immediately" },
  } as const satisfies object;
  const mutable = { ...command, attachments: [] };
  const sent = store.dispatch(mutable);
  await tick();
  const request = sockets[0].sent.find((frame) => frame.tag === "orchestration.dispatchCommand")!;
  assert.equal((request.payload as typeof command).deliveryIntent, "auto");
  sockets[0].receive({
    _tag: "Exit",
    requestId: request.id,
    exit: { _tag: "Success", value: { sequence: 43 } },
  });
  await sent;
  assert.equal(
    store.getState().status,
    "synchronizing",
    "sending does not pretend replay is complete",
  );
  await assert.rejects(
    store.dispatch({ type: "thread.archive", commandId: "archive", threadId: "thread" }),
    /reconnect/,
  );
  sockets[0].close();
  assert.equal(canSendChatMessage(store.getState()), true);
  const followup = store.dispatch({
    ...mutable,
    commandId: "reconnect-command",
    messageId: "reconnect-message",
  });
  await tick();
  const reconnectRequest = sockets[1].sent.find(
    (frame) => frame.tag === "orchestration.dispatchCommand",
  )!;
  assert.ok(reconnectRequest, "send reconnects itself without a focus or reload event");
  sockets[1].receive({
    _tag: "Exit",
    requestId: reconnectRequest.id,
    exit: { _tag: "Success", value: { sequence: 44 } },
  });
  await followup;
});

test("an open connection without initial conversation data cannot send", async (t) => {
  const { rpc } = connection();
  const store = new ChatThreadStore("thread", rpc);
  t.after(() => store.close());
  store.start();
  await tick();
  assert.equal(store.getState().connected, true);
  assert.equal(canSendChatMessage(store.getState()), false);
});
