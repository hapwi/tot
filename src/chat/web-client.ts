import type { Settings } from "../shared/settings.ts";
import type { PairedDevice } from "../shared/pairing.ts";
import { isRecord } from "../shared/json.ts";
import { pendingPhotos } from "../photos.ts";
type BrowserBinding = Settings[`chat-browser:${string}`];
type BrowserAccess = { device: PairedDevice | null };
import { type IncomingMessage, request, type ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { type Pairing, PAIRING_SCOPES } from "../pairing.ts";
import type { Duplex } from "node:stream";
import type { WorkArea } from "../work-area.ts";
import type { Store } from "../store.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";

/** How long after intake a late native input link may still claim its unowned request. */
export const INPUT_LINK_WINDOW_MS = 120_000;

const digest = (value: string | NodeJS.ArrayBufferView<ArrayBufferLike>) =>
  createHash("sha256").update(value).digest("hex");
export const isNativeRequest = (path: string) =>
  ![
    "/api/projects",
    "/api/projects/opened",
    "/api/projects/pin",
    "/api/projects/add",
    "/api/projects/create-workspace",
    "/api/projects/context",
    "/api/projects/group",
    "/api/projects/browse",
    "/api/projects/import",
    "/api/projects/import/connect",
    "/api/projects/import/disconnect",
    "/api/projects/preferences",
    "/api/projects/storage-review",
    "/api/projects/inspect",
    "/api/projects/delete",
    "/api/projects/clean-storage",
  ].includes(path) &&
  (path === "/ws" ||
    /^(?:\/api\/(?:auth|orchestration|projects|pull-requests|assets|attachments|preview-stream|device-stream|device-hub|t3-connect|observability)(?:\/|$)|\/api\/connect\/|\/\.well-known\/|\/oauth\/|\/mcp(?:\/|$))/.test(
      path,
    ));

// An authenticated transport boundary, not a second chat protocol. HTTP, WebSocket,
// sessions, uploads, commands and streamed events are handled unchanged by T3.
export class NativeWebClient {
  store: Store;
  chat: T3ChatCoordinator;
  pairing: Pairing;
  allowedOrigins: ReadonlySet<string>;
  sockets = new Map<Duplex, BrowserBinding>();
  draftUploads = new Map<string, ReturnType<T3ChatCoordinator["rpc"]["upload"]>>();
  unsubscribe: () => void;

  constructor(
    store: Store,
    chat: T3ChatCoordinator,
    pairing: Pairing,
    allowedOrigins: Set<string>,
  ) {
    this.store = store;
    this.chat = chat;
    this.pairing = pairing;
    this.allowedOrigins = allowedOrigins;
    this.sockets = new Map();
    this.unsubscribe = store.subscribe(() => {
      for (const [socket, binding] of this.sockets) if (!this.active(binding)) socket.destroy();
    });
  }
  active(binding: BrowserBinding | null | undefined): binding is BrowserBinding {
    return (
      !!binding &&
      binding.environmentId === this.store.get("chat-t3-runtime")?.environmentId &&
      Date.parse(binding.expiresAt) > Date.now() &&
      (!binding.deviceId ||
        this.pairing.active(
          this.pairing.devices().find((device) => device.deviceId === binding.deviceId),
        ))
    );
  }
  binding(req: Pick<IncomingMessage, "headers">) {
    for (const cookie of (req.headers.cookie ?? "").split(";")) {
      const binding = this.store.get(`chat-browser:${digest(cookie.trim())}`);
      if (this.active(binding) && (!this.pairing.remoteRequest(req) || binding.deviceId))
        return binding;
    }
    return null;
  }
  async bootstrap(
    req: IncomingMessage,
    res: ServerResponse<IncomingMessage> & { req: IncomingMessage },
    access: BrowserAccess,
  ) {
    const device = access.device;
    if (device && !PAIRING_SCOPES.every((scope) => device.scopes.includes(scope)))
      throw new Error(
        "This device does not have the permissions required for the native Tot Code client.",
      );
    const session = this.chat.session();
    const paused = this.store.get("coordinator-backend") === "paused";
    if ((!this.chat.active() && !paused) || !session) throw new Error("Set up Tot Chat first.");
    if (paused && this.chat.rpc.runtime().environmentId !== session.environmentId)
      throw new Error("The paused Tot conversation belongs to another host environment.");
    if (!paused && session.state === "idle") await this.chat.refreshInstructions();
    if (!this.store.get("chat-native-client-since"))
      this.store.set("chat-native-client-since", new Date().toISOString());
    if (!this.binding(req)) {
      const result = await this.chat.rpc.browserSession();
      const expiresAt = new Date(
        Math.min(Date.parse(result.expiresAt), access.device?.expiresAt ?? Infinity),
      ).toISOString();
      const binding = {
        environmentId: session.environmentId,
        deviceId: access.device?.deviceId ?? null,
        expiresAt,
      };
      const cookies = result.cookies.map((cookie: string) => {
        this.store.set(`chat-browser:${digest(cookie.split(";")[0])}`, binding);
        return cookie;
      });
      res.setHeader("set-cookie", cookies);
    }
    return {
      url: `/code/${encodeURIComponent(session.environmentId)}/${encodeURIComponent(session.threadId)}`,
      environmentId: session.environmentId,
      threadId: session.threadId,
    };
  }
  check(req: Pick<IncomingMessage, "headers">) {
    if (
      (req.headers.origin && !this.allowedOrigins.has(req.headers.origin)) ||
      req.headers["sec-fetch-site"] === "cross-site"
    )
      throw new Error("Native Tot Code requires a same-origin browser.");
    const binding = this.binding(req);
    if (!binding)
      throw Object.assign(new Error("Open Tot Code through its authorized application."), {
        status: 401,
      });
    return binding;
  }
  /** Transfer the already uploaded private draft on the host, never back through the browser. */
  async adoptAttachment(req: Pick<IncomingMessage, "headers">, input: unknown) {
    const browser = this.check(req),
      session = this.chat.session();
    if (
      !isRecord(input) ||
      typeof input.id !== "string" ||
      !input.id ||
      input.id.length > 200 ||
      !session ||
      !this.chat.active() ||
      browser.environmentId !== session.environmentId ||
      input.environmentId !== session.environmentId ||
      input.threadId !== session.threadId
    )
      throw new Error("The draft attachment belongs to another conversation or environment.");
    const runtime = this.chat.rpc.runtime();
    if (runtime.environmentId !== session.environmentId)
      throw new Error("The native attachment environment changed.");
    const [photo] = pendingPhotos(this.store, [input.id], this.chat.worker, session.id);
    if (photo.providerSessionId !== session.id)
      throw new Error("Only this conversation's private draft attachment can be adopted.");
    const current = () => {
      const latest = this.chat.session(),
        connected = this.chat.rpc.runtime();
      this.check(req);
      if (
        !this.chat.active() ||
        latest?.id !== session.id ||
        latest.epoch !== session.epoch ||
        latest.threadId !== session.threadId ||
        latest.environmentId !== session.environmentId ||
        connected.environmentId !== runtime.environmentId ||
        connected.endpoint !== runtime.endpoint ||
        JSON.stringify(pendingPhotos(this.store, [photo.id], this.chat.worker, session.id)[0]) !==
          JSON.stringify(photo)
      )
        throw new Error("The draft attachment source changed during preparation.");
    };
    // The existing native upload receipt retains retries. Its scope includes the exact environment.
    const scope = JSON.stringify([session.environmentId, session.id]);
    const key = `${scope}:${photo.id}`;
    current();
    let upload = this.draftUploads.get(key);
    if (!upload) {
      upload = this.chat.rpc.upload(photo, scope).finally(() => this.draftUploads.delete(key));
      this.draftUploads.set(key, upload);
    }
    const attachment = await upload;
    current();
    return attachment;
  }
  associateInput(
    req: Pick<IncomingMessage, "headers">,
    input: unknown,
    access: BrowserAccess,
    workArea: WorkArea,
  ) {
    if (
      !isRecord(input) ||
      typeof input.id !== "string" ||
      !input.id.trim() ||
      input.id.length > 1000
    )
      throw new Error(
        "The accepted message identifier is missing. Refresh Tot to reconnect work-area actions; your message does not need to be sent again.",
      );
    const browser = this.check(req),
      session = this.chat.session();
    // The native app has no Tot browser or window token. Its link names only its own device.
    const browserless = input.clientBrowser === "none" && input.clientToken === undefined;
    const client = browserless ? null : workArea.session(input.clientToken, access);
    if (
      !session ||
      browser.environmentId !== session.environmentId ||
      input.environmentId !== session.environmentId ||
      input.threadId !== session.threadId
    )
      throw new Error("The native Tot input belongs to another conversation.");
    const work = this.chat.work(input.id),
      receipt = this.store.get(`provider-input:${input.id}`);
    if (!client) {
      // Sent with the socket write, so it normally lands before intake. A late link may still
      // claim an unowned input of this conversation that intake observed moments ago.
      const owner = this.store.get(`work-client:${input.id}`);
      if (owner)
        return {
          associated: owner.clientId === `browserless:${access.device?.deviceId ?? "local"}`,
        };
      if (
        work &&
        (!receipt?.nativeClient ||
          receipt.sessionId !== session.id ||
          !receipt.observedAt ||
          Date.parse(receipt.observedAt) < Date.now() - INPUT_LINK_WINDOW_MS)
      )
        return this.refuseLink(work.id);
      workArea.bindRequest(input.id, { clientBrowser: "none" }, access);
      return { associated: true };
    }
    if (workArea.clientFor(input.id)) return { associated: true };
    // The message stays sent and keeps its owner; this window may only open that assignment.
    if (
      work &&
      (this.store.get(`work-client:${input.id}`) ||
        !receipt?.nativeClient ||
        receipt.sessionId !== session.id ||
        !receipt.observedAt ||
        Date.parse(receipt.observedAt) < client.registeredAt)
    )
      return this.refuseLink(work.id);
    workArea.bind(input.id, input.clientToken, access);
    return { associated: true };
  }
  /** A definitive refusal ends any browser tool still waiting for this request's link. */
  private refuseLink(workId: string) {
    if (!this.store.get(`work-client:${workId}`))
      this.store.set(`input-client-refused:${workId}`, { refusedAt: new Date().toISOString() });
    return { associated: false, workId };
  }
  options(req: Pick<IncomingMessage, "headers" | "url" | "method">) {
    const endpoint = new URL(this.chat.rpc.runtime().endpoint);
    const { authorization: _authorization, ...headers } = req.headers;
    return {
      hostname: endpoint.hostname,
      port: endpoint.port,
      path: req.url,
      method: req.method,
      headers: { ...headers, host: endpoint.host, "x-forwarded-host": req.headers.host },
    };
  }
  http(req: IncomingMessage, res: ServerResponse<IncomingMessage> & { req: IncomingMessage }) {
    this.check(req);
    const upstream = request(this.options(req), (response) => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(res);
    });
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.on("aborted", () => upstream.destroy());
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  }
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    try {
      const binding = this.check(req);
      const upstream = request(this.options(req));
      upstream.on("upgrade", (response, peer, buffered) => {
        socket.write(
          `HTTP/1.1 101 Switching Protocols\r\n${Object.entries(response.headers)
            .map(([key, value]) => `${key}: ${value}`)
            .join("\r\n")}\r\n\r\n`,
        );
        if (head.length) peer.write(head);
        if (buffered.length) socket.write(buffered);
        this.sockets.set(socket, binding);
        let expiry: ReturnType<typeof setTimeout> | undefined;
        const expire = () => {
          if (!this.active(binding)) {
            socket.destroy();
            return;
          }
          expiry = setTimeout(
            expire,
            Math.min(2147483647, Math.max(1, Date.parse(binding.expiresAt) - Date.now())),
          );
        };
        expire();
        socket.on("close", () => {
          clearTimeout(expiry);
          this.sockets.delete(socket);
          peer.destroy();
        });
        peer.on("close", () => socket.destroy());
        socket.on("error", () => peer.destroy());
        peer.on("error", () => socket.destroy());
        socket.pipe(peer).pipe(socket);
      });
      upstream.on("response", (response) => {
        socket.end(`HTTP/1.1 ${response.statusCode} Rejected\r\nConnection: close\r\n\r\n`);
        response.resume();
      });
      upstream.on("error", () => socket.destroy());
      upstream.end();
    } catch {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    }
  }
  close() {
    this.unsubscribe();
    for (const socket of this.sockets.keys()) socket.destroy();
  }
}
