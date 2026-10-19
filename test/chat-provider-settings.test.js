import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { T3ChatCoordinator } from '../src/chat/coordinator.js';

function fixture(state = 'idle') {
  const instances = {
    cursor: { driver: 'cursor', enabled: true, config: { binaryPath: 'cursor-agent', customModels: [{ id: 'custom' }] } },
    grok: { driver: 'grok', enabled: true },
  };
  const values = new Map(), mutations = [];
  const coordinator = Object.create(T3ChatCoordinator.prototype);
  const config = { providers: Object.entries(instances).map(([instanceId, instance]) => ({ instanceId, driver: instance.driver })), settings: { providerInstances: {} } };
  Object.assign(coordinator, {
    session: () => ({ state }), blockingPending: () => [], notify() {},
    store: { get: key => values.get(key), set: (key, value) => values.set(key, value) },
    stream: { view: () => ({ authenticated: true }), providerConfig: async () => ({ environment: { environmentId: 't3' }, settings: { providerInstances: instances } }) },
    rpc: { config: async () => config, runtime: () => ({ environmentId: 'tot' }), request: async (method, input) => {
      assert.equal(method, 'server.updateSettings');
      mutations.push(input.providerInstanceMutation);
      config.settings.providerInstances[input.providerInstanceMutation.instanceId] = input.providerInstanceMutation.instance;
    } },
  });
  return { coordinator, instances, values, mutations };
}

test('catalog inherits exact T3 instances and custom models through native settings without repeated writes', async () => {
  const f = fixture();
  await f.coordinator.discover();
  assert.equal(f.mutations.length, 2);
  assert.deepEqual(f.mutations[0].instance, f.instances.cursor);
  assert.deepEqual(f.mutations[1].instance, f.instances.grok);
  await f.coordinator.discover();
  assert.equal(f.mutations.length, 2);
  assert.equal(f.values.get('chat-provider-source').environmentId, 't3');
});

test('provider changes wait for idle and do not transfer redacted credentials', async () => {
  const busy = fixture('running');
  await busy.coordinator.discover();
  assert.deepEqual(busy.mutations, []);
  const f = fixture();
  f.instances.grok.environment = [{ name: 'KEY', value: '', valueRedacted: true }];
  await f.coordinator.discover();
  assert.deepEqual(f.mutations.map(m => m.instanceId), ['cursor']);
  assert.deepEqual(f.values.get('chat-provider-source').unavailable, ['grok']);
});

test('worker settings connection failure preserves the native chat catalog and reports the source error', async () => {
  const f = fixture();
  f.coordinator.stream.providerConfig = async () => { throw new Error('T3 is offline'); };
  const catalog = await f.coordinator.discover();
  assert.equal(catalog.providers.length, 2);
  assert.match(catalog.sourceError, /T3 is offline/);
  assert.deepEqual(f.mutations, []);
});

test('native provider-account sharing requires the connected source environment identity on this host', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tot-provider-binding-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, 'secrets'));
  writeFileSync(join(directory, 'environment-id'), 't3\n');
  const f = fixture();
  f.coordinator.stream.providerConfig = async () => ({ environment: { environmentId: 't3' }, keybindingsConfigPath: join(directory, 'keybindings.json'), settings: { providerInstances: f.instances } });
  await f.coordinator.discover();
  assert.equal(f.values.get('chat-provider-source').credentialsDirectory, realpathSync(join(directory, 'secrets')));
  writeFileSync(join(directory, 'environment-id'), 'another-environment\n');
  await f.coordinator.discover();
  assert.equal(f.values.get('chat-provider-source').credentialsDirectory, null);
});
