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
  Object.assign(chat, { store, worker, notify() {}, session: () => session, active: () => true, pending: () => [], canRetryReport: async () => true, dispatch: async (control, events) => {
    deliveries.push({ control, events });
    const id = `worker:${hash(events)}`;
    store.set(`provider-input:${id}`, { id, phase: lost ? 'uncertain' : 'accepted', workId: control.id });
    if (lost) throw Error('Acknowledgement lost');
  } });
  const pending = new PendingInputs(store, worker), stream = new WorkerStream(store, worker, chat, () => {});
  stream.pendingInputs = pending;
  const target = { key: hash(['regular', 'worker']), environmentId: 'regular', threadId: 'worker', projectId: 'project' };
  const receive = async (next, sequence) => { status = next; stream.receive(target, { kind: 'event', sequence, event: { type: 'run.updated', payload: { id: runId, threadId: 'worker', status } } }); await stream.wake(); };
  return { directory, store, chat, stream, worker, pending, deliveries, calls, receive, setRun: value => { runId = value }, question: () => { requestIds = ['question'] }, lose: () => { lost = true } };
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

test('a report is delivered only after its complete visible output is persisted, even with a newer user input', async t => {
  const f = await completedControl(t);
  const prepared = await f.chat.tool('chat', 'tot_task_update', { kind: 'result', status: 'completed', summary: 'The local README change is ready. No release was shipped.' });
  assert.equal(prepared.text, 'Tot · Prepare the README locally · result · completed\nThe local README change is ready. No release was shipped.');
  const reportKey = f.deliveries[0].events[0].reportKey;
  assert.equal(f.store.get(reportKey).phase, 'prepared');
  f.chat.receiveMessage({ id: 'partial', threadId: 'main', runId: 'monitor-run', role: 'assistant', text: prepared.text, streaming: true, createdAt: new Date().toISOString() });
  assert.equal(f.store.get(reportKey).phase, 'prepared');
  f.store.put('work', { ...f.chat.work(f.control.id), id: 'new-message', request: 'Now discuss Hapstack', created_at: '2099-01-01' });
  f.chat.receiveMessage({ id: 'visible', threadId: 'main', runId: 'monitor-run', role: 'assistant', text: prepared.text, streaming: false, createdAt: new Date().toISOString() });
  assert.equal(f.store.get(reportKey).phase, 'delivered');
  assert.equal(f.store.get(reportKey).messageId, 'tot-chat-message:tot:visible');
  assert.equal(f.store.all('messages', 'id=?', 'tot-chat-message:tot:visible')[0].text, prepared.text);
});

test('accepted notifications without visible reports survive restart and retry only after known terminal input', async t => {
  const f = fixture(t);
  await f.receive('completed', 1);
  const event = f.deliveries[0].events[0], inputId = `worker:${hash([event])}`;
  const restarted = new WorkerStream(f.store, f.worker, f.chat, () => {});
  await restarted.wake(); assert.equal(f.deliveries.length, 1);
  f.store.set(`provider-input:${inputId}`, { ...f.store.get(`provider-input:${inputId}`), phase: 'terminal', status: 'completed' });
  await restarted.wake();
  assert.equal(f.deliveries.length, 2);
  assert.equal(f.deliveries[1].events[0].reportKey, event.reportKey);
  assert.equal(f.deliveries[1].events[0].deliveryAttempt, 1);
  assert.equal(f.store.get(event.reportKey).phase, 'pending');
});

test('restart reconciles persisted visible output before retrying a report with a lost delivery acknowledgement', async t => {
  const f = await completedControl(t);
  const prepared = await f.chat.tool('chat', 'tot_task_update', { kind: 'result', status: 'completed', summary: 'The inspected local result is ready.' });
  const reportKey = f.deliveries[0].events[0].reportKey;
  f.store.put('messages', { id: 'saved-output', project_id: 'project', role: 'assistant', text: prepared.text, work_id: f.control.id, created_at: new Date().toISOString() });
  f.store.set('message-source:saved-output', { sessionId: 'chat', runId: 'monitor-run', streaming: false });
  const reopened = new Store(f.directory);
  t.after(() => reopened.close());
  const chat = Object.assign(Object.create(T3ChatCoordinator.prototype), f.chat, { store: reopened });
  await new WorkerStream(reopened, f.worker, chat, () => {}).wake();
  assert.equal(reopened.get(reportKey).phase, 'delivered');
  assert.equal(reopened.get(reportKey).messageId, 'saved-output');
  assert.equal(f.deliveries.length, 1);
});

test('retrying a pending completed report grants delivery only and preserves stop and mutation guards', async t => {
  const f = await completedControl(t);
  const prepared = await f.chat.tool('chat', 'tot_task_update', { kind: 'result', status: 'completed', summary: 'Ready for review. No activation.' });
  const event = f.deliveries[0].events[0], inputId = `worker:${hash([event])}`;
  f.store.set(`provider-input:${inputId}`, { ...f.store.get(`provider-input:${inputId}`), phase: 'terminal', status: 'completed' });
  Object.assign(f.chat.session(), { activeRunId: null, activeInputId: null, state: 'idle' });
  await new WorkerStream(f.store, f.worker, f.chat, () => {}).wake();
  const retry = f.deliveries[1], nextInputId = `worker:${hash(retry.events)}`;
  assert.equal(retry.events[0].reportOnly, true);
  f.chat.update(retry.control.id, { run_id: 'retry-run' });
  f.store.set(`work-source:${retry.control.id}`, { ...f.store.get(`work-source:${retry.control.id}`), runId: 'retry-run' });
  Object.assign(f.chat.session(), { activeRunId: 'retry-run', activeInputId: nextInputId, state: 'running' });
  assert.equal((await f.chat.tool('chat', 'tot_task_update', {})).text, prepared.text);
  for (const [name, args] of [['tot_outcome', { status: 'failed', evidence: 'Change history' }], ['tot_route', {}], ['tot_progress', {}], ['tot_context', { kind: 'work', workId: 'owner' }]]) {
    await assert.rejects(f.chat.tool('chat', name, args), /delivery only/);
  }
  f.store.set('stopped-run:run1', true);
  await assert.rejects(f.chat.tool('chat', 'tot_task_update', {}), /exact accepted worker/);
  assert.equal(f.store.get(event.reportKey).phase, 'prepared');
});

test('a pending native question outlives an assessed completed owner and cannot be silently dismissed', async t => {
  const f = fixture(t); f.question();
  f.chat.update('owner', { status: 'completed' });
  f.store.set('provider-outcome:owner', { status: 'completed' });
  await f.pending.refresh(); await f.stream.wake();
  assert.equal(f.deliveries[0].events[0].update.kind, 'question');
  const control = f.deliveries[0].control, inputId = `worker:${hash(f.deliveries[0].events)}`;
  f.chat.update(control.id, { run_id: 'question-run' });
  f.store.set(`work-source:${control.id}`, { ...f.store.get(`work-source:${control.id}`), runId: 'question-run' });
  f.chat.synchronized = true;
  Object.assign(f.chat.session(), { activeRunId: 'question-run', activeInputId: inputId, state: 'running' });
  await assert.rejects(f.chat.tool('chat', 'tot_task_update', { kind: 'no-change' }), /must remain pending/);
  const prepared = await f.chat.tool('chat', 'tot_task_update', { kind: 'input', status: 'needs-input', summary: 'Use the already authorized documentation-only scope?' });
  assert.equal(prepared.text, 'project · Prepare the README locally · input · needs-input\nUse the already authorized documentation-only scope?');
});

test('canonical terminal projection recovers a delayed visible reply before dispatching another report', async t => {
  const f = await completedControl(t);
  const prepared = await f.chat.tool('chat', 'tot_task_update', { kind: 'result', status: 'completed', summary: 'The exact result is ready.' });
  const event = f.deliveries[0].events[0], inputId = `worker:${hash([event])}`;
  f.store.set(`provider-input:${inputId}`, { ...f.store.get(`provider-input:${inputId}`), sessionId: 'chat', runId: 'monitor-run', messageId: 'event-message', phase: 'terminal', status: 'completed' });
  Object.assign(f.chat.session(), { activeRunId: null, activeInputId: null, state: 'idle' });
  f.chat.canRetryReport = T3ChatCoordinator.prototype.canRetryReport;
  f.chat.rpc = { request: async () => ({ thread: { id: 'main' }, runs: [{ id: 'monitor-run', userMessageId: 'event-message', status: 'completed' }], messages: [{ id: 'delayed', threadId: 'main', runId: 'monitor-run', role: 'assistant', text: prepared.text, streaming: false, createdAt: new Date().toISOString() }] }) };
  await new WorkerStream(f.store, f.worker, f.chat, () => {}).wake();
  assert.equal(f.store.get(event.reportKey).messageId, 'tot-chat-message:tot:delayed');
  assert.equal(f.deliveries.length, 1);
});

test('a new accepted input during preparation keeps its active identity and prevents a competing send', async t => {
  const f = fixture(t); f.chat.synchronized = true;
  f.chat.refreshInstructions = async () => Object.assign(f.chat.session(), { state: 'running', activeInputId: 'new-user-input', activeRunId: 'new-user-run' });
  let sent = 0;
  f.chat.command = async () => { sent++; return { sequence: 1 }; };
  await assert.rejects(f.chat.send(f.chat.session(), f.chat.work('owner')), error => error.nonAccepted === true && /became busy/.test(error.message));
  assert.equal(f.chat.session().activeInputId, 'new-user-input');
  assert.equal(f.chat.session().activeRunId, 'new-user-run');
  assert.equal(sent, 0);
  assert.equal(f.store.get('provider-input:owner'), null);
});
