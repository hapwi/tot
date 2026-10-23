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
