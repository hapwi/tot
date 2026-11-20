const MAX_BYTES = 16 * 1024 * 1024;
/** A socket that never reports `close` after failing is abandoned this long after the failure. */
const CLOSE_GRACE_MS = 2000;

/** A persistent browser channel. The one-use credential is a subprotocol, never a URL parameter. */
export async function connectBrowserDuplex(
  endpoint: string,
  ticket: string,
  options: {
    signal: AbortSignal;
    role: "device" | "runtime";
    onMessage: (value: Record<string, unknown>) => void | Promise<void>;
  },
) {
  if (!/^[\w-]{43}$/.test(ticket)) throw new Error("Invalid browser connection ticket.");
  const url = new URL(endpoint);
  if (!["http:", "https:"].includes(url.protocol) || url.search || url.username || url.password)
    throw new Error("Invalid browser connection endpoint.");
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  if (options.signal.aborted) throw new Error("Browser connection cancelled.");
  const socket = new WebSocket(url, ["tot-browser-v1", `ticket.${ticket}`]);
  let ready = false;
  let pendingBytes = 0;
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  let resolveClosed!: () => void;
  const connected = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  const metrics = {
    sentMessages: 0,
    receivedMessages: 0,
    sentBytes: 0,
    receivedBytes: 0,
    queueHighWater: 0,
  };
  const started = performance.now();
  let error: string | undefined;
  let settled = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let grace: ReturnType<typeof setTimeout> | undefined;
  /** Runs once, from the socket's close event or, if that never arrives, the grace timer. */
  const settle = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    clearTimeout(watchdog);
    clearTimeout(grace);
    clearInterval(timer);
    options.signal.removeEventListener("abort", abort);
    if (!ready) rejectReady(new Error(error ?? "Browser connection closed before authentication."));
    report();
    resolveClosed();
  };
  const shut = (code?: number) => {
    try {
      if (code) socket.close(code, "Browser channel closed");
      else socket.close();
    } catch {
      /* Already closed. */
    }
    // A stalled or half-open path may never deliver the close handshake.
    grace ??= setTimeout(settle, CLOSE_GRACE_MS);
    grace.unref?.();
  };
  const fail = (message: string) => {
    error ??= message;
    rejectReady(new Error(message));
    shut(4008);
  };
  // The host advertises a heartbeat; silence for three intervals means the path is gone even
  // though no FIN/RST arrived (sleep, network change, or a host that dropped this socket).
  let heartbeatMs = 0;
  const alive = () => {
    if (!heartbeatMs || settled) return;
    clearTimeout(watchdog);
    watchdog = setTimeout(() => fail("Browser channel stopped responding."), heartbeatMs * 3);
    watchdog.unref?.();
  };
  const abort = () => fail("Browser connection cancelled.");
  const timeout = setTimeout(() => fail("Browser connection did not become ready."), 10000);
  const report = () => {
    if (typeof process !== "undefined" && process.env.TOT_BROWSER_TIMING === "1")
      console.error(
        JSON.stringify({
          event: "tot-browser-transport",
          role: options.role,
          elapsedMs: Math.round(performance.now() - started),
          ...metrics,
        }),
      );
  };
  const timer = setInterval(report, 5000);
  timer.unref?.();
  options.signal.addEventListener("abort", abort, { once: true });
  socket.addEventListener("error", () => fail("Browser connection failed."));
  socket.addEventListener("close", settle);
  socket.addEventListener("message", (event) => {
    try {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (typeof event.data !== "string") throw new Error("Invalid browser message.");
      const bytes = new TextEncoder().encode(event.data).length;
      if (bytes > 32 * 1024 * 1024 || pendingBytes + bytes > MAX_BYTES)
        throw new Error("Browser receive queue exceeded its limit.");
      const value = JSON.parse(event.data);
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Invalid browser message.");
      metrics.receivedMessages++;
      metrics.receivedBytes += bytes;
      if (!ready) {
        if (value.type !== "ready") throw new Error("Browser channel was not authenticated.");
        ready = true;
        clearTimeout(timeout);
        if (
          typeof value.heartbeatMs === "number" &&
          value.heartbeatMs >= 1000 &&
          value.heartbeatMs <= 60000
        )
          heartbeatMs = value.heartbeatMs;
        alive();
        resolveReady();
        return;
      }
      alive();
      if (value.type === "heartbeat") return;
      pendingBytes += bytes;
      metrics.queueHighWater = Math.max(metrics.queueHighWater, pendingBytes);
      // CDP IDs order replies; unrelated pages must not wait behind an asynchronous open/close.
      Promise.resolve(options.onMessage(value))
        .catch(() => fail("Browser message failed."))
        .finally(() => {
          pendingBytes -= bytes;
        });
    } catch {
      fail("Invalid or overloaded browser channel.");
    }
  });
  await connected;
  return {
    closed,
    metrics,
    get error() {
      return error;
    },
    send(value: Record<string, unknown>) {
      if (options.signal.aborted || socket.readyState !== WebSocket.OPEN)
        throw new Error("Browser connection is closed.");
      const text = JSON.stringify(value);
      const bytes = new TextEncoder().encode(text).length;
      if (socket.bufferedAmount + bytes > MAX_BYTES) {
        fail("Browser send queue exceeded its limit.");
        throw new Error("Browser send queue exceeded its limit.");
      }
      metrics.queueHighWater = Math.max(metrics.queueHighWater, socket.bufferedAmount + bytes);
      socket.send(text);
      metrics.sentMessages++;
      metrics.sentBytes += bytes;
    },
    close() {
      shut();
    },
  };
}

export type BrowserDuplex = Awaited<ReturnType<typeof connectBrowserDuplex>>;
