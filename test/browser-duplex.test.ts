import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { WebSocket } from "ws";
import { BrowserSockets } from "../src/browser-sockets.ts";
import { connectBrowserDuplex } from "../src/shared/browser-duplex.ts";
import { DeviceBrowser } from "../desktop/device-browser.ts";

async function fixture(t: test.TestContext) {
  const sockets = new BrowserSockets();
  const peers = new Set<WebSocket>();
  const server = createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  server.on("upgrade", (req, socket, head) => sockets.upgrade(req, socket, head));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  const endpoint = `http://127.0.0.1:${address.port}/browser`;
  t.after(async () => {
    for (const peer of peers) peer.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const ticket = () =>
    sockets.ticket("/browser", (peer) => {
      peers.add(peer);
      peer.send(JSON.stringify({ type: "ready" }));
      peer.on("message", (data) => peer.send(data.toString()));
    });
  return { endpoint, ticket };
}

test("browser duplex tickets are single use, path-bound and never URL credentials", async (t) => {
  const f = await fixture(t);
  const options = {
    signal: new AbortController().signal,
    role: "device" as const,
    onMessage: () => {},
  };
  const ticket = f.ticket();
  const peer = await connectBrowserDuplex(f.endpoint, ticket, options);
  t.after(() => peer.close());
  await assert.rejects(connectBrowserDuplex(f.endpoint, ticket, options), /Browser connection/);
  await assert.rejects(
    connectBrowserDuplex(f.endpoint + "/other", f.ticket(), options),
    /Browser connection/,
  );
  await assert.rejects(
    connectBrowserDuplex(f.endpoint + "?ticket=secret", f.ticket(), options),
    /Invalid browser connection endpoint/,
  );
  await assert.rejects(
    connectBrowserDuplex(f.endpoint, "invalid", options),
    /Invalid browser connection ticket/,
  );
  const fresh = await connectBrowserDuplex(f.endpoint, f.ticket(), options);
  fresh.close();
  await fresh.closed;
});

test(
  "CDP bursts use one duplex channel with zero per-event HTTP and no asynchronous head-of-line block",
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t);
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let unblock!: () => void;
    const slow = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const received: number[] = [];
    const peer = await connectBrowserDuplex(f.endpoint, f.ticket(), {
      signal: new AbortController().signal,
      role: "device",
      onMessage: async (value) => {
        if (value.index === 0) await slow;
        received.push(value.index as number);
        if (value.index === 1499) finish();
      },
    });
    let posts = 0;
    const bridge = new DeviceBrowser({
      origin: "http://fixture",
      fetchHost: async () => {
        posts++;
        throw new Error("Unexpected HTTP");
      },
      identityFile: "unused",
      label: "Fixture",
      create: async () => {
        throw new Error("Unexpected page");
      },
      pages: () => [],
      closePage: async () => {},
      changed: () => {},
    });
    bridge.duplex = peer;
    t.after(() => {
      unblock();
      bridge.stop();
    });
    const start = performance.now();
    for (let index = 0; index < 1500; index++)
      bridge.send({ type: "cdp", index, message: "synthetic" });
    await done;
    assert.equal(posts, 0);
    assert.equal(received.length, 1499, "a delayed callback does not hold up later replies");
    unblock();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(received.length, 1500);
    assert.equal(new Set(received).size, 1500);
    assert.equal(peer.metrics.sentMessages, 1500);
    assert.equal(peer.metrics.receivedMessages, 1501); // Includes ready.
    t.diagnostic(
      JSON.stringify({
        syntheticMessages: 1500,
        eventPosts: posts,
        elapsedMs: Math.round(performance.now() - start),
        sentBytes: peer.metrics.sentBytes,
      }),
    );
  },
);

test(
  "duplex overflow closes instead of silently dropping or replaying a message",
  { timeout: 5000 },
  async (t) => {
    const f = await fixture(t);
    let received = 0;
    const peer = await connectBrowserDuplex(f.endpoint, f.ticket(), {
      signal: new AbortController().signal,
      role: "device",
      onMessage: () => {
        received++;
      },
    });
    assert.throws(() => peer.send({ data: "x".repeat(16 * 1024 * 1024) }), /queue exceeded/);
    await peer.closed;
    assert.equal(peer.metrics.sentMessages, 0);
    assert.equal(received, 0);
  },
);

test("browser heartbeat supervision", { concurrency: 2 }, async (parent) => {
  await Promise.all([
    parent.test(
      "a host that goes silent without closing ends the channel so the device can reconnect",
      { timeout: 10000 },
      async (t) => {
        const sockets = new BrowserSockets();
        const peers = new Set<WebSocket>();
        const server = createServer();
        server.on("upgrade", (req, socket, head) => sockets.upgrade(req, socket, head));
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address();
        assert(address && typeof address !== "string");
        t.after(async () => {
          for (const peer of peers) peer.terminate();
          await new Promise<void>((resolve) => server.close(() => resolve()));
        });
        const ticket = sockets.ticket("/browser", (peer) => {
          peers.add(peer);
          peer.send(JSON.stringify({ type: "ready", heartbeatMs: 1000 }));
          // A stalled path: no heartbeat, no FIN/RST, and no reply to the close handshake.
          (peer as unknown as { _socket: import("node:net").Socket })._socket.pause();
        });
        const started = performance.now();
        const channel = await connectBrowserDuplex(`http://127.0.0.1:${address.port}/browser`, ticket, {
          signal: new AbortController().signal,
          role: "device",
          onMessage: () => {},
        });
        await channel.closed;
        const elapsed = performance.now() - started;
        assert.equal(channel.error, "Browser channel stopped responding.");
        assert(elapsed >= 2900 && elapsed < 7000, `closed after ${Math.round(elapsed)}ms`);
        assert.throws(() => channel.send({ type: "cdp" }), /closed/);
      },
    ),
    parent.test("host heartbeats keep an idle channel open and never reach the message handler", async (t) => {
      const sockets = new BrowserSockets();
      const server = createServer();
      server.on("upgrade", (req, socket, head) => sockets.upgrade(req, socket, head));
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      assert(address && typeof address !== "string");
      let peer!: WebSocket;
      const ticket = sockets.ticket("/browser", (socket) => {
        peer = socket;
        socket.send(JSON.stringify({ type: "ready", heartbeatMs: 1000 }));
        const beat = setInterval(() => socket.send(JSON.stringify({ type: "heartbeat" })), 400);
        socket.once("close", () => clearInterval(beat));
      });
      const received: unknown[] = [];
      const channel = await connectBrowserDuplex(`http://127.0.0.1:${address.port}/browser`, ticket, {
        signal: new AbortController().signal,
        role: "device",
        onMessage: (value) => {
          received.push(value);
        },
      });
      t.after(async () => {
        peer.terminate();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      });
      await new Promise((resolve) => setTimeout(resolve, 4000));
      assert.equal(channel.error, undefined);
      assert.deepEqual(received, []);
      channel.send({ type: "probe" });
      channel.close();
      await channel.closed;
    }),
  ]);
});
