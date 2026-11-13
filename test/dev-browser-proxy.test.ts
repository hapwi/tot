import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { createServer as createViteServer } from "vite";
import { BrowserSockets } from "../src/browser-sockets.ts";
import { connectBrowserDuplex } from "../src/shared/browser-duplex.ts";

test(
  "the development interface forwards the authenticated desktop browser channel",
  { timeout: 20000 },
  async () => {
    const sockets = new BrowserSockets();
    const backend = createServer((_request, response) => response.writeHead(404).end());
    backend.on("upgrade", (request, socket, head) => sockets.upgrade(request, socket, head));
    await new Promise<void>((resolve) => backend.listen(0, "127.0.0.1", resolve));
    const address = backend.address();
    assert(address && typeof address !== "string");
    const previousPort = process.env.TOT_PORT;
    process.env.TOT_PORT = String(address.port);
    let vite: Awaited<ReturnType<typeof createViteServer>> | undefined;
    try {
      vite = await createViteServer({
        configFile: resolve("vite.config.ts"),
        server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
        logLevel: "silent",
      });
      await vite.listen();
      const port = vite.httpServer!.address();
      assert(port && typeof port !== "string");
      const path = "/api/desktop-browser/socket";
      const ticket = sockets.ticket(path, (peer) => {
        peer.send(JSON.stringify({ type: "ready" }));
        peer.on("message", (message) => peer.send(message.toString()));
      });
      const messages: unknown[] = [];
      const peer = await connectBrowserDuplex(`http://127.0.0.1:${port.port}${path}`, ticket, {
        signal: AbortSignal.timeout(5000),
        role: "device",
        onMessage: (message) => {
          messages.push(message);
        },
      });
      peer.send({ type: "inventory", tabs: [] });
      await new Promise<void>((resolve, reject) => {
        const started = Date.now();
        const timer = setInterval(() => {
          if (messages.length) {
            clearInterval(timer);
            resolve();
          } else if (Date.now() - started > 1000) {
            clearInterval(timer);
            reject(new Error("No browser reply through the dev proxy."));
          }
        }, 10);
      });
      assert.deepEqual(messages, [{ type: "inventory", tabs: [] }]);
      peer.close();
      await peer.closed;
    } finally {
      if (previousPort === undefined) delete process.env.TOT_PORT;
      else process.env.TOT_PORT = previousPort;
      await vite?.close();
      backend.closeAllConnections();
      await new Promise<void>((resolve) => backend.close(() => resolve()));
    }
  },
);
