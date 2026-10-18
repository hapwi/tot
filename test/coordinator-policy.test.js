import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Store } from '../src/store.js';
import { Engine, WORKSPACE_ID } from '../src/engine.js';

const role = readFileSync(new URL('../src/coordinator.md', import.meta.url), 'utf8');
const reminder = role.split('\n## Operating details\n')[0];
const project = { id: 'project-a', title: 'Project A', workspaceRoot: '/projects/a' };
const discovery = { projects: [project], providers: [], runtimeMode: 'approval-required' };
const coordinator = { id: 'coordinator', selection: '{"providerId":"directgrok","modelId":"grok-model"}' };
function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'tot-policy-'));
  const store = new Store(directory), calls = [];
  const t3 = { connection: () => ({ environmentId: 'fixture' }), async call(name, args) { calls.push({ name, args }); return { runId: 'update-run', messageId: 'update-message', status: 'running' }; } };
  const engine = new Engine(store, t3, () => {}, { memoryOrigin: 'http://127.0.0.1:4317' });
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { store, calls, engine };
}
function assertBoundaries(prompt) {
  assert.match(prompt, /status questions directly from fresh evidence; do not start an agent/);
  assert.match(prompt, /steer the existing owner with `steer` or `auto`, never interrupt or restart/);
  assert.match(prompt, /Protect busy owners of independent work and user-stopped runs/);
  assert.match(prompt, /Only explicit Stop, Pause or Restart/);
  assert.match(prompt, /Use extra agents only when the user explicitly requests them/);
  assert.match(prompt, /require an explicit request for a new, separate or top-level conversation/);
  assert.match(prompt, /Naming a provider authorizes delegation to that provider, not a new ordinary thread/);
  assert.match(prompt, /exact provider instance, model and options through `orchestrator_capabilities`/);
  assert.match(prompt, /matching model name on another provider is not a substitute/);
  assert.match(prompt, /Direct project edits here require the user's explicit request/);
  assert.match(prompt, /report that exact gap instead of inventing permission/);
  assert.match(prompt, /worker's terminal turn or handoff is not delivery/);
  assert.match(prompt, /smallest necessary checks/);
  assert.match(prompt, /Shipments require a server-verified release receipt/);
  assert.doesNotMatch(prompt, /standing authorization to create|outcome.*authority for.*thread|Hapstack.*override.*routing section/);
}
function assertReceipts(prompt) {
  for (const endpoint of ['/api/work/reference', '/api/releases/receipt']) assert.equal(prompt.split(endpoint).length - 1, 1);
  for (const field of ['workId', 'coordinatorRunId', 'itemId', 'threadId', 'runId', 'projectId', 'repository', 'commit', 'version', 'summary', 'changes:string[]', 'checks:string[]']) assert.ok(prompt.includes(field), field);
  assert.match(prompt, /Origin: http:\/\/127\.0\.0\.1:4317, x-tot-request: 1/);
  assert.match(prompt, /stage: 'release'/);
  assert.match(prompt, /Registration must succeed before promising monitoring; report failures and retain ownership/);
  assert.match(prompt, /Never submit an active run as its own terminal receipt/);
}
test('bootstrap and continuation carry the same routing boundaries, without full-role repetition', t => {
  const f = fixture(t);
  const first = f.engine.preparePrompt('first', { id: WORKSPACE_ID }, 'What is running?', discovery, coordinator);
  assertBoundaries(first.prompt); assertReceipts(first.prompt);
  f.store.set('coordinator-context:coordinator', first.snapshot);
  const request = 'Use direct Grok, not another provider with a Grok model. Do not use Claude or any additional agents.';
  const next = f.engine.preparePrompt('next', { id: WORKSPACE_ID }, request, discovery, coordinator);
  assertBoundaries(next.prompt); assertReceipts(next.prompt);
  assert.ok(next.prompt.includes(request)); assert.match(next.prompt, /Current assignment ID: next\n/);
  assert.ok(next.prompt.startsWith(reminder));
  assert.ok(reminder.length < role.length / 2);
  assert.doesNotMatch(next.prompt, /## Operating details|Response preferences:|"recentConversation":/);
  assert.match(next.prompt, /History: .*\/api\/memory .*read-only/);
  assert.match(next.prompt, /Workflow pin for engineering only: Hapstack 0\.4\.4/);
  assert.match(next.prompt, /exact commit ce01cf03969010568112de944fb31d00da20246d/);
  assert.equal(f.calls.length, 0, 'prompt composition performs no agent/tool dispatch');
});
test('preference refresh preserves custom exclusions and never reinjects the full history', t => {
  const f = fixture(t);
  const first = f.engine.preparePrompt('first', project, 'Inspect.', discovery, coordinator);
  f.store.set('coordinator-context:coordinator', first.snapshot);
  f.store.set('preferences', { hapstack: false, customInstructions: 'Use Codex only. No Claude or additional agents.' });
  const refresh = f.engine.preparePrompt('refresh', project, 'Continue.', discovery, coordinator);
  assert.notEqual(refresh.snapshot.policy, first.snapshot.policy);
  assert.match(refresh.prompt, /## Operating details/);
  assert.doesNotMatch(refresh.prompt, /"recentConversation":/);
  f.store.set('coordinator-context:coordinator', refresh.snapshot);
  const next = f.engine.preparePrompt('next', project, 'Continue.', discovery, coordinator);
  assert.match(next.prompt, /Use Codex only\. No Claude or additional agents\./);
  assert.match(next.prompt, /Hapstack is disabled\./);
  assert.doesNotMatch(next.prompt, /## Operating details/);
});
test('history and project memory remain scoped and requests retain separate assessment identities', t => {
  const f = fixture(t);
  for (const [id, projectId, text] of [['own', project.id, 'Project A fact'], ['other', 'project-b', 'Other private history']]) {
    f.store.put('messages', { id, project_id: projectId, role: 'user', text, created_at: '2026-10-18T00:00:00Z' });
    f.store.put('knowledge', { project_id: projectId, text, updated_at: '2026-10-18T00:00:00Z' });
  }
  const prompt = f.engine.preparePrompt('request-a', project, 'Check A.', discovery, coordinator).prompt;
  assert.match(prompt, /Project A fact/); assert.doesNotMatch(prompt, /Other private history/);
  assert.match(prompt, /Current assignment ID: request-a/);
  assert.match(prompt, /each request's original work ID and finish criteria distinct/);
  assert.match(prompt, /<tot-outcome work-id="EXACT_ID"/);
});
test('lifecycle wake-up restores the same capsule and one receipt schema, then deduplicates', async t => {
  const f = fixture(t);
  const work = { id: 'work-a', project_id: project.id, coordinator_id: 'coordinator', request: 'Deliver A.', prompt: '', thread_id: 'coordinator-thread', run_id: 'request-run', status: 'waiting_for_workers', created_at: '2026-10-18T00:00:00Z', updated_at: '2026-10-18T00:00:00Z' };
  f.store.put('work', work);
  const workers = [{ threadId: 'owner', runId: 'owner-run', status: 'waiting' }];
  await f.engine.publishWorkerUpdate(work, workers);
  const sent = f.calls[0]; assert.equal(sent.name, 't3_thread_send'); assert.equal(sent.args.mode, 'queue');
  assertBoundaries(sent.args.message); assertReceipts(sent.args.message);
  assert.match(sent.args.message, /waiting status alone does not mean approval/);
  assert.match(sent.args.message, /Do not launch or restart work/);
  assert.equal(await f.engine.publishWorkerUpdate(work, workers), null);
  assert.equal(f.calls.length, 1);
  assert.equal(f.engine.policy().hash, createHash('sha256').update(role).digest('hex'));
  assert.equal(f.engine.policy().reminderHash, createHash('sha256').update(reminder).digest('hex'));
});
