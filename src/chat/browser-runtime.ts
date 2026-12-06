import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createHmac, randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { once } from "node:events";
import type { Writable, Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { desktopBrowserKey, type DesktopBrowserKey } from "../shared/browser-transport.ts";
import { connectBrowserDuplex, type BrowserDuplex } from "../shared/browser-duplex.ts";
import { watchServiceLease } from "../service-lease.ts";

const [entry, ...args] = process.argv.slice(2);
if (!entry) throw new Error("Select the owned backend entry.");
const bridge = args[0] === "serve" && process.env.TOT_CHAT_GATEWAY_SECRET_FILE;
const leased = bridge && process.env.TOT_APP_SERVICE_LEASE === "1";
const child = spawn(process.execPath, [entry, ...args], {
  stdio: bridge ? [leased ? "pipe" : "inherit", "inherit", "inherit", "pipe", "pipe", "pipe"] : "inherit",
  env: { ...process.env, ...(bridge ? { T3CODE_BOOTSTRAP_FD: "5", T3CODE_MODE: "web" } : {}) },
});
let closed = false;
const shutdown = new AbortController();
const stop = () => {
  if (closed) return;
  closed = true;
  shutdown.abort();
  child.kill("SIGTERM");
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
if (leased) watchServiceLease(stop);
child.once("exit", (code) => {
  closed = true;
  process.exit(code ?? 1);
});
child.once("error", (error) => {
  console.error(error.message);
  process.exit(1);
});
if (bridge) {
  const getArg = (name: string, fallback: string) => {
    const index = args.indexOf(name);
    return index < 0 ? fallback : (args[index + 1] ?? fallback);
  };
  (child.stdio.at(5) as Writable).end(
    JSON.stringify({
      mode: "desktop",
      noBrowser: true,
      port: Number(getArg("--port", "4319")),
      host: "127.0.0.1",
      t3Home: getArg("--base-dir", ""),
      desktopBootstrapToken: randomBytes(32).toString("base64url"),
      tailscaleServeEnabled: false,
      tailscaleServePort: 8443,
      desktopBrowserFd: 3,
      desktopBrowserControlFd: 4,
    }) + "\n",
  );
  const secret = (await readFile(bridge, "utf8")).trim();
  const authorization = `Bearer ${createHmac("sha256", secret).update("tot-desktop-browser-v1").digest("hex")}`;
  let origin: string;
  try {
    origin = new URL(process.env.TOT_CHAT_GATEWAY_URL!).origin;
  } catch (cause) {
    throw new Error("The Tot browser gateway URL is invalid.", { cause });
  }
  const headers = { authorization, "content-type": "application/json" };
  const attached = new Map<string, DesktopBrowserKey>();
  const send = async (value: Record<string, unknown>) => {
    const pipe = child.stdio[3] as Writable;
    if (!pipe.write(JSON.stringify(value) + "\n")) await once(pipe, "drain");
  };
  let channel: BrowserDuplex | undefined;
  const lines = createInterface({ input: child.stdio[4] as Readable, crlfDelay: Infinity });
  lines.on("line", (line) => {
    try {
      const command = JSON.parse(line);
      if (!channel) {
        if (typeof command.threadId === "string" && typeof command.tabId === "string")
          void send({ type: "detached", threadId: command.threadId, tabId: command.tabId }).catch(
            () => {},
          );
        return;
      }
      channel.send(command);
    } catch {
      channel?.close();
    }
  });
  while (!closed) {
    try {
      const response = await fetch(`${origin}/chat/browser-runtime`, {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "socket" }),
        signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(10000)]),
      });
      if (!response.ok) throw new Error("Browser bridge is unavailable.");
      const { ticket } = await response.json();
      channel = await connectBrowserDuplex(`${origin}/chat/browser-runtime/socket`, ticket, {
        role: "runtime",
        signal: shutdown.signal,
        onMessage: async (event) => {
          if (event.type === "heartbeat") return;
          if (typeof event.threadId !== "string" || typeof event.tabId !== "string") return;
          const key = { threadId: event.threadId, tabId: event.tabId };
          if (event.type === "attached") attached.set(desktopBrowserKey(key), key);
          if (event.type === "detached") attached.delete(desktopBrowserKey(key));
          await send(event);
        },
      });
      await channel.closed;
    } catch {
      /* The host may restart independently; reconnect without restarting the model. */
    }
    channel = undefined;
    // Detach messages share one browser channel; preserve their order before reconnecting.
    // react-doctor-disable-next-line react-doctor/async-await-in-loop
    for (const key of attached.values()) await send({ type: "detached", ...key }).catch(() => {});
    attached.clear();
    if (!closed) await delay(1000);
  }
}
