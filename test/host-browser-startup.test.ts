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
