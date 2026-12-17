import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Store } from "../src/store.ts";
import { stopIsolatedHost } from "./fixtures/stop-isolated-host.ts";

test("startup restores only work-scoped visuals and leaves competing legacy references with their first owner", { timeout: 15000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-startup-visuals-"));
  let child: ChildProcess | undefined;
  t.after(async () => {
    if (child) await stopIsolatedHost(child);
    await rm(directory, { recursive: true, force: true });
  });
  const store = new Store(directory);
  store.set("preferences", { hapstack: false, motion: true, nickname: "Tot" });
  const at = "2026-01-01T00:00:00.000Z";
  for (const id of ["z-first", "a-second", "visible", "no-artifact"]) {
    store.put("work", {
      id, project_id: "fixture", coordinator_id: "tot", request: "", prompt: "",
      status: "completed", thread_id: "legacy-thread", run_id: `run-${id}`, created_at: at, updated_at: at,
    });
  }
  const ref = (id: string, itemId: string) => ({ id, itemId, height: 480, title: id, threadId: "legacy-thread" });
  store.set("artifacts:z-first", [ref("first-owner", "shared-item")]);
  store.set("artifacts:a-second", [ref("not-owner", "shared-item")]);
  store.set("artifacts:visible", [ref("also-visible", "own-item")]);
  store.set("artifacts:thread:legacy-thread", [ref("thread-index-only", "thread-index-item")]);
  store.set("artifacts:orphan", [ref("orphan", "orphan-item")]);
  store.set("work-environment:z-first", "legacy-owner-env");
  store.set("artifact:first-owner", { html: "<p>Archived first-owner visual</p>" });
  assert.deepEqual(store.all("messages"), []);
  store.close();

  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert.ok(address && typeof address !== "string");
  const { port } = address;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const origin = `http://127.0.0.1:${port}`;
  const fixture = `
    import { TotChatRuntime } from "./src/chat/runtime.ts";
    TotChatRuntime.prototype.start = async () => { await new Promise(() => {}); };
    await import("./src/server.ts");
  `;
  for (let startup = 0; startup < 2; startup++) {
    const host = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", fixture], {
      env: {
        PATH: process.env.PATH,
        HOME: directory,
        XDG_CONFIG_HOME: directory,
        XDG_CACHE_HOME: directory,
        XDG_DATA_HOME: directory,
        TOT_DATA_DIR: directory,
        TOT_PORT: String(port),
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    child = host;
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Isolated host did not listen.")), 6000);
      host.once("exit", (code) => { clearTimeout(timeout); reject(new Error(`Isolated host exited: ${code}`)); });
      host.stdout.on("data", (chunk) => {
        if (String(chunk).includes("Tot is ready")) { clearTimeout(timeout); resolve(); }
      });
    });
    const response = await fetch(origin + "/api/messages?limit=20", { signal: AbortSignal.timeout(2500) });
    assert.equal(response.status, 200);
    const { messages } = await response.json() as { messages: {
      id: string; work_id: string; artifacts: { id: string }[]; streaming: boolean; run_id: string;
    }[] };
    assert.deepEqual(messages.map((message) => [
      message.id, message.work_id, message.artifacts.map((item) => item.id), message.streaming, message.run_id,
    ]), [
      ["visual:first-owner", "z-first", ["first-owner"], false, "run-z-first"],
      ["visual:also-visible", "visible", ["also-visible"], false, "run-visible"],
    ]);
    const html = await fetch(origin + "/api/artifact?id=first-owner", { signal: AbortSignal.timeout(2500) });
    assert.equal(html.status, 200);
    assert.match(await html.text(), /Archived first-owner visual/);
    await stopIsolatedHost(host);
    const saved = new Store(directory, { readOnly: true });
    assert.equal(saved.get("message-environment:visual:first-owner"), "legacy-owner-env");
    assert.equal(saved.get("thread-visual:legacy-thread:shared-item"), "visual:first-owner");
    saved.close();
  }
});
