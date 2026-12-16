import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { WebSocket, WebSocketServer } from "ws";

const WS_OPEN = 1;

export type BrowserSink = {
  readonly destroyed: boolean;
  readonly writableLength: number;
  write(value: string): boolean;
  destroy(): unknown;
  once(event: "close", callback: () => void): unknown;
};

export function socketSink(socket: WebSocket, role: "device" | "runtime" = "device"): BrowserSink {
  const timing = process.env.TOT_BROWSER_TIMING === "1";
  const stats = { messages: 0, bytes: 0, writeQueueMs: 0, maxWriteQueueMs: 0 };
  if (timing)
    socket.once("close", () =>
      console.error(JSON.stringify({ event: "tot-browser-write", role, ...stats })),
    );
  return {
    get destroyed() {
      return socket.readyState !== WS_OPEN;
    },
    get writableLength() {
      return socket.bufferedAmount;
    },
    write(value) {
      if (socket.readyState !== WS_OPEN) return false;
      const bytes = Buffer.byteLength(value);
      if (socket.bufferedAmount + bytes > 32 * 1024 * 1024) {
        socket.terminate();
        return false;
      }
      if (timing) {
        const started = performance.now();
        stats.messages++;
        stats.bytes += bytes;
        socket.send(value, (error) => {
          const elapsed = performance.now() - started;
          stats.writeQueueMs += elapsed;
          stats.maxWriteQueueMs = Math.max(stats.maxWriteQueueMs, elapsed);
          if (error) socket.terminate();
        });
      } else socket.send(value);
      return true;
    },
    destroy: () => socket.terminate(),
    once: (_, callback) => socket.once("close", callback),
  };
}

/** Authenticate BEFORE accepting an upgrade. Tickets are bounded, short-lived and single use. */
export class BrowserSockets {
  private tickets = new Map<
    string,
    { expires: number; path: string; owner?: string; accept: (socket: WebSocket) => void }
  >();
  private serverPromise: Promise<WebSocketServer> | undefined;
  private getServer() {
    return (this.serverPromise ??= import("ws").then(
      ({ WebSocketServer: Server }) =>
        new Server({
          noServer: true,
          clientTracking: false,
          maxPayload: 32 * 1024 * 1024,
          perMessageDeflate: false,
          handleProtocols: (protocols) =>
            protocols.has("tot-browser-v1") ? "tot-browser-v1" : false,
        }),
    ));
  }
  ticket(path: string, accept: (socket: WebSocket) => void, owner?: string) {
    for (const [ticket, value] of this.tickets)
      if (value.expires <= Date.now() || (owner && value.owner === owner))
        this.tickets.delete(ticket);
    if (this.tickets.size >= 128) throw new Error("Too many pending browser connections.");
    const ticket = randomBytes(32).toString("base64url");
    this.tickets.set(ticket, { expires: Date.now() + 30000, path, owner, accept });
    return ticket;
  }
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const path = new URL(req.url ?? "/", "http://localhost");
    const protocols = (req.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((value) => value.trim());
    const credential = protocols.find((value) => /^ticket\.[\w-]{43}$/.test(value))?.slice(7);
    const value = credential && this.tickets.get(credential);
    if (credential) this.tickets.delete(credential);
    if (
      !value ||
      value.expires <= Date.now() ||
      value.path !== path.pathname ||
      path.search ||
      protocols.length !== 2 ||
      !protocols.includes("tot-browser-v1")
    ) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    void this.getServer().then(
      (server) =>
        server.handleUpgrade(req, socket, head, (peer) => {
          peer.on("error", () => peer.terminate());
          let alive = true;
          peer.on("pong", () => {
            alive = true;
          });
          const heartbeat = setInterval(() => {
            if (!alive) return peer.terminate();
            alive = false;
            if (peer.readyState === WS_OPEN) peer.ping();
          }, 15000);
          heartbeat.unref();
          peer.once("close", () => clearInterval(heartbeat));
          try {
            value.accept(peer);
          } catch {
            peer.terminate();
          }
        }),
      () => socket.destroy(),
    );
  }
}
