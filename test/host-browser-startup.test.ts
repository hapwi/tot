import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocket } from "ws";

test("the local host accepts its desktop browser while the Chat runtime is still starting", { timeout: 15000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tot-host-browser-"));
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert.ok(address && typeof address === "object");
  probe.close();
  await once(probe, "close");
  const base = `http://127.0.0.1:${address.port}`;
  // Run the real host, but hold backend startup until after the desktop has connected.
  const fixture = `
    import { TotChatRuntime } from "./src/chat/runtime.ts";
    TotChatRuntime.prototype.start = async () => {
      process.send("runtime starting");
      await new Promise(resolve => process.once("message", resolve));
      process.send("runtime started");
    };
    await import("./src/server.ts");
  `;
  const child = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", fixture], {
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(TOT_|T3_|T3CODE_)/.test(key))),
      XDG_CONFIG_HOME: dir,
      XDG_CACHE_HOME: dir,
      XDG_DATA_HOME: dir,
      TOT_DATA_DIR: dir,
      TOT_PORT: String(address.port),
    },
    stdio: ["ignore", "pipe", "inherit", "ipc"],
  });
  let peer: WebSocket | undefined;
  t.after(async () => {
    peer?.terminate();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
  });
  const ready = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error("Host listener waited for the Chat runtime")), 4000);
    child.stdout!.on("data", (data) => {
      if (String(data).includes("Tot is ready")) {
        clearTimeout(timeout);
        resolve();
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(Error(`Host exited: ${code}`));
    });
  });
  const [[phase]] = await Promise.all([once(child, "message"), ready]);
  assert.equal(phase, "runtime starting");
  const root = await fetch(base + "/");
  assert.equal(root.status, 200);
  assert.equal(root.headers.get("cache-control"), "no-store");
  assert.match(root.headers.get("content-type") ?? "", /^text\/plain/);
  assert.match(await root.text(), /Open Tot on your desktop or iPhone/);
  for (const retired of [
    "/index.html",
    "/code",
    "/manifest.webmanifest",
    "/manifest-light.webmanifest",
    "/push-worker.js",
    "/theme-init.js",
  ]) {
    const response = await fetch(base + retired, { redirect: "manual" });
    assert.equal(response.status, 404, retired);
  }
  for (const [path, method] of [
    ["/api/push", "GET"],
    ["/api/push/focus", "POST"],
    ["/api/push/subscribe", "POST"],
    ["/api/push/unsubscribe", "POST"],
  ]) {
    const response = await fetch(base + path, { method, redirect: "manual" });
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get("set-cookie"), null);
  }
  const nativePush = await fetch(base + "/api/push/native");
  assert.equal(nativePush.status, 200);
  assert.equal((await nativePush.json()).subscribed, false);
  const oauth = await fetch(base + "/oauth/apps/callback");
  assert.equal(oauth.status, 200);
  assert.equal(oauth.headers.get("cache-control"), "no-store");
  assert.match(oauth.headers.get("content-security-policy") ?? "", /script-src 'nonce-/);
  assert.match(await oauth.text(), /Finishing your connection/);

  const events = await fetch(base + "/api/events?chatUpdates=1", {
    signal: AbortSignal.timeout(3000),
  });
  assert.equal(events.headers.get("content-type"), "text/event-stream");
  const stream = events.body!.getReader();
  try {
    assert.match(new TextDecoder().decode((await stream.read()).value), /data: ready\n\n/);
  } finally {
    await stream.cancel();
  }

  const identity = await fetch(base + "/api/machines?identity=1");
  assert.equal(identity.status, 200);
  const { instanceId } = await identity.json();
  assert.ok(instanceId);
  const headers = { origin: base, "x-tot-request": "1", "content-type": "application/json" };
  const windowKey = "94ae44ce-1b82-4e23-a94d-32b247bdfb59";
  const registerWindow = (browserClientId: string) => fetch(base + "/api/workbench/client", {
    method: "POST",
    headers,
    body: JSON.stringify({ windowKey, nativePreview: true, browserClientId }),
  });
  // This Electron instance was registered before the host restarted and has not reconnected.
  const retiredElectronId = createHash("sha256")
    .update("local:324fe418-9866-4ec6-89a5-29d2d23331db")
    .digest("hex");
  const stale = await registerWindow(retiredElectronId);
  const staleWindow = await stale.json();
  assert.equal(stale.status, 200, staleWindow.error);
  const registration = await fetch(base + "/api/desktop-browser", {
    method: "POST",
    headers: { origin: base, "x-tot-request": "1", "content-type": "application/json" },
    body: JSON.stringify({
      action: "register",
      instanceId: "0835b94f-cad0-4c8b-b3ba-57193eb18019",
      hosting: true,
      engine: "rune-webkit",
    }),
  });
  assert.equal(registration.status, 200);
  const { clientId, ticket } = await registration.json();
  peer = new WebSocket(base.replace("http:", "ws:") + "/api/desktop-browser/socket", [
    "tot-browser-v1",
    `ticket.${ticket}`,
  ]);
  const [message] = await once(peer, "message");
  assert.equal(JSON.parse(String(message)).type, "ready");
  const refreshed = await registerWindow(clientId);
  assert.equal(refreshed.status, 200);
  assert.equal((await refreshed.json()).clientToken, staleWindow.clientToken);
  const resumed = once(child, "message");
  child.send("release runtime");
  assert.equal((await resumed)[0], "runtime started");
});
