import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkerStream } from "../src/provider/worker-stream.ts";
import { chatGatewayUrl } from "../src/chat/runtime.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";

function fixture(t: test.TestContext, state = "idle") {
  const directory = mkdtempSync(join(tmpdir(), "tot-provider-source-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "environment-id"), "t3\n");
  const instances = {
    cursor: {
      driver: "cursor",
      enabled: true,
      config: { binaryPath: "cursor-agent", customModels: [{ id: "custom" }] },
    },
    grok: { driver: "grok", enabled: true },
  };
  const values = new Map(),
    mutations = [];
  const coordinator = Object.create(T3ChatCoordinator.prototype);
  const config = {
    providers: Object.entries(instances).map(([instanceId, instance]) => ({
      instanceId,
      driver: instance.driver,
    })),
    settings: { providerInstances: {} },
  };
  Object.assign(coordinator, {
    worker: { connection: () => ({ endpoint: "http://127.0.0.1:3773", environmentId: "t3" }) },
    session: () => ({ state }),
    blockingPending: () => [],
    notify() {},
    store: { get: (key) => values.get(key), set: (key, value) => values.set(key, value) },
    stream: {
      view: () => ({ authenticated: true }),
      providerConfig: async () => ({
        environment: { environmentId: "t3" },
        keybindingsConfigPath: join(directory, "keybindings.json"),
        settings: { providerInstances: instances },
      }),
    },
    rpc: {
      config: async () => config,
      runtime: () => ({ environmentId: "tot" }),
      request: async (method: unknown, input) => {
        assert.equal(method, "server.updateSettings");
        mutations.push(input.providerInstanceMutation);
        config.settings.providerInstances[input.providerInstanceMutation.instanceId] =
          input.providerInstanceMutation.instance;
      },
    },
  });
  return { coordinator, instances, values, mutations };
}

test("catalog inherits exact T3 instances and custom models through native settings without repeated writes", async (t) => {
  const f = fixture(t);
  await f.coordinator.discover();
  assert.equal(f.mutations.length, 2);
  assert.deepEqual(f.mutations[0].instance, f.instances.cursor);
  assert.deepEqual(f.mutations[1].instance, f.instances.grok);
  await f.coordinator.discover();
  assert.equal(f.mutations.length, 2);
  assert.equal(f.values.get("chat-provider-source").environmentId, "t3");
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
  assert.deepEqual(f.values.get("chat-provider-source").unavailable, ["grok"]);
  assert.equal(f.values.get("chat-catalog").sourceError, null);
  assert.match(f.values.get("chat-catalog").hostSetupNotice, /once on the Tot host: grok/);
});

test("worker settings connection failure preserves the native chat catalog and reports the source error", async (t) => {
  const f = fixture(t);
  f.coordinator.stream.providerConfig = async () => {
    throw new Error("T3 is offline");
  };
  const catalog = await f.coordinator.discover();
  assert.equal(catalog.providers.length, 2);
  assert.match(catalog.sourceError, /T3 is offline/);
  assert.deepEqual(f.mutations, []);
});

test("native provider-account sharing requires the connected source environment identity on this host", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-provider-binding-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, "secrets"));
  writeFileSync(join(directory, "environment-id"), "t3\n");
  const f = fixture(t);
  f.coordinator.stream.providerConfig = async () => ({
    environment: { environmentId: "t3" },
    keybindingsConfigPath: join(directory, "keybindings.json"),
    settings: { providerInstances: f.instances },
  });
  await f.coordinator.discover();
  assert.equal(
    f.values.get("chat-provider-source").credentialsDirectory,
    realpathSync(join(directory, "secrets")),
  );
  writeFileSync(join(directory, "environment-id"), "another-environment\n");
  await f.coordinator.discover();
  assert.equal(f.values.get("chat-provider-source").credentialsDirectory, null);
});

test("remote T3 paths never change host provider configuration, even when those paths exist locally", async (t) => {
  const f = fixture(t);
  const source = await f.coordinator.stream.providerConfig();
  f.coordinator.worker.connection = () => ({
    endpoint: "https://t3.example.test",
    environmentId: "t3",
  });
  const catalog = await f.coordinator.discover();
  assert.deepEqual(f.mutations, []);
  assert.equal(catalog.providers.length, 2);
  assert.equal(catalog.sourceError, null);
  assert.match(catalog.hostSetupNotice, /once on the Tot Linux host/);
  assert.equal(f.values.get("chat-provider-source").credentialsDirectory, null);
  assert.equal(f.values.get("chat-provider-source").local, false);
  const stream = new WorkerStream(f.coordinator.store, f.coordinator.worker);
  stream.providerConfig = async () => source;
  await assert.rejects(stream.providerProfile("cursor"), /paths are not verified on this Tot host/);
});

test("an unverified loopback source cannot overwrite the host provider settings", async (t) => {
  const f = fixture(t);
  f.coordinator.worker.connection = () => ({
    endpoint: "http://localhost:3773",
    environmentId: "other",
  });
  await f.coordinator.discover();
  assert.deepEqual(f.mutations, []);
  assert.equal(f.values.get("chat-provider-source").local, false);
});

test("the host gateway uses the configured Tot port and rejects invalid ports", () => {
  assert.equal(chatGatewayUrl(4317), "http://127.0.0.1:4317/chat/mcp");
  assert.equal(chatGatewayUrl("5321"), "http://127.0.0.1:5321/chat/mcp");
  for (const port of [0, -1, 65536, "invalid", 1.5])
    assert.throws(() => chatGatewayUrl(port), /TOT_PORT/);
});
