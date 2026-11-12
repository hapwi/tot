import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { chmodSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorMessage } from "./shared/json.ts";
import type { WorkerGateway } from "./worker-gateway.ts";
import type { Store } from "./store.ts";

const HOST = "127.0.0.1";
const MAX_BODY = 256 * 1024;
export interface WorkerTransportAddress {
  phase: "listening" | "closed" | "failed";
  host: string;
  port: number | null;
  mcpUrl: string | null;
  reportUrl: string | null;
  pid: number;
  startedAt: string;
  error?: string;
}

/**
 * Tot's private worker control transport: its own loopback listener, apart from the browser-facing
 * service and anything it exposes (Tailscale, paired devices, the native web proxy). It serves only the
 * worker reporting operation, as MCP and as HTTP, both through the same gateway and `reportWorker`.
 * T3 does the same for its own tools: a provider session gets a private MCP endpoint and credential
 * (`McpSessionRegistry`, injected per provider session by `ProviderSessionManager`), never a route on
 * a shared client surface. Browsers have no route here: the listener is loopback-only and refuses any
 * request with an Origin header or a non-loopback Host, and every action needs an assignment capability.
 */
export class WorkerTransport {
  store: Store;
  gateway: WorkerGateway;
  directory: string;
  server: Server | null = null;
  starting: Promise<void> | null = null;
  closed = false;
  preferredPort: number;

  constructor(
    store: Store,
    gateway: WorkerGateway,
    directory: string,
    options: { port?: number } = {},
  ) {
    this.store = store;
    this.gateway = gateway;
    this.directory = directory;
    const configured = options.port ?? Number(process.env.TOT_WORKER_PORT ?? 0);
    this.preferredPort =
      Number.isInteger(configured) && configured > 0
        ? configured
        : (store.get<WorkerTransportAddress>("worker-transport")?.port ?? 0);
  }
  /** Where workers reach it right now, or null when it is not listening. */
  address(): WorkerTransportAddress | null {
    const saved = this.store.get<WorkerTransportAddress>("worker-transport");
    return saved?.phase === "listening" && this.server?.listening ? saved : null;
  }
  private record(address: WorkerTransportAddress) {
    this.store.set("worker-transport", address);
    const file = join(this.directory, "worker-transport.json");
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(address, null, 2) + "\n", { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, file);
  }
  private listen(port: number) {
    return new Promise<Server>((resolve, reject) => {
      const server = createServer((req, res) => void this.handle(req, res));
      server.once("error", reject);
      server.listen({ host: HOST, port }, () => {
        server.off("error", reject);
        resolve(server);
      });
    });
  }
  start(): Promise<void> {
    if (this.server?.listening) return Promise.resolve();
    return (this.starting ??= (async () => {
      this.closed = false;
      let server: Server;
      try {
        server = await this.listen(this.preferredPort);
      } catch (error) {
        // A busy preferred port falls back to any free one; briefs read the live address.
        if (!this.preferredPort) throw error;
        server = await this.listen(0);
      }
      server.on("error", () => server.close());
      server.on("close", () => {
        if (this.server === server) this.server = null;
      });
      const port = (server.address() as { port: number }).port;
      this.server = server;
      this.preferredPort = port;
      this.record({
        phase: "listening",
        host: HOST,
        port,
        mcpUrl: `http://${HOST}:${port}/mcp`,
        reportUrl: `http://${HOST}:${port}/report`,
        pid: process.pid,
        startedAt: new Date().toISOString(),
      });
    })()
      .catch(async (error: unknown) => {
        // The listener is stored before its address is published. recover() will not replace a
        // server that is still up, and the open socket would keep the port.
        const server = this.server;
        this.server = null;
        await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
        this.store.set("worker-transport", {
          phase: "failed",
          host: HOST,
          port: null,
          mcpUrl: null,
          reportUrl: null,
          pid: process.pid,
          startedAt: new Date().toISOString(),
          error: errorMessage(error),
        });
      })
      .finally(() => {
        this.starting = null;
      }));
  }
  /** Brings the listener back after it stopped, from the service's existing recovery tick. */
  recover() {
    if (!this.closed && !this.server?.listening) void this.start();
  }
  async close() {
    this.closed = true;
    const server = this.server;
    this.server = null;
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    const saved = this.store.get<WorkerTransportAddress>("worker-transport");
    if (saved)
      this.store.set("worker-transport", {
        ...saved,
        phase: "closed",
        mcpUrl: null,
        reportUrl: null,
      });
    rmSync(join(this.directory, "worker-transport.json"), { force: true });
  }
  async handle(req: IncomingMessage, res: ServerResponse<IncomingMessage>) {
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const route = new URL(req.url ?? "/", `http://${HOST}`).pathname;
    if (!["/mcp", "/report"].includes(route)) return send(404, { error: "Not found." });
    if (req.method !== "POST") return send(405, { error: "POST a JSON body." });
    let text = "";
    try {
      for await (const chunk of req) {
        text += chunk;
        if (text.length > MAX_BODY) return send(413, { error: "That request is too large." });
      }
      const body: unknown = JSON.parse(text || "{}");
      const scoped = res as ServerResponse<IncomingMessage> & { req: IncomingMessage };
      return route === "/mcp"
        ? await this.gateway.handle(req, scoped, body as never)
        : await this.gateway.report(req, scoped, body);
    } catch (error) {
      return send(400, { error: errorMessage(error) });
    }
  }
}
