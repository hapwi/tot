import type { ChatMethods } from "../../../../src/shared/chat-contracts.ts";

type Method = keyof ChatMethods;
type Pending = {
  tag: Method;
  finish: (error?: Error, value?: unknown) => void;
  item?: (value: unknown) => void;
  mutation: boolean;
};

/** Acceptance is unknown after a sent mutation loses its acknowledgement. Never retry it automatically. */
export class ChatAcceptanceUnknown extends Error {
  constructor() {
    super(
      "The connection closed before acceptance was confirmed. Reconcile this message before sending again.",
    );
    this.name = "ChatAcceptanceUnknown";
  }
}

export class ChatAccessRequired extends Error {}

export type RpcOptions = {
  origin: string;
  environmentId?: string;
  fetch?: typeof fetch;
  socket?: (url: string) => WebSocket;
  timeoutMs?: number;
  initialHistory?: boolean;
};

/** Tot's browser transport for its pinned orchestration-v2 backend. Credentials stay HttpOnly. */
export class ChatRpc {
  private socket: WebSocket | null = null;
  private connecting: Promise<WebSocket> | null = null;
  private pending = new Map<string, Pending>();
  private heartbeat: ReturnType<typeof setTimeout> | undefined;
  private connectionListeners = new Set<(connected: boolean) => void>();
  private counter = 0;
  private closed = false;
  private abort = new AbortController();
  private connectionAbort = new AbortController();
  private generation = 0;
  private probe: {
    socket: WebSocket;
    done: Promise<boolean>;
    finish: (live: boolean) => void;
  } | null = null;

  private readonly options: RpcOptions;
  constructor(options: RpcOptions) {
    this.options = options;
  }

  isConnected() {
    return this.socket?.readyState === 1;
  }
  subscribeConnection(listener: (connected: boolean) => void) {
    this.connectionListeners.add(listener);
    // A new thread view can attach after the socket opened. Give it the current
    // transport state rather than waiting for another connection transition.
    listener(this.isConnected());
    return () => {
      this.connectionListeners.delete(listener);
    };
  }
  private connectionChanged() {
    for (const listener of this.connectionListeners) listener(this.isConnected());
  }

  /** Read-only first display, using T3's bounded HTTP route and existing browser grant. */
  async initialSnapshot(threadId: string) {
    if (!this.options.initialHistory) return null;
    const response = await (this.options.fetch ?? fetch)(
      new URL(
        `/api/orchestration/threads/${encodeURIComponent(threadId)}/bounded?compactTurnItems=1`,
        this.options.origin,
      ),
      {
        credentials: "same-origin",
        redirect: "error",
        cache: "no-store",
        headers: { "x-t3-orchestration-protocol": "2" },
        signal: AbortSignal.any([
          this.abort.signal,
          this.connectionAbort.signal,
          AbortSignal.timeout(6000),
        ]),
      },
    );
    if (!response.ok) return null; // The stream retains authoritative loading/deletion/errors.
    return response.json();
  }

  private async open(): Promise<WebSocket> {
    const generation = this.generation;
    const signal = AbortSignal.any([
      this.abort.signal,
      this.connectionAbort.signal,
      AbortSignal.timeout(this.options.timeoutMs ?? 15000),
    ]);
    const post = (path: string) =>
      (this.options.fetch ?? fetch)(new URL(path, this.options.origin), {
        method: "POST",
        credentials: "same-origin",
        redirect: "error",
        cache: "no-store",
        headers: { "x-tot-request": "1", "content-type": "application/json" },
        body: "{}",
        signal,
      });
    let response = await post("/api/auth/websocket-ticket");
    if (response.status === 401 && this.options.environmentId) {
      await response.body?.cancel();
      const renewed = await post("/api/chat/browser-session");
      if (!renewed.ok) {
        await renewed.body?.cancel();
        if (renewed.status === 401 || renewed.status === 403)
          throw new ChatAccessRequired(
            `Device access needs attention (HTTP ${renewed.status}). Check this device's pairing on your Tot host.`,
          );
        throw new Error(
          `Tot could not renew its conversation connection (HTTP ${renewed.status}).`,
        );
      }
      const browser = await renewed.json();
      if (browser.environmentId !== this.options.environmentId)
        throw new ChatAccessRequired(
          "The conversation environment changed. Reload Tot to reconnect.",
        );
      response = await post("/api/auth/websocket-ticket");
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403)
        throw new ChatAccessRequired(
          `Device access needs attention (HTTP ${response.status}). Check this device's pairing on your Tot host.`,
        );
      throw new Error(
        `Tot could not authorize its conversation connection (HTTP ${response.status}).`,
      );
    }
    const ticket = await response.json();
    if (typeof ticket.ticket !== "string" || !ticket.ticket)
      throw new Error("Tot returned an invalid connection ticket.");
    if (this.closed || generation !== this.generation)
      throw new Error("The conversation connection changed.");
    const url = new URL("/ws", this.options.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("wsTicket", ticket.ticket);
    url.searchParams.set("orchestrationProtocol", "2");
    const socket = (this.options.socket ?? ((value) => new WebSocket(value)))(url.href);
    this.socket = socket;
    socket.addEventListener("message", (event) => this.receive(socket, event));
    socket.addEventListener("close", () => {
      if (this.socket !== socket) return;
      clearTimeout(this.heartbeat);
      this.probe?.finish(false);
      this.socket = null;
      this.connectionChanged();
      for (const pending of Array.from(this.pending.values()))
        pending.finish(
          pending.mutation ? new ChatAcceptanceUnknown() : new Error("Tot Chat disconnected."),
        );
    });
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        socket.removeEventListener("open", opened);
        socket.removeEventListener("error", failed);
        socket.removeEventListener("close", failed);
        if (error) reject(error);
        else resolve();
      };
      const opened = () => finish();
      const failed = () => finish(new Error("Tot Chat could not open its connection."));
      const timer = setTimeout(() => {
        finish(new Error("Tot Chat connection timed out."));
        socket.close();
      }, this.options.timeoutMs ?? 15000);
      socket.addEventListener("open", opened, { once: true });
      socket.addEventListener("error", failed, { once: true });
      socket.addEventListener("close", failed, { once: true });
    });
    if (generation !== this.generation || this.socket !== socket)
      throw new Error("The conversation connection changed.");
    this.watchConnection(socket);
    this.connectionChanged();
    return socket;
  }

  private watchConnection(socket: WebSocket) {
    clearTimeout(this.heartbeat);
    this.heartbeat = setTimeout(() => {
      if (this.socket !== socket) return;
      void this.checkConnection(15000).then((live) => {
        if (this.socket !== socket) return;
        if (live) this.watchConnection(socket);
        else this.reset();
      });
    }, 5000);
  }

  private connect() {
    if (this.closed) return Promise.reject(new Error("The conversation connection is closed."));
    if (this.socket?.readyState === 1) return Promise.resolve(this.socket);
    if (!this.connecting) {
      const attempt = this.open().finally(() => {
        if (this.connecting === attempt) this.connecting = null;
      });
      this.connecting = attempt;
    }
    return this.connecting;
  }

  private receive(socket: WebSocket, event: MessageEvent) {
    if (this.socket !== socket) return;
    try {
      // The authenticated backend bounds snapshots/replay. An extra client-only size cutoff
      // closes valid history frames and can trap this conversation in a reconnect loop.
      if (typeof event.data !== "string") throw new Error("Invalid conversation frame.");
      const frame = JSON.parse(event.data);
      this.probe?.finish(true);
      if (frame._tag === "Pong") return;
      if (frame._tag === "Ping") {
        socket.send(JSON.stringify({ _tag: "Pong" }));
        return;
      }
      const pending = this.pending.get(String(frame.requestId));
      if (!pending) return;
      if (frame._tag === "Chunk" && Array.isArray(frame.values)) {
        try {
          for (const value of frame.values) pending.item?.(value);
        } catch (error) {
          // A projection/subscriber defect belongs to this stream, not the
          // transport or unrelated commands awaiting their receipts.
          pending.finish(error instanceof Error ? error : new Error(String(error)));
          socket.send(JSON.stringify({ _tag: "Interrupt", requestId: frame.requestId }));
        }
        socket.send(JSON.stringify({ _tag: "Ack", requestId: frame.requestId }));
      } else if (frame._tag === "Exit") {
        if (frame.exit?._tag === "Success") pending.finish(undefined, frame.exit.value);
        else {
          const failure = Array.isArray(frame.exit?.cause)
            ? frame.exit.cause.find((reason: { _tag: string }) => reason._tag === "Fail")?.error
            : undefined;
          const reason =
            pending.tag === "device.installIosRuntime" &&
            failure?._tag === "DeviceHostUnavailableError" &&
            typeof failure.reason === "string"
              ? failure.reason.split(/\r?\n/, 1)[0]?.slice(0, 300)
              : undefined;
          pending.finish(new Error(reason || "Tot rejected the conversation request."));
        }
      }
    } catch {
      socket.close();
    }
  }

  private start<K extends Method>(
    tag: K,
    payload: ChatMethods[K]["input"],
    options: { item?: (value: ChatMethods[K]["event"]) => void; mutation?: boolean; timeoutMs?: number } = {},
  ) {
    let cancelled = false;
    let cancelPending: (() => void) | undefined;
    const done = this.connect().then((socket) => {
      if (cancelled) throw new Error("Conversation request cancelled.");
      return new Promise<ChatMethods[K]["output"]>((resolve, reject) => {
        const id = String(++this.counter);
        let timer: ReturnType<typeof setTimeout> | undefined;
        let sent = false;
        const finish = (error?: Error, value?: unknown) => {
          if (!this.pending.delete(id)) return;
          clearTimeout(timer);
          if (error) reject(error);
          else resolve(value as ChatMethods[K]["output"]);
        };
        const interrupt = () => {
          if (socket.readyState === 1)
            socket.send(JSON.stringify({ _tag: "Interrupt", requestId: id }));
        };
        cancelPending = () => {
          finish(
            sent && options.mutation
              ? new ChatAcceptanceUnknown()
              : new Error("Conversation request cancelled."),
          );
          interrupt();
        };
        this.pending.set(id, {
          tag,
          finish,
          item: options.item
            ? (value) => options.item!(value as ChatMethods[K]["event"])
            : undefined,
          mutation: options.mutation === true,
        });
        if (!options.item)
          timer = setTimeout(() => {
            finish(
              options.mutation
                ? new ChatAcceptanceUnknown()
                : new Error("Conversation request timed out."),
            );
            interrupt();
          }, options.timeoutMs ?? this.options.timeoutMs ?? 30000);
        try {
          socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
          sent = true;
        } catch {
          finish(new Error("Tot could not send the conversation request."));
        }
      });
    });
    return {
      done,
      cancel: () => {
        cancelled = true;
        cancelPending?.();
      },
    };
  }

  request<K extends Method>(
    tag: K,
    payload: ChatMethods[K]["input"],
    options: { mutation?: boolean; timeoutMs?: number } = {},
  ) {
    return this.start(tag, payload, options).done;
  }

  subscribe<K extends Method>(
    tag: K,
    payload: ChatMethods[K]["input"],
    item: (value: ChatMethods[K]["event"]) => void,
  ) {
    return this.start(tag, payload, { item });
  }

  /** Native Effect RPC ping: foreground checks keep healthy subscriptions and sent commands intact. */
  checkConnection(timeoutMs = Math.min(this.options.timeoutMs ?? 15000, 15000)): Promise<boolean> {
    const socket = this.socket;
    if (!socket || socket.readyState !== 1) return Promise.resolve(false);
    if (this.probe?.socket === socket) return this.probe.done;
    let finish!: (live: boolean) => void;
    const done = new Promise<boolean>((resolve) => {
      let deadline = Date.now() + timeoutMs;
      const expired = () => {
        // iOS freezes timers with the page. A late callback needs a fresh observation window.
        if (Date.now() > deadline + 1000 && this.socket === socket && socket.readyState === 1) {
          deadline = Date.now() + timeoutMs;
          timer = setTimeout(expired, timeoutMs);
          try {
            socket.send(JSON.stringify({ _tag: "Ping" }));
          } catch {
            finish(false);
          }
          return;
        }
        finish(false);
      };
      let timer = setTimeout(expired, timeoutMs);
      finish = (live) => {
        clearTimeout(timer);
        if (this.probe?.socket === socket) this.probe = null;
        resolve(live);
      };
    });
    this.probe = { socket, done, finish };
    try {
      socket.send(JSON.stringify({ _tag: "Ping" }));
    } catch {
      finish(false);
    }
    return done;
  }

  /** A suspended OPEN socket may never close. Retire it without replaying sent mutations. */
  reset() {
    clearTimeout(this.heartbeat);
    this.probe?.finish(false);
    this.generation++;
    this.connectionAbort.abort();
    this.connectionAbort = new AbortController();
    this.connecting = null;
    const socket = this.socket;
    this.socket = null;
    this.connectionChanged();
    for (const pending of Array.from(this.pending.values()))
      pending.finish(
        pending.mutation
          ? new ChatAcceptanceUnknown()
          : new Error("Conversation connection closed."),
      );
    socket?.close();
  }

  close() {
    this.closed = true;
    this.abort.abort();
    this.reset();
  }
}
