import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createHmac, randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import type { Writable, Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import {
  readBrowserLines,
  desktopBrowserKey,
  type DesktopBrowserKey,
} from "../shared/browser-transport.ts";

const [entry, ...args] = process.argv.slice(2);
if (!entry) throw new Error("Select the owned backend entry.");
const bridge = args[0] === "serve" && process.env.TOT_CHAT_GATEWAY_SECRET_FILE;
const child = spawn(process.execPath, [entry, ...args], {
  stdio: bridge ? ["inherit", "inherit", "inherit", "pipe", "pipe", "pipe"] : "inherit",
  env: { ...process.env, ...(bridge ? { T3CODE_BOOTSTRAP_FD: "5", T3CODE_MODE: "web" } : {}) },
});
let closed = false;
const stop = () => {
  closed = true;
  child.kill("SIGTERM");
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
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
  const origin = new URL(process.env.TOT_CHAT_GATEWAY_URL!).origin;
  const headers = { authorization, "content-type": "application/json" };
  const attached = new Map<string, DesktopBrowserKey>();
  const send = (value: Record<string, unknown>) =>
    (child.stdio[3] as Writable).write(JSON.stringify(value) + "\n");
  let outgoing = Promise.resolve();
  const lines = createInterface({ input: child.stdio[4] as Readable, crlfDelay: Infinity });
  lines.on("line", (line) => {
    outgoing = outgoing
      .then(async () => {
        const response = await fetch(`${origin}/chat/browser-runtime`, {
          method: "POST",
          headers,
          body: JSON.stringify({ command: JSON.parse(line) }),
          signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) throw new Error("Desktop browser command was not delivered.");
      })
      .catch(() => {
        for (const key of attached.values()) send({ type: "detached", ...key });
        attached.clear();
      });
  });
  while (!closed) {
    try {
      const response = await fetch(`${origin}/chat/browser-runtime`, { headers });
      if (!response.ok || !response.body) throw new Error("Browser bridge is unavailable.");
      await readBrowserLines(response.body, (event) => {
        if (event.type === "heartbeat") return;
        if (typeof event.threadId !== "string" || typeof event.tabId !== "string") return;
        const key = { threadId: event.threadId, tabId: event.tabId };
        if (event.type === "attached") attached.set(desktopBrowserKey(key), key);
        if (event.type === "detached") attached.delete(desktopBrowserKey(key));
        send(event);
      });
    } catch {
      /* The host may restart independently; reconnect without restarting the model. */
    }
    for (const key of attached.values()) send({ type: "detached", ...key });
    attached.clear();
    if (!closed) await delay(1000);
  }
}
