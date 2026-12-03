import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { Connections } from "../src/connections.ts";
import { WorkArea } from "../src/work-area.ts";

test("work area resolves exact authorized workers with public metadata and cannot create projects or conversations", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-work-area-"));
  const store = new Store(directory),
    roles = new Connections(store);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("connection", {
    endpoint: "http://127.0.0.1:3773",
    environmentId: "same-environment",
    credentialId: "fixture",
    token: "fixture",
    expiresAt: Date.now() + 60000,
  });
  store.set("discovery", {
    environmentId: "same-environment",
    projects: [{ id: "project", title: "Tot", workspaceRoot: "/tot" }],
    providers: [{ providerInstanceId: "configured", driverKind: "codex", models: [] }],
  });
  store.put("work", {
    id: "assignment",
    project_id: "project",
    coordinator_id: "main-coordinator",
    request: "Keep the same accepted owner",
    prompt: "",
    status: "running",
    thread_id: "persistent-main",
    run_id: "main-run",
    message_id: null,
    credential_id: null,
    result: null,
    error: null,
    activity: "[]",
    created_at: "2026-10-20",
    updated_at: "2026-10-20",
  });
  store.put("coordinators", {
    id: "main-coordinator",
    project_id: "project",
    selection: "{}",
    title: "Tot",
    thread_id: "persistent-main",
    launch_state: "ready",
  });
  store.set("work-worker-environment:assignment", "same-environment");
  store.set("workers:assignment", [
    {
      environmentId: "same-environment",
      threadId: "accepted-worker",
      runId: "accepted-run",
      projectId: "project",
      status: "running",
    },
  ]);
  const calls: string[] = [];
  t.mock.method(roles.worker, "call", async (name: string, input: { threadId: string }) => {
    calls.push(name);
    assert.equal(name, "t3_thread_read");
    assert.equal(input.threadId, "accepted-worker");
    return {
      thread: {
        threadId: "accepted-worker",
        projectId: "project",
        title: "Typed task",
        status: "running",
        activeRunId: "accepted-run",
        latestRunId: "accepted-run",
        providerInstanceId: "configured",
        model: "exact-model",
        updatedAt: "2026-10-20T02:00:00Z",
        parentThreadId: null,
      },
      recentRuns: [
        {
          runId: "accepted-run",
          startedAt: "2026-10-20T01:00:00Z",
          requestedAt: "2026-10-20T00:00:00Z",
        },
      ],
    };
  });
  const area = new WorkArea(store, roles.worker, "http://127.0.0.1:4317");
  const worker = await area.target({ kind: "worker", threadId: "accepted-worker" });
  assert.equal(worker.kind, "worker");
  if (worker.kind !== "worker") assert.fail("Expected exact worker destination");
  assert.equal(worker.agent.threadId, "accepted-worker");
  assert.equal(worker.agent.runId, "accepted-run");
  assert.equal(worker.agent.projectTitle, "Tot");
  assert.equal(worker.agent.driverKind, "codex");
  assert.equal(worker.agent.model, "exact-model");
  assert.equal(worker.agent.ownedByTot, true);
  assert.deepEqual(await area.target({ kind: "worker", threadId: "persistent-main" }), {
    kind: "conversation",
  });
  for (const kind of ["thread.create", "project.create", "new-conversation"])
    await assert.rejects(area.target({ kind }), /supported Tot destination/);
  await assert.rejects(
    area.target({ kind: "project", projectId: "other", view: "files" }),
    /not authorized/,
  );
  assert.deepEqual(calls, ["t3_thread_read"]);
  assert.equal(store.all("work")[0].thread_id, "persistent-main");
});

test("desktop requests retain their own instance even when an old client asks for shared host routing", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-host-browser-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const roles = new Connections(store);
  const area = new WorkArea(store, roles.worker, "http://127.0.0.1:4317");
  for (const [device, nativePreview, sharedBrowser, browserClientId] of [
    ["mac", true, true, "local-mac"],
    ["linux", true, true, "local-linux"],
    ["web", false, true, undefined],
    ["legacy", true, false, "legacy-device"],
    ["missing", true, true, undefined],
  ] as const) {
    const access = { device: { deviceId: device } };
    const client = area.register(
      { nativePreview, sharedBrowser, browserClientId, visible: true },
      access,
    );
    const workId = `browser-request-${device}`;
    area.bind(workId, client.clientToken, access);
    assert.equal(
      store.get<{ browserClientId?: string }>(`work-client:${workId}`)?.browserClientId,
      nativePreview ? (browserClientId ?? `disconnected:${client.clientId}`) : undefined,
    );
  }
});

test("a cold chat send and a heartbeat bind the same window within its paired device", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-inline-window-"));
  const store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const area = new WorkArea(store, new Connections(store).worker, "http://127.0.0.1:4317");
  const phone = { device: { deviceId: "phone" } };
  const window = { windowKey: "12345678-1234-4234-8234-123456789abc", nativePreview: true };
  const registered = area.register(window, phone);
  area.bind("inline-chat-window-request", registered.clientToken, phone);
  const heartbeat = area.register(window, phone);
  assert.deepEqual(heartbeat, registered);
  assert.equal(area.clientFor("inline-chat-window-request")?.clientId, heartbeat.clientId);
  assert.notEqual(area.register(window, { device: { deviceId: "desktop" } }).clientId, registered.clientId);
  assert.throws(() => area.register({ windowKey: "bad" }, phone), /Invalid Tot window/);
});

test("browserless native requests bind to the host's background browser without overriding an explicit window", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-browserless-request-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const area = new WorkArea(store, new Connections(store).worker, "http://127.0.0.1:4317");
  const phone = { device: { deviceId: "iphone" } };
  type Binding = { nativePreview?: boolean; browserClientId?: string; clientId: string };
  // The 2026-11-19 iPhone request sent no window token, so its page check had no browser route.
  area.bindRequest("phone-request-without-scope", { clientToken: undefined }, phone);
  assert.ok(!store.get("work-client:phone-request-without-scope"));
  area.bindRequest("phone-browserless-request", { clientBrowser: "none" }, phone);
  const binding = store.get<Binding>("work-client:phone-browserless-request");
  assert.equal(binding?.nativePreview, false, "routes to the background browser, like the web app");
  assert.equal(binding?.browserClientId, undefined, "never names another device's browser");
  assert.ok(!area.clientFor("phone-browserless-request"));
  assert.throws(
    () => area.bindRequest("phone-invalid-request", { clientBrowser: "desktop" }, phone),
    /Invalid client browser/,
  );
  // A desktop window's explicit browser selection wins over any browserless declaration.
  const mac = { device: { deviceId: "mac" } };
  const desktop = area.register(
    { nativePreview: true, browserClientId: "mac-browser", visible: true },
    mac,
  );
  area.bindRequest(
    "desktop-explicit-request",
    { clientToken: desktop.clientToken, clientBrowser: "none" },
    mac,
  );
  assert.equal(
    store.get<Binding>("work-client:desktop-explicit-request")?.browserClientId,
    "mac-browser",
  );
  // Another device cannot borrow that window's token, and a retry keeps the first binding.
  assert.throws(
    () =>
      area.bindRequest(
        "phone-borrowed-request",
        { clientToken: desktop.clientToken, clientBrowser: "none" },
        phone,
      ),
    /disconnected/,
  );
  area.bindRequest("phone-browserless-request", { clientBrowser: "none" }, mac);
  assert.equal(
    store.get<Binding>("work-client:phone-browserless-request")?.clientId,
    binding?.clientId,
  );
});
