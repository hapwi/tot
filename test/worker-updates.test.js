import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Store } from '../src/store.js';
import { WorkerStream } from '../src/provider/worker-stream.js';
import { T3ChatCoordinator } from '../src/chat/coordinator.js';
import { PendingInputs } from '../src/pending-input.js';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'tot-worker-updates-')), store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const work = { id: 'owner', project_id: 'project', coordinator_id: 'tot-t3:chat', request: 'Prepare the README locally', prompt: '', status: 'waiting_for_workers', thread_id: 'main', run_id: 'original-tot-run', activity: '[]', created_at: '2026-10-19T00:00:00Z', updated_at: '2026-10-19T00:00:00Z' };
  store.put('work', work); store.set('work-source:owner', { backend: 'tot-t3', sessionId: 'chat', epoch: 'epoch', environmentId: 'tot' });
  store.set('work-worker-environment:owner', 'regular');
  store.set('workers:owner', [{ environmentId: 'regular', threadId: 'worker', runId: 'run1', projectId: 'project', status: 'running' }]);
  store.set('worker-stream-auth', { environmentId: 'regular', expiresAt: Date.now() + 60000 });
  const session = { id: 'chat', epoch: 'epoch', state: 'idle', environmentId: 'tot', threadId: 'main' };
  let status = 'running', runId = 'run1', requestIds = [], lost = false; const calls = [], deliveries = [];
  const questions = [{ id: 'q', question: 'Use the already authorized documentation-only scope?', options: [{ label: 'Yes' }], allowCustomAnswer: false }];
  const worker = { connection: () => ({ environmentId: 'regular' }), catalog: () => ({ projects: [{ id: 'project' }] }), call: async (name, input) => {
    calls.push({ name, input });
    if (name === 't3_thread_read') return { thread: { threadId: 'worker', projectId: 'project', title: 'README', pendingRequestCount: requestIds.length, itemCount: 10 }, recentRuns: [{ runId, status }], items: [] };
    if (name === 't3_pending_request_list') return { requestIds };
    if (name === 't3_pending_request_read') return { requestId: input.requestId, questions };
    if (name === 't3_pending_request_respond') { requestIds = []; return { sequence: 45 }; }
    throw Error(name);
  } };
  const chat = Object.create(T3ChatCoordinator.prototype);
  Object.assign(chat, { store, worker, notify() {}, session: () => session, active: () => true, pending: () => [], dispatch: async (control, events) => {
    deliveries.push({ control, events });
    const id = `worker:${hash(events)}`;
    store.set(`provider-input:${id}`, { id, phase: lost ? 'uncertain' : 'accepted', workId: control.id });
    if (lost) throw Error('Acknowledgement lost');
  } });
  const pending = new PendingInputs(store, worker), stream = new WorkerStream(store, worker, chat, () => {});
  stream.pendingInputs = pending;
  const target = { key: hash(['regular', 'worker']), environmentId: 'regular', threadId: 'worker', projectId: 'project' };
  const receive = async (next, sequence) => { status = next; stream.receive(target, { kind: 'event', sequence, event: { type: 'run.updated', payload: { id: runId, threadId: 'worker', status } } }); await stream.wake(); };
  return { store, chat, stream, worker, pending, deliveries, calls, receive, setRun: value => { runId = value }, question: () => { requestIds = ['question'] }, lose: () => { lost = true } };
}

test('waiting to completed and duplicate events report one terminal run, using separate internal control and durable evidence', async t => {
  const f = fixture(t);
  await f.receive('waiting', 1); assert.equal(f.deliveries.length, 0);
  await f.receive('completed', 2); assert.equal(f.deliveries.length, 1);
  assert.equal(f.deliveries[0].events[0].update.kind, 'completed');
  assert.equal(f.store.get(`work-kind:${f.deliveries[0].control.id}`), 'provider-control');
  assert.equal(f.store.get(`work-source:${f.deliveries[0].control.id}`).assignmentWorkId, 'owner');
  assert.equal(f.chat.work('owner').run_id, 'original-tot-run');
  const control = f.deliveries[0].control;
  Object.assign(f.chat.session(), { activeRunId: 'monitor-run', state: 'running' }); f.chat.synchronized = true;
  f.store.set(`work-source:${control.id}`, { ...f.store.get(`work-source:${control.id}`), runId: 'monitor-run' });
  const authority = { workId: 'owner', sourceWorkId: control.id, coordinatorRunId: 'monitor-run' };
  f.chat.source(authority).assertCurrent();
  const proof = f.store.get(`worker-control:${control.id}`);
  f.store.set(`worker-control:${control.id}`, { ...proof, environmentId: 'unrelated' });
  assert.throws(() => f.chat.source(authority), /ownership transfer/);
  f.store.set(`worker-control:${control.id}`, proof);
  Object.assign(f.chat.session(), { activeRunId: null, state: 'idle' });
  assert.equal(f.store.all('messages').length, 0);
  // A second sequence for the same real terminal state survives in audit but
  // cannot create another coordinator input, including after a process restart.
  f.store.set('worker-wake:duplicate', { key: 'worker-wake:duplicate', environmentId: 'regular', threadId: 'worker', runId: 'run1', workId: 'owner', sequence: 3, status: 'completed', observedAt: new Date().toISOString(), phase: 'pending' });
  const restarted = new WorkerStream(f.store, f.worker, f.chat, () => {});
  await restarted.wake(); assert.equal(f.deliveries.length, 1);
  assert.equal(f.store.get('worker-wake:duplicate').phase, 'coalesced');
  f.store.set('workers:owner', [{ environmentId: 'regular', threadId: 'worker', runId: 'run2', projectId: 'project', status: 'running' }]); f.setRun('run2');
  await f.receive('failed', 4); assert.equal(f.deliveries.length, 2);
  assert.equal(f.deliveries[1].events[0].update.kind, 'failed');
});

async function completedControl(t) {
  const f = fixture(t);
  await f.receive('completed', 1);
  const control = f.deliveries[0].control;
  Object.assign(f.chat.session(), { activeInputId: 'notification', activeRunId: 'monitor-run', state: 'running' });
  f.chat.synchronized = true;
  f.store.set('provider-input:notification', { workId: control.id, assignmentWorkId: 'owner' });
  f.chat.update(control.id, { run_id: 'monitor-run' });
  f.store.set(`work-source:${control.id}`, { ...f.store.get(`work-source:${control.id}`), runId: 'monitor-run' });
  f.store.set('discovery', { projects: [{ id: 'project', title: 'Tot' }] });
  await f.chat.tool('chat', 'tot_outcome', { status: 'completed', evidence: 'Inspected the accepted terminal shipment result.' });
  return { ...f, control };
}

const shipment = { workId: 'owner', projectId: 'project', threadId: 'worker', runId: 'run1', itemId: 'shipment', repository: 'hapwi/tot', commit: 'a'.repeat(40), version: '0.4.0-alpha.1', summary: 'Shipped Tot alpha.', changes: ['Shipped the accepted work.'], checks: ['Verified delivery.'] };

test('completion retains exact work inspection and shipment verification in the assessing control run', async t => {
  const f = await completedControl(t);
  assert.equal(f.chat.work('owner').status, 'completed');
  await assert.rejects(f.chat.tool('chat', 'tot_record_shipment', shipment), /complete terminal release receipt/);
  assert.deepEqual(f.calls.at(-1), { name: 't3_thread_read', input: { threadId: 'worker', itemId: 'shipment', runLimit: 50, maxCharsPerItem: 12000 } });
  assert.equal((await f.chat.tool('chat', 'tot_context', { kind: 'work', workId: 'owner' })).status, 'completed');
  assert.equal(f.store.get('release-events', []).length, 0);
});

test('completion does not grant historical reads, mutations or another control authority', async t => {
  for (const kind of ['missing-assessment', 'other-assessor', 'other-outcome', 'changed-binding', 'stopped', 'stopped-worker', 'other-worker-environment', 'new-run', 'cancelled']) await t.test(kind, async t => {
    const f = await completedControl(t);
    if (kind === 'missing-assessment') f.store.set('assessment-source:owner', null);
    if (kind === 'other-assessor') f.store.set('assessment-source:owner', { ...f.store.get('assessment-source:owner'), workId: 'another-control' });
    if (kind === 'other-outcome') f.store.set('provider-outcome:owner', { ...f.store.get('provider-outcome:owner'), source: {} });
    if (kind === 'changed-binding') f.store.set(`work-source:${f.control.id}`, { ...f.store.get(`work-source:${f.control.id}`), messageId: 'different' });
    if (kind === 'stopped') f.store.set('stop:owner', true);
    if (kind === 'stopped-worker') f.store.set('stopped-run:run1', true);
    if (kind === 'other-worker-environment') f.store.set(`worker-control:${f.control.id}`, { ...f.store.get(`worker-control:${f.control.id}`), environmentId: 'other' });
    if (kind === 'new-run') f.chat.session().activeRunId = 'new-run';
    if (kind === 'cancelled') f.chat.update('owner', { status: 'cancelled' });
    await assert.rejects(f.chat.tool('chat', 'tot_context', { kind: 'work', workId: 'owner' }), /ownership transfer|exact active/);
    await assert.rejects(f.chat.tool('chat', 'tot_record_shipment', shipment), /ownership transfer|exact active/);
  });
  const f = await completedControl(t);
  for (const [name, args] of [['tot_progress', {}], ['tot_route', {}], ['tot_outcome', { status: 'failed', evidence: 'Changed' }], ['tot_context', { kind: 'work', workId: 'unrelated' }], ['tot_record_shipment', { ...shipment, workId: 'unrelated' }]]) {
    await assert.rejects(f.chat.tool('chat', name, args), /ownership transfer/);
  }
});

test('pending questions carry the actual native request and schema; routine answers and direct user answers use one native response', async t => {
  const f = fixture(t); f.question();
  await f.receive('waiting', 1);
  const update = f.deliveries[0].events[0].update;
  assert.equal(update.kind, 'question'); assert.match(update.questions[0].questions[0].question, /documentation-only/);
  const [question] = f.pending.view();
  await f.pending.respond({ key: question.key, schemaHash: question.schemaHash, answers: { q: 'Yes' } });
  await f.pending.respond({ key: question.key, schemaHash: question.schemaHash, answers: { q: 'Yes' } });
  assert.equal(f.calls.filter(call => call.name === 't3_pending_request_respond').length, 1);
  await f.receive('completed', 2); assert.equal(f.deliveries.length, 2);
});

test('uncertain wake acceptance is retained across recovery without redispatch', async t => {
  const f = fixture(t); f.lose(); await f.receive('completed', 1);
  const row = f.store.db.prepare("SELECT value FROM settings WHERE key LIKE 'worker-wake:%'").get();
  assert.equal(JSON.parse(row.value).phase, 'uncertain');
  await new WorkerStream(f.store, f.worker, f.chat, () => {}).wake();
  assert.equal(f.deliveries.length, 1);
});
