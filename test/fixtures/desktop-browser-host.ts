import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { DesktopBrowsers } from "../../src/desktop-browser.ts";

/** A real host browser transport on loopback, with the server's register/socket routes only. */
export async function browserHost(port = 0) {
  const settings = new Map<string, unknown>();
  const store = {
    get: (key: string, fallback?: unknown) => (settings.has(key) ? settings.get(key) : fallback),
    set: (key: string, value: unknown) => settings.set(key, value),
  };
  const browsers = new DesktopBrowsers(store as never, {} as never);
  const access = {} as never;
  const sockets = new Set<import("node:net").Socket>();
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    try {
      const input = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      if (input.action !== "register") throw new Error("Unknown desktop browser action.");
      const registration = browsers.register(input, access, true);
      const ticket = browsers.deviceTicket(registration.clientId, access, () => {});
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...registration, ticket, transport: "websocket" }));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: (error as Error).message }));
    }
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (req, socket, head) => browsers.sockets.upgrade(req, socket, head));
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    browsers,
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    port: (server.address() as AddressInfo).port,
    /** Stop accepting and drop every connection without a close handshake, like a killed host. */
    async kill() {
      browsers.close();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
    /** Freeze the TCP peers so neither side sees a close: a suspended host or a lost network path. */
    freeze() {
      for (const socket of sockets) socket.pause();
    },
  };
}
