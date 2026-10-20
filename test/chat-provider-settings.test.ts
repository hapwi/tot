import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMethods } from "../src/shared/chat-contracts.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { WorkerStream } from "../src/provider/worker-stream.ts";
import { chatGatewayUrl } from "../src/chat/runtime.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";

type Upsert = Extract<
  NonNullable<ChatMethods["server.updateSettings"]["input"]["providerInstanceMutation"]>,
  { operation: "upsert" }
>;
function fixture(t: test.TestContext, state = "idle") {
  const { directory, store, worker, coordinator } = coordinatorFixture(t, T3ChatCoordinator);
  writeFileSync(join(directory, "environment-id"), "t3\n");
  const instances: Record<string, Upsert["instance"]> = {
    cursor: {
      driver: "cursor",
      enabled: true,
      config: { binaryPath: "cursor-agent", customModels: [{ id: "custom" }] },
    },
    grok: { driver: "grok", enabled: true },
  };
  const mutations: Upsert[] = [];
  const configuredInstances: Record<string, Upsert["instance"]> = {};
  const config = {
    providers: Object.entries(instances).map(([instanceId, instance]) => ({
      instanceId,
      driver: instance.driver,
    })),
    settings: { providerInstances: configuredInstances },
  };
  t.mock.method(worker, "connection", () => ({
    endpoint: "http://127.0.0.1:3773",
    environmentId: "t3",
  }));
  const session: ChatProviderSession = {
    id: "fixture",
    backend: "tot-t3",
    epoch: "fixture",
    state,
    environmentId: "tot",
    threadId: "thread",
    projectId: "project",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    selection: {
      providerId: "cursor",
      providerTitle: "Cursor",
      modelId: "fixture",
      modelTitle: "Fixture",
    },
  };
  t.mock.method(coordinator, "session", () => session);
  t.mock.method(coordinator, "blockingPending", () => []);
  const stream = new WorkerStream(store, worker, coordinator, () => {});
  coordinator.stream = stream;
  t.mock.method(stream, "view", () => ({ authenticated: true }));
  t.mock.method(stream, "providerConfig", async () => ({
    environment: { environmentId: "t3" },
    keybindingsConfigPath: join(directory, "keybindings.json"),
    settings: { providerInstances: instances },
  }));
  t.mock.method(coordinator.rpc, "config", async () => config);
  t.mock.method(coordinator.rpc, "runtime", () => ({ environmentId: "tot" }));
  t.mock.method(
    coordinator.rpc,
    "request",
    async (method: string, input: ChatMethods["server.updateSettings"]["input"]) => {
      assert.equal(method, "server.updateSettings");
      const mutation = input.providerInstanceMutation;
      assert.ok(mutation?.operation === "upsert");
      mutations.push(mutation);
      config.settings.providerInstances[mutation.instanceId] = mutation.instance;
    },
  );
  return { coordinator, instances, values: store, mutations };
}

test("catalog inherits exact T3 instances and custom models through native settings without repeated writes", async (t) => {
  const f = fixture(t);
  await f.coordinator.discover();
  assert.equal(f.mutations.length, 2);
  assert.deepEqual(f.mutations[0].instance, f.instances.cursor);
  assert.deepEqual(f.mutations[1].instance, f.instances.grok);
  await f.coordinator.discover();
  assert.equal(f.mutations.length, 2);
  assert.equal(f.values.get("chat-provider-source")?.environmentId, "t3");
});

test("provider changes wait for idle and do not transfer redacted credentials", async (t) => {
  const busy = fixture(t, "running");
  await busy.coordinator.discover();
  assert.deepEqual(busy.mutations, []);
  const f = fixture(t);
  f.instances.grok.environment = [{ name: "KEY", value: "", valueRedacted: true }];
  await f.coordinator.discover();
  assert.deepEqual(
    f.mutations.map((m) => m.instanceId),
    ["cursor"],
  );
  assert.deepEqual(f.values.get("chat-provider-source")?.unavailable, ["grok"]);
  assert.equal(f.values.get("chat-catalog")?.sourceError, null);
  assert.match(f.values.get("chat-catalog")?.hostSetupNotice ?? "", /once on the Tot host: grok/);
});

test("worker settings connection failure preserves the native chat catalog and reports the source error", async (t) => {
  const f = fixture(t);
  t.mock.method(f.coordinator.stream, "providerConfig", async () => {
    throw new Error("T3 is offline");
  });
  const catalog = await f.coordinator.discover();
  assert.equal(catalog.providers.length, 2);
  assert.match(catalog.sourceError ?? "", /T3 is offline/);
  assert.deepEqual(f.mutations, []);
});

test("native provider-account sharing requires the connected source environment identity on this host", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-provider-binding-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, "secrets"));
  writeFileSync(join(directory, "environment-id"), "t3\n");
  const f = fixture(t);
  t.mock.method(f.coordinator.stream, "providerConfig", async () => ({
    environment: { environmentId: "t3" },
    keybindingsConfigPath: join(directory, "keybindings.json"),
    settings: { providerInstances: f.instances },
  }));
  await f.coordinator.discover();
  assert.equal(
    f.values.get("chat-provider-source")?.credentialsDirectory,
    realpathSync(join(directory, "secrets")),
  );
  writeFileSync(join(directory, "environment-id"), "another-environment\n");
  await f.coordinator.discover();
  assert.equal(f.values.get("chat-provider-source")?.credentialsDirectory, null);
});

test("remote T3 paths never change host provider configuration, even when those paths exist locally", async (t) => {
  const f = fixture(t);
  const source = await f.coordinator.stream.providerConfig();
  t.mock.method(f.coordinator.worker, "connection", () => ({
    endpoint: "https://t3.example.test",
    environmentId: "t3",
  }));
  const catalog = await f.coordinator.discover();
  assert.deepEqual(f.mutations, []);
  assert.equal(catalog.providers.length, 2);
  assert.equal(catalog.sourceError, null);
  assert.match(catalog.hostSetupNotice ?? "", /once on the Tot Linux host/);
  assert.equal(f.values.get("chat-provider-source")?.credentialsDirectory, null);
  assert.equal(f.values.get("chat-provider-source")?.local, false);
  const stream = new WorkerStream(f.coordinator.store, f.coordinator.worker, undefined, () => {});
  stream.providerConfig = async () => source;
  await assert.rejects(stream.providerProfile("cursor"), /paths are not verified on this Tot host/);
});

test("an unverified loopback source cannot overwrite the host provider settings", async (t) => {
  const f = fixture(t);
  t.mock.method(f.coordinator.worker, "connection", () => ({
    endpoint: "http://localhost:3773",
    environmentId: "other",
  }));
  await f.coordinator.discover();
  assert.deepEqual(f.mutations, []);
  assert.equal(f.values.get("chat-provider-source")?.local, false);
});

test("the host gateway uses the configured Tot port and rejects invalid ports", () => {
  assert.equal(chatGatewayUrl(4317), "http://127.0.0.1:4317/chat/mcp");
  assert.equal(chatGatewayUrl("5321"), "http://127.0.0.1:5321/chat/mcp");
  for (const port of [0, -1, 65536, "invalid", 1.5])
    assert.throws(() => chatGatewayUrl(port), /TOT_PORT/);
});
