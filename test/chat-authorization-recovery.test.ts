import test from "node:test";
import assert from "node:assert/strict";
import { ChatRpc, ChatAcceptanceUnknown } from "../web/src/lib/chat/rpc.ts";
import { ChatSession, chatMessageCommand } from "../web/src/lib/chat/session.ts";
import { nativeMessage, nativeProjection } from "./fixtures/native-projection.ts";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
class Socket extends EventTarget {
  readyState = 0;
  sent: { tag?: string; payload?: { afterSequence?: number } }[] = [];
  private snapshot: () => ReturnType<typeof nativeProjection>;
  constructor(snapshot: () => ReturnType<typeof nativeProjection>) {
    super();
    this.snapshot = snapshot;
    queueMicrotask(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    });
  }
  send(text: string) {
    const frame = JSON.parse(text);
    this.sent.push(frame);
    if (frame.tag === "orchestration.subscribeThread")
      queueMicrotask(() => {
        this.dispatchEvent(
          new MessageEvent("message", {
            data: JSON.stringify({
              _tag: "Chunk",
              requestId: frame.id,
              values: [
                { kind: "snapshot", snapshotSequence: 42, projection: this.snapshot() },
                { kind: "synchronized" },
              ],
            }),
          }),
        );
      });
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}

function fixture(t: test.TestContext, renewalStatus = 200, renewedEnvironment = "environment") {
  let authorized = true;
  let accepted: ReturnType<typeof nativeMessage> | undefined;
  let renewals = 0;
  let tickets = 0;
  const sockets: Socket[] = [];
  const values = new Map<string, string>();
  const rpc = new ChatRpc({
    origin: "https://tot.example",
    environmentId: "environment",
    fetch: (async (url, options) => {
      assert.equal(options?.method, "POST");
      assert.equal(options?.credentials, "same-origin");
      assert.equal(new Headers(options?.headers).get("x-tot-request"), "1");
      if (new URL(String(url)).pathname === "/api/chat/browser-session") {
        assert.equal(
          new Headers(options?.headers).get("content-type"),
          "application/json",
          "the host JSON boundary must accept the renewal request",
        );
        renewals++;
        authorized = renewalStatus === 200;
        return Response.json(
          { environmentId: renewedEnvironment, threadId: "main-thread" },
          { status: renewalStatus },
        );
      }
      assert.equal(new URL(String(url)).pathname, "/api/auth/websocket-ticket");
      tickets++;
      return authorized
        ? Response.json({ ticket: "one-use" })
        : Response.json({ error: "Expired browser session" }, { status: 401 });
    }) as typeof fetch,
    socket: () => {
      const socket = new Socket(() => nativeProjection({ messages: accepted ? [accepted] : [] }));
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
  });
  const session = new ChatSession("environment", "thread", rpc, {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  });
  t.after(() => session.close());
  return {
    session,
    sockets,
    values,
    expire() {
      authorized = false;
    },
    accept(messageId: string) {
      accepted = nativeMessage(messageId, { threadId: "thread", role: "user" });
    },
    counts: () => ({ renewals, tickets }),
  };
}

test("expired browser authorization renews on reconnect, observes acceptance and never resends the message", async (t) => {
  const f = fixture(t);
  f.session.thread.start();
  await tick();
  assert.equal(f.session.getState().status, "live");
  assert.deepEqual(f.counts(), { renewals: 0, tickets: 1 });
  const command = chatMessageCommand({
    thread: f.session.getState().projection!.thread,
    text: "Keep this message",
    attachments: [],
  });
  const send = assert.rejects(f.session.send(command), ChatAcceptanceUnknown);
  await tick();
  f.accept(command.messageId);
  f.expire();
  f.sockets[0].close();
  await send;
  await tick();
  assert.equal(
    f.session.getState().status,
    "live",
    "renew the expired grant without waiting for focus or reloading",
  );
  assert.equal(f.session.getState().pending, null);
  assert.equal(f.session.getState().accepted?.messageId, command.messageId);
  assert.equal(f.values.size, 0);
  assert.deepEqual(f.counts(), { renewals: 1, tickets: 3 });
  assert.equal(f.sockets.length, 2);
  assert.equal(f.sockets[1].sent[0].payload?.afterSequence, 42);
  assert.equal(
    f.sockets
      .flatMap((socket) => socket.sent)
      .filter((frame) => frame.tag === "orchestration.dispatchCommand").length,
    1,
  );
});

for (const status of [401, 403])
  test(`persistent access denial ${status} stops automatic retry and preserves the pending receipt`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture(t, status);
    f.session.thread.start();
    await tick();
    const command = chatMessageCommand({
      thread: f.session.getState().projection!.thread,
      text: "Retain this message",
      attachments: [],
    });
    const send = assert.rejects(f.session.send(command), ChatAcceptanceUnknown);
    await tick();
    f.expire();
    f.sockets[0].close();
    await send;
    await tick();
    assert.equal(f.session.getState().status, "disconnected");
    assert.match(f.session.getState().error!, new RegExp(String(status)));
    t.mock.timers.tick(60000);
    await tick();
    assert.deepEqual(f.counts(), { renewals: 1, tickets: 2 });
    assert.equal(f.session.getState().pending?.command.commandId, command.commandId);
    assert.equal(f.session.getState().pending?.phase, "unconfirmed");
    assert.equal(f.values.size, 1);
  });

test("authorization renewal cannot reconnect a retained conversation to another environment", async (t) => {
  const f = fixture(t, 200, "different-environment");
  f.expire();
  f.session.thread.start();
  await tick();
  assert.equal(f.session.getState().status, "disconnected");
  assert.match(f.session.getState().error!, /environment changed/i);
  assert.equal(f.sockets.length, 0);
  assert.deepEqual(f.counts(), { renewals: 1, tickets: 1 });
});
