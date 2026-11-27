import test from "node:test";
import assert from "node:assert/strict";
import { ChatAcceptanceUnknown, ChatRpc } from "../web/src/lib/chat/rpc.ts";
import { ChatThreadStore } from "../web/src/lib/chat/thread.ts";
import { nativeProjection } from "./fixtures/native-projection.ts";

class Socket extends EventTarget {
  readyState = 0;
  sent: { _tag?: string; id?: string; tag?: string; payload: { afterSequence?: number } }[] = [];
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
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("browser RPC reports an actionable iOS runtime rejection without exposing unrelated failures", async (t) => {
  let socket: Socket;
  const rpc = new ChatRpc({
    origin: "https://tot.example",
    fetch: (async () => Response.json({ ticket: "ticket" })) as typeof fetch,
    socket: () => (socket = new Socket()) as unknown as WebSocket,
  });
  t.after(() => rpc.close());
  const install = assert.rejects(
    rpc.request("device.installIosRuntime", { hostId: "mac" }, { mutation: true }),
    /iOS runtime requires 8\.07 GB/,
  );
  const unrelated = assert.rejects(
    rpc.request("server.getConfig", {}),
    /^Error: Tot rejected the conversation request\.$/,
  );
  await tick();
  for (const frame of socket!.sent) {
    socket!.receive({
      _tag: "Exit", requestId: frame.id,
      exit: {
        _tag: "Failure",
        cause: [{ _tag: "Fail", error: {
          _tag: "DeviceHostUnavailableError", reason: "Xcode says this iOS runtime requires 8.07 GB.",
        } }],
      },
    });
  }
  await Promise.all([install, unrelated]);
});

for (const responds of [false, true]) {
  test(`idle heartbeat ${responds ? "retains a responsive connection" : "retires a silent OPEN connection and resumes without resending"}`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const sockets: Socket[] = [];
    const rpc = new ChatRpc({
      origin: "https://tot.example",
      fetch: (async () => Response.json({ ticket: "ticket" })) as typeof fetch,
      socket: () => {
        const socket = new Socket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
    });
    const store = new ChatThreadStore("thread", rpc);
    store.start();
    await tick();
    const first = sockets[0];
    first.receive({
      _tag: "Chunk",
      requestId: first.sent[0].id,
      values: [
        { kind: "snapshot", snapshotSequence: 42, projection: nativeProjection() },
        { kind: "synchronized" },
      ],
    });
    const projection = store.getState().projection;
    const command = rpc.request("orchestration.dispatchCommand", {} as never, { mutation: true });
    const outcome = responds ? command : assert.rejects(command, ChatAcceptanceUnknown);
    await tick();
    t.mock.timers.tick(5000);
    assert.equal(first.sent.filter((frame) => frame._tag === "Ping").length, 1);
    if (responds) {
      const request = first.sent.find((frame) => frame.tag === "orchestration.dispatchCommand")!;
      first.receive({
        _tag: "Exit",
        requestId: request.id,
        exit: { _tag: "Success", value: { sequence: 43 } },
      });
    }
    t.mock.timers.tick(15000);
    await tick();
    await outcome;
    if (responds) {
      assert.equal(sockets.length, 1);
      assert.equal(store.getState().status, "live");
    } else {
      assert.equal(first.readyState, 3);
      assert.equal(store.getState().status, "disconnected");
      t.mock.timers.tick(500);
      await tick();
      assert.equal(sockets.length, 2);
      assert.equal(sockets[1].sent[0].payload.afterSequence, 42);
      assert.equal(
        sockets[1].sent.filter((frame) => frame.tag === "orchestration.dispatchCommand").length,
        0,
      );
      sockets[1].receive({
        _tag: "Chunk",
        requestId: sockets[1].sent[0].id,
        values: [{ kind: "synchronized" }],
      });
      assert.equal(store.getState().status, "live");
    }
    assert.equal(store.getState().projection, projection);
    store.close();
    t.mock.timers.tick(60000);
    await tick();
    assert.equal(sockets.length, responds ? 1 : 2);
  });
}
