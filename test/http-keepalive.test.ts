import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request, Agent } from "node:http";
import type { Socket } from "node:net";
import { keepIdleConnections } from "../src/http-keepalive.ts";

const get = (port: number, agent: Agent) =>
  new Promise<{ reused: boolean; body: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "/", agent }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ reused: req.reusedSocket, body }));
    });
    req.on("error", reject);
    req.end();
  });

test("the host reuses a tool connection after an unconfigured listener would close it", { timeout: 5000 }, async (t) => {
  async function listen(configure: boolean) {
    const server = createServer(
      { keepAliveTimeout: 50, keepAliveTimeoutBuffer: 0 },
      (_req, res) => {
        // Let the control server, not the HTTP agent, retire the short-lived socket.
        res.setHeader("Keep-Alive", "timeout=120");
        res.end("ok");
      },
    );
    if (configure) keepIdleConnections(server);
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    t.after(() => {
      agent.destroy();
      server.close();
    });
    await once(server.listen(0, "127.0.0.1"), "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    return { server, request: () => get(address.port, agent) };
  }

  const host = await listen(true);
  assert.ok(host.server.keepAliveTimeout > 90_000, "the host must outlast the tool client");
  assert.ok(host.server.headersTimeout > host.server.keepAliveTimeout);
  assert.deepEqual(await host.request(), { reused: false, body: "ok" });

  const control = await listen(false);
  const peer = once(control.server, "connection");
  const expired = peer.then(([socket]) => once(socket as Socket, "timeout"));
  await control.request();
  await expired;
  assert.deepEqual(await host.request(), { reused: true, body: "ok" });
});
