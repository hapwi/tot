import test from 'node:test';
import assert from 'node:assert/strict';
import { PendingInputs, validateAnswers } from '../src/pending-input.ts';
import { buildAnswers, resolveAnswer, selectOption } from '../web/src/lib/pending-input.ts';

const questions = [
  { id: 'choice id', header: 'Choice', question: 'Which approach?', options: [{ label: 'One', value: ' one ' }, { label: 'Two' }], allowCustomAnswer: false },
  { id: 'many', header: 'More', question: 'Which parts?', options: [{ label: 'A', value: ' A ' }, { label: 'B' }], multiSelect: true, allowCustomAnswer: false },
  { id: 'text', header: 'Text', question: 'Details?', options: [], initialAnswer: '  exact initial\n', allowCustomAnswer: true },
];
const answers = { 'choice id': ' one ', many: [' A ', 'B'], text: '  exact initial\n' };
function fixture() {
  const values = new Map([['connection', { environmentId: 'env', credentialId: 'credential' }], ['discovery', { projects: [{ id: 'project', title: 'Tot' }] }], ['work-worker-environment:work', 'env'], ['workers:work', [{ environmentId: 'env', threadId: 'worker', projectId: 'project', title: 'Existing work', status: 'completed' }]]]);
  const tables = { work: [{ id: 'work', credential_id: 'credential', coordinator_id: 'coordinator', status: 'completed' }], coordinators: [{ id: 'coordinator', thread_id: 'conversation', project_id: 'project' }], messages: [] };
  const store = { get: (k: string        , fallback = null) => structuredClone(values.has(k) ? values.get(k) : fallback), set: (k: string        , v) => values.set(k, structuredClone(v)), all: (table: string|number)                => tables[table] };
  let open = ['request']; let schema = structuredClone(questions); let failed: string|null|undefined                        = null; let readFailed = false; let listFailed = false; let beforeRespond; const calls = [];
  const t3 = { connection: () => store.get('connection'), catalog: () => store.get('discovery'), call: async (name: string|undefined                  , input) => {
    calls.push({ name, input });
    if (name === 't3_thread_read') return { thread: { projectId: 'project', title: 'Existing work', status: 'running' } };
    if (name === 't3_pending_request_list') { if (listFailed) throw Error('Offline'); return { requestIds: input.threadId === 'worker' ? [...open] : [] }; }
    if (name === 't3_pending_request_read') { if (readFailed) throw Error('Unreadable'); return { requestId: input.requestId, questions: schema }; }
    if (name === 't3_pending_request_respond') { if (beforeRespond) await beforeRespond(); if (failed) throw Error(failed); assert.deepEqual(structuredClone(input.answers), answers); open = []; return { sequence: 42 }; }
    throw Error(name);
  } };
  const pending = new PendingInputs(store, t3);
  return { store, pending, calls, setOpen: (value: string[])           => { open = value }, setSchema: (value: ({ id: string; header: string; question: string; options: ({ label: string; value: string; }|{ label: string; value?: undefined; })[]; allowCustomAnswer: boolean; multiSelect?: undefined; initialAnswer?: undefined; }|{ id: string; header: string; question: string; options: ({ label: string; value: string; }|{ label: string; value?: undefined; })[]; multiSelect: boolean; allowCustomAnswer: boolean; initialAnswer?: undefined; }|{ id: string; header: string; question: string; options: never[]; initialAnswer: string; allowCustomAnswer: boolean; multiSelect?: undefined; })[])                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   => { schema = value }, setFailure: (value) => { failed = value }, failRead: (value: boolean)          => { readFailed = value }, failList: (value: boolean)          => { listFailed = value }, setBeforeRespond: (value) => { beforeRespond = value } };
}
test('T3 answer semantics preserve provider identities, custom initial whitespace, required and multiple selections', () => {
  assert.equal(resolveAnswer(questions[0], {}), null);
  let draft = selectOption(questions[1], {}, ' A '); draft = selectOption(questions[1], draft, 'B');
  assert.deepEqual(draft.selectedOptionValues, [' A ', 'B']);
  assert.deepEqual(structuredClone(buildAnswers(questions, { 'choice id': { selectedOptionValues: [' one '] }, many: draft, text: { customAnswer: answers.text } })), answers);
  assert.equal(resolveAnswer({ ...questions[2], initialAnswer: undefined }, { customAnswer: '  typed  ' }), 'typed');
  assert.equal(resolveAnswer(questions[2], { customAnswer: answers.text }), answers.text);
  assert.deepEqual(Object.keys(validateAnswers([{ ...questions[0], required: false }], {})), []);
  for (const invalid of [{ ...answers, 'choice id': 'one' }, { ...answers, many: ['unknown'] }, { ...answers, extra: 'injected' }, { ...answers, many: ['B', 'B'] }]) assert.throws(() => validateAnswers(questions, invalid));
});
test('allowed choices and explanations use a native string without changing selected identities', () => {
  const question = { ...questions[1], allowCustomAnswer: true };
  const draft = { combineWithSelection: true, customAnswer: '  Keep both for keyboard access.  ', selectedOptionValues: [' A '] };
  const both = selectOption(question, draft, 'B');
  assert.equal(both.customAnswer, draft.customAnswer);
  assert.deepEqual(both.selectedOptionValues, [' A ', 'B']);
  const answer = ' A \nB\n\nKeep both for keyboard access.';
  assert.equal(resolveAnswer(question, both), answer);
  assert.equal(validateAnswers([question], { many: answer }).many, answer);
  assert.deepEqual(resolveAnswer({ ...question, allowCustomAnswer: false }, both), [' A ', 'B']);
  assert.equal(resolveAnswer(question, { ...both, combineWithSelection: false }), 'Keep both for keyboard access.');
  assert.equal(resolveAnswer(question, { ...both, customAnswer: '' }).length, 2);
});
test('tracked running/terminal message-mode questions surface, respond exactly, persist acknowledgement and deduplicate', async () => {
  const f = fixture(); await f.pending.refresh(); const [request] = f.pending.view();
  assert.equal(request.threadId, 'worker'); assert.equal(request.status, 'pending');
  const input = { key: request.key, schemaHash: request.schemaHash, answers };
  assert.deepEqual(await f.pending.respond(input), { status: 'answered', sequence: 42 });
  assert.deepEqual(await f.pending.respond(input), { status: 'answered', sequence: 42 });
  assert.equal(f.calls.filter(c => c.name === 't3_pending_request_respond').length, 1);
  assert.equal(f.pending.view().length, 0);
  assert.equal(f.store.get(`pending-input-attempt:${request.key}`).status, 'answered');
  await assert.rejects(f.pending.respond({ ...input, answers: { ...answers, text: 'changed' } }));
});
test('resolved elsewhere, schema changes, wrong scope and forged keys never forward answers', async () => {
  const f = fixture(); await f.pending.refresh(); const [request] = f.pending.view(); const input = { key: request.key, schemaHash: request.schemaHash, answers };
  f.setSchema([{ ...questions[0], question: 'Changed' }]); await assert.rejects(f.pending.respond(input), /changed/);
  f.setOpen([]); assert.deepEqual(await f.pending.respond({ ...input, schemaHash: f.pending.view()[0].schemaHash }), { status: 'resolved' });
  await assert.rejects(f.pending.respond({ ...input, key: 'forged' }));
  f.store.set('connection', { environmentId: 'other', credentialId: 'other' }); await assert.rejects(f.pending.respond(input), /assignment/);
  assert.equal(f.pending.view().length, 0); assert.equal(f.calls.filter(c => c.name === 't3_pending_request_respond').length, 0);
});
test('a failed question list does not invent a card for every tracked thread', async () => {
  const f = fixture();
  f.failList(true);
  await f.pending.refresh();
  assert.equal(f.pending.view().length, 0);
});
test('read/list failures retain unverified questions; failed answer and retry preserve exact payload', async () => {
  const f = fixture(); await f.pending.refresh(); const [request] = f.pending.view();
  f.failRead(true); await f.pending.refresh(); assert.equal(f.pending.view()[0].questions.length, 3); assert.equal(f.pending.view()[0].status, 'unverified');
  f.failRead(false); f.failList(true); await f.pending.refresh(); assert.equal(f.pending.view()[0].status, 'unverified'); f.failList(false);
  const input = { key: request.key, schemaHash: request.schemaHash, answers };
  f.setFailure('Interrupted'); await assert.rejects(f.pending.respond(input), /Interrupted/);
  assert.equal(f.store.get(`pending-input-attempt:${request.key}`).status, 'unconfirmed');
  f.setFailure(null); await assert.rejects(f.pending.respond(input), /earlier answer is not confirmed/);
  assert.equal(f.calls.filter(call => call.name === 't3_pending_request_respond').length, 1);
  f.setOpen([]); assert.equal((await f.pending.respond(input)).status, 'resolved');
});
test('concurrent retries send once and reject different answers while acknowledgement is pending', async () => {
  const f = fixture(); await f.pending.refresh(); const [request] = f.pending.view(); const input = { key: request.key, schemaHash: request.schemaHash, answers };
  let release; f.setBeforeRespond(() => new Promise(resolve => { release = resolve }));
  const first = f.pending.respond(input); const retry = f.pending.respond(input);
  assert.strictEqual(first, retry);
  assert.throws(() => f.pending.respond({ ...input, answers: { ...answers, text: 'different' } }), /earlier answer/);
  while (!release) await new Promise(resolve => setImmediate(resolve)); release();
  await first; assert.equal(f.calls.filter(c => c.name === 't3_pending_request_respond').length, 1);
});
test('connection changes during verification and project mismatches cannot forward a stale answer', async () => {
  for (const mode of ['connection', 'project']) {
    const f = fixture(); await f.pending.refresh(); const [request] = f.pending.view();
    const call = f.pending.t3.call;
    f.pending.t3.call = async (name: string        , input) => {
      const result = await call(name, input);
      if (name === 't3_thread_read') {
        if (mode === 'connection') f.store.set('connection', { environmentId: 'other', credentialId: 'other' });
        else result.thread.projectId = 'unrelated';
      }
      return result;
    };
    await assert.rejects(f.pending.respond({ key: request.key, schemaHash: request.schemaHash, answers }));
    assert.equal(f.calls.filter(c => c.name === 't3_pending_request_respond').length, 0);
  }
});
