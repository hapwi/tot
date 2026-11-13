// Isolated transport fixture: real HTTP/WS and Tot's authenticated host proxy; no live data.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { writeFileSync, mkdirSync } from "node:fs";
import { WebSocket as Client, WebSocketServer } from "ws";
import { ChatRpc } from "../web/src/lib/chat/rpc.ts";
import { ChatThreadStore } from "../web/src/lib/chat/thread.ts";
import { NativeWebClient } from "../src/chat/web-client.ts";
import { nativeProjection, nativeRun } from "../test/fixtures/native-projection.ts";

const listen = (server: ReturnType<typeof createServer>) =>
  new Promise<string>((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`),
    );
  });
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const rows: Record<string, unknown>[] = [];
for (const mode of ["host", "connected-desktop-transport"]) {
  const rtt = mode === "host" ? 0 : 80;
  for (const status of ["running", "completed"] as const) {
    const projection = nativeProjection({ runs: [nativeRun("run", "thread", status)] });
    const snapshot = {
      snapshotSequence: 41,
      projection,
      historyCursor: "older",
      hasMoreHistory: true,
    };
    const counts = { http: 0, tickets: 0, upgrades: 0, subscriptions: 0 };
    const backend = createServer(async (req, res) => {
      await delay(rtt);
      res.setHeader("content-type", "application/json");
      if (req.url?.includes("/bounded")) {
        counts.http++;
        assert.equal(req.headers["x-t3-orchestration-protocol"], "2");
        res.end(JSON.stringify(snapshot));
      } else {
        counts.tickets++;
        res.end(JSON.stringify({ ticket: "synthetic" }));
      }
    });
    const ws = new WebSocketServer({ noServer: true });
    backend.on("upgrade", async (req, socket, head) => {
      counts.upgrades++;
      await delay(rtt);
      ws.handleUpgrade(req, socket, head, (peer) => {
        peer.on("message", async (data) => {
          const frame = JSON.parse(String(data));
          if (frame._tag !== "Request") return;
          counts.subscriptions++;
          await delay(rtt);
          peer.send(
            JSON.stringify({
              _tag: "Chunk",
              requestId: frame.id,
              values: [
                { ...snapshot, kind: "snapshot" },
                {
                  kind: "event",
                  sequence: 42,
                  event: {
                    id: "live-update",
                    threadId: "thread",
                    occurredAt: projection.updatedAt,
                    type: "thread.metadata-updated",
                    payload: { ...projection.thread, title: "Live title" },
                  },
                },
                { kind: "synchronized" },
              ],
            }),
          );
        });
      });
    });
    const endpoint = await listen(backend);
    const binding = {
      environmentId: "fixture",
      deviceId: null,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    };
    const key = `chat-browser:${createHash("sha256").update("fixture=authorized").digest("hex")}`;
    const bridge = new NativeWebClient(
      {
        get: (name: string) =>
          name === key
            ? binding
            : name === "chat-t3-runtime"
              ? { environmentId: "fixture" }
              : undefined,
        subscribe: () => () => {},
      } as never,
      { rpc: { runtime: () => ({ endpoint }) } } as never,
      { remoteRequest: () => false } as never,
      new Set(),
    );
    const host = createServer((req, res) => {
      try {
        bridge.http(req, res);
      } catch {
        res.writeHead(403);
        res.end();
      }
    });
    host.on("upgrade", (req, socket, head) => bridge.upgrade(req, socket, head));
    const origin = await listen(host);
    const samples: { fast: boolean; displayMs: number; liveMs: number }[] = [];
    try {
      const denied = await fetch(`${origin}/api/orchestration/threads/thread/bounded`);
      assert.equal(denied.status, 403);
      for (let run = 0; run < 5; run++)
        for (const fast of [false, true]) {
          const rpc = new ChatRpc({
            origin,
            initialHistory: fast,
            fetch: ((url, options) =>
              fetch(url, {
                ...options,
                headers: {
                  ...options?.headers,
                  cookie: "fixture=authorized",
                },
              })) as typeof fetch,
            socket: (url) =>
              new Client(url, {
                headers: { cookie: "fixture=authorized" },
              }) as unknown as WebSocket,
          });
          const store = new ChatThreadStore("thread", rpc);
          let displayMs = 0;
          const start = performance.now();
          try {
            await new Promise<void>((resolve, reject) => {
              const timer = setTimeout(() => {
                stop();
                reject(new Error("fixture did not synchronize"));
              }, 5000);
              const stop = store.subscribe(() => {
                const state = store.getState();
                if (state.projection && !displayMs) {
                  assert.equal(state.projection.runs[0].status, status);
                  displayMs = performance.now() - start;
                }
                if (state.status === "live") {
                  assert.equal(state.projection?.thread.title, "Live title");
                  assert.equal(state.sequence, 42);
                  clearTimeout(timer);
                  stop();
                  resolve();
                }
              });
              store.start();
            });
            samples.push({ fast, displayMs, liveMs: performance.now() - start });
          } finally {
            store.close();
          }
        }
      assert.deepEqual(counts, { http: 5, tickets: 10, upgrades: 10, subscriptions: 10 });
      const stats = (fast: boolean, field: "displayMs" | "liveMs") => {
        const values = samples
          .filter((s) => s.fast === fast)
          .map((s) => s[field])
          .sort((a, b) => a - b);
        return { median: values[2], min: values[0], max: values[4] };
      };
      rows.push({
        mode,
        status,
        injectedPhaseDelayMs: rtt,
        counts,
        errors: 0,
        samples,
        before: stats(false, "displayMs"),
        after: stats(true, "displayMs"),
        liveBefore: stats(false, "liveMs"),
        liveAfter: stats(true, "liveMs"),
      });
    } finally {
      bridge.close();
      for (const peer of ws.clients) peer.terminate();
      ws.close();
      host.closeAllConnections();
      backend.closeAllConnections();
      await Promise.all([
        new Promise<void>((r) => host.close(() => r())),
        new Promise<void>((r) => backend.close(() => r())),
      ]);
    }
  }
}
mkdirSync("out/worker-opening", { recursive: true });
writeFileSync("out/worker-opening/results.json", JSON.stringify(rows, null, 2));
console.log(JSON.stringify(rows, null, 2));
