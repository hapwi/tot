import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request, Agent } from "node:http";
import type { AddressInfo } from "node:net";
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

test("a tool call after a pause reuses its open connection instead of hitting a closed one", async (t) => {
  const server = keepIdleConnections(createServer((_req, res) => res.end("ok")));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => {
    agent.destroy();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  assert.deepEqual(await get(port, agent), { reused: false, body: "ok" });
  // Longer than Node's default (5 seconds plus a 1 second buffer), after which the host used to close it.
  await new Promise((resolve) => setTimeout(resolve, 7_000));
  assert.deepEqual(await get(port, agent), { reused: true, body: "ok" });
});
