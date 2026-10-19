import { homedir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Connections } from '../src/connections.js';
import { ManagedRuntime } from '../src/managed-runtime.js';
import { RuntimeTransition, validateSelection } from '../src/runtime-transition.js';
import { Engine } from '../src/engine.js';

process.umask(0o077);
const command = process.argv[2];
if (!['install', 'status', 'observe', 'catalog', 'select', 'prepare', 'continue', 'cancel', 'activation-status'].includes(command)) throw new Error('Usage: npm run runtime -- install|status|observe|catalog|select JSON|prepare [managed|worker]|continue|cancel|activation-status');
const directory = process.env.TOT_DATA_DIR ?? join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local/share'), 'tot');
const store = new Store(directory);
try {
  const roles = new Connections(store);
  const runtime = new ManagedRuntime(store, directory);
  const engine = new Engine(store, roles.worker, () => {}, { memoryOrigin: `http://127.0.0.1:${process.env.TOT_PORT ?? 4317}` });
  engine.stopped = true;
  const transition = new RuntimeTransition(store, roles, engine, runtime);
  let result;
  if (command === 'install') result = await runtime.install();
  if (command === 'observe') result = await runtime.observe();
  if (command === 'status') result = roles.view();
  if (command === 'catalog') {
    const role = process.argv[3] ?? 'managed';
    if (!['worker', 'managed'].includes(role)) throw new Error('Choose the worker or managed catalog.');
    result = await roles[role].discover();
  }
  if (command === 'select') {
    if (store.get('runtime-migration') && !['active', 'rolled-back'].includes(store.get('runtime-migration').phase)) throw new Error('Finish or cancel the existing handoff before changing selection.');
    await roles.managed.discover();
    const selected = validateSelection(roles.managed, JSON.parse(process.argv[3] ?? '{}'));
    store.set(roles.managed.selectionKey, selected); result = selected;
  }
  if (command === 'prepare') result = await transition.prepare(process.argv[3] ?? 'managed');
  if (command === 'continue') result = await transition.advance();
  if (command === 'cancel') result = transition.cancel();
  if (command === 'activation-status') {
    const sources = [];
    for (const coordinator of store.all('coordinators')) {
      if (!coordinator.thread_id || !store.get(`coordinator-environment:${coordinator.id}`) || store.get(`runtime-retired:${coordinator.id}`)) continue;
      const client = roles.forCoordinator(coordinator.thread_id);
      const data = await client.call('t3_thread_read', { threadId: coordinator.thread_id, limit: 1, runLimit: 1, maxCharsPerItem: 1 });
      sources.push({ environmentId: client.connection().environmentId, coordinatorId: coordinator.id, thread: data.thread, recentRuns: data.recentRuns });
    }
    const settings = store.db.prepare("SELECT key,value FROM settings WHERE key LIKE 'stop:%' OR key LIKE 'project-route:%'").all().map(row => ({ key: row.key, value: JSON.parse(row.value) }));
    result = { roles: roles.view(), sources, pendingStops: settings.filter(row => row.key.startsWith('stop:') && row.value && !row.value.completed).map(row => row.key), uncertainRoutes: settings.filter(row => row.key.startsWith('project-route:') && ['dispatching', 'uncertain'].includes(row.value?.phase)).map(row => row.key) };
  }
  if (result?.handoff) result = { ...result, handoff: { phase: result.handoff.phase, threadId: result.handoff.threadId, runId: result.handoff.runId, messageId: result.handoff.messageId, clientRequestId: result.handoff.clientRequestId } };
  console.log(JSON.stringify(result, null, 2));
} finally { store.close(); }
