import test from "node:test";
import assert from "node:assert/strict";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";

class Socket extends EventTarget {
  static OPEN = 1;
  static instances: Socket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  constructor() {
    super();
    Socket.instances.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    });
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
  receive(frame: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
  }
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function fixture(t: test.TestContext) {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  Socket.instances = [];
  const originalSocket = globalThis.WebSocket;
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  t.after(() => {
    globalThis.WebSocket = originalSocket;
  });
  t.mock.method(globalThis, "fetch", async () => Response.json({ ticket: "one-use-ticket" }));
  store.set("chat-t3-auth", { endpoint: "http://127.0.0.1:4318", accessToken: "private" });
  const client = new T3ChatClient(store);
  t.mock.method(client, "descriptor", async () => ({}));
  t.mock.method(client, "authorized", () => true);
  t.after(() => client.close());
  return client;
}

test("a late old-socket close cannot reject the new connection's requests", async (t) => {
  const client = fixture(t);
  await client.connect();
  const old = Socket.instances[0];
  old.readyState = 2; // Closing handshake overlaps the new connection.
  const request = client.request("server.getConfig", {});
  await tick();
  const current = Socket.instances[1];
  old.close();
  const id = current.sent[0].id;
  current.receive({
    _tag: "Exit",
    requestId: id,
    exit: { _tag: "Success", value: { marker: "current" } },
  });
  assert.deepEqual(await request, { marker: "current" });
});

test("stale socket frames cannot resolve new requests or send acknowledgements on the new connection", async (t) => {
  const client = fixture(t);
  await client.connect();
  const old = Socket.instances[0];
  old.readyState = 2;
  const request = client.request("server.getConfig", {});
  await tick();
  const current = Socket.instances[1],
    id = current.sent[0].id;
  old.receive({ _tag: "Ping" });
  old.receive({ _tag: "Exit", requestId: id, exit: { _tag: "Success", value: "stale" } });
  assert.equal(current.sent.length, 1);
  current.receive({ _tag: "Exit", requestId: id, exit: { _tag: "Success", value: "current" } });
  assert.equal(await request, "current");
});

test("RPC timeout cancels retained server work without retrying an uncertain mutation", async (t) => {
  const client = fixture(t);
  await assert.rejects(
    client.request(
      "orchestration.dispatchCommand",
      {
        type: "run.interrupt",
        commandId: "stop",
        threadId: "thread",
        runId: "run",
      },
      { mutation: true, timeoutMs: 5 },
    ),
    /acceptance timed out/,
  );
  const socket = Socket.instances[0];
  assert.deepEqual(
    socket.sent.map((frame) => frame._tag),
    ["Request", "Interrupt"],
  );
  assert.equal(socket.sent[1].requestId, socket.sent[0].id);
  assert.equal(client.requests.size, 0);
});

test("a worker observer failure does not disconnect an unrelated pending V2 command", async (t) => {
  const client = fixture(t);
  const stream = client.request(
    "orchestration.subscribeThread",
    { threadId: "worker" },
    {
      onItem: () => {
        throw new Error("Observer failed");
      },
    },
  );
  const rejected = assert.rejects(stream, /Observer failed/);
  const command = client.request(
    "orchestration.dispatchCommand",
    {
      type: "run.interrupt",
      commandId: "stop",
      threadId: "other",
      runId: "run",
    },
    { mutation: true },
  );
  await tick();
  const socket = Socket.instances[0];
  const [subscription, dispatch] = socket.sent;
  socket.receive({ _tag: "Chunk", requestId: subscription.id, values: [{ kind: "synchronized" }] });
  await rejected;
  assert.equal(socket.readyState, 1);
  assert.equal(client.requests.size, 1);
  assert.ok(
    socket.sent.some((frame) => frame._tag === "Interrupt" && frame.requestId === subscription.id),
  );
  socket.receive({
    _tag: "Exit",
    requestId: dispatch.id,
    exit: { _tag: "Success", value: { sequence: 9 } },
  });
  assert.deepEqual(await command, { sequence: 9 });
});

test("valid large native projections do not retire the shared orchestration connection", async (t) => {
  const client = fixture(t);
  const read = client.request("orchestration.getThreadProjection", { threadId: "worker" });
  await tick();
  const socket = Socket.instances[0];
  socket.receive({
    _tag: "Exit",
    requestId: socket.sent[0].id,
    exit: { _tag: "Success", value: { history: "x".repeat(4 * 1024 * 1024 + 1) } },
  });
  assert.equal(
    ((await read) as unknown as { history: string }).history.length,
    4 * 1024 * 1024 + 1,
  );
  assert.equal(socket.readyState, 1);
});

test("finishing a provider limit read releases only its own config subscription", async (t) => {
  const client = fixture(t);
  const controller = new AbortController();
  const subscription = client.request(
    "subscribeServerConfig",
    { usageLimitSources: true },
    { signal: controller.signal, onItem() {} },
  );
  await new Promise((resolve) => setImmediate(resolve));
  const socket = Socket.instances[0]!;
  const request = socket.sent.find((frame) => frame._tag === "Request")!;
  controller.abort();
  await assert.rejects(subscription, { name: "AbortError" });
  assert.deepEqual(socket.sent.at(-1), { _tag: "Interrupt", requestId: request.id });
  assert.equal(client.requests.size, 0);
});

test("a project lookup shares the open dispatch socket and releases only its subscription", async (t) => {
  const client = fixture(t);
  await client.connect();
  const command = client.request("server.getConfig", {});
  const scope = { projectId: "shop", leadThreadId: "lead" };
  const snapshot = client.shellSnapshot(scope);
  await tick();
  assert.equal(Socket.instances.length, 1);
  const socket = Socket.instances[0];
  const lookup = socket.sent.find(frame => frame.tag === "orchestration.subscribeShell")!;
  assert.deepEqual(lookup.payload, { projectSnapshot: scope });
  socket.receive({ _tag: "Chunk", requestId: lookup.id, values: [{ kind: "snapshot", snapshot: { threads: [] } }] });
  assert.deepEqual(await snapshot, { threads: [] });
  assert.equal(client.requests.size, 1);
  assert.ok(socket.sent.some(frame => frame._tag === "Interrupt" && frame.requestId === lookup.id));
  const read = socket.sent.find(frame => frame.tag === "server.getConfig")!;
  socket.receive({ _tag: "Exit", requestId: read.id, exit: { _tag: "Success", value: {} } });
  await command;
});
