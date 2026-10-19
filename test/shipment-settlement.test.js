import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { ShipmentSettlement } from '../src/shipment-settlement.js';

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'tot-settlement-')), store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  store.put('work', { id: 'owner', project_id: 'project', coordinator_id: 'c', request: 'Ship', prompt: '', status: 'completed', activity: '[]', created_at: 'today', updated_at: 'today' });
  store.set('work-worker-environment:owner', 'env');
  store.set('workers:owner', [{ environmentId: 'env', threadId: 'worker', runId: 'shipped-run', projectId: 'project', status: 'completed' }]);
  const release = { id: 'release', workId: 'owner', projectId: 'project', status: 'shipped', commit: 'a'.repeat(40), version: '0.5.1' };
  store.set('release-events', [release]);
  store.set('release-source:release', { environmentId: 'env', threadId: 'worker', runId: 'shipped-run', itemId: 'result', verification: 'github_default_branch_and_package_version' });
  const thread = { threadId: 'worker', projectId: 'project', activeRunId: null, latestRunId: 'shipped-run', pendingRequestCount: 0, settled: false, settledAt: null };
  let pending = [], queue = [], lose = false, settlements = 0;
  const t3 = { connection: () => ({ environmentId: 'env' }), call: async name => {
    if (name === 't3_thread_read') return { thread: { ...thread }, recentRuns: [{ runId: 'shipped-run', status: 'completed' }], items: [{ itemId: 'result', runId: 'shipped-run', sourceThreadId: 'worker', visibility: 'local', createdBy: 'agent', type: 'assistant_message', text: `Shipped 0.5.1 ${release.commit}` }] };
    if (name === 't3_pending_request_list') return { requestIds: pending };
    if (name === 't3_queue_list') return { items: queue, nextCursor: null };
    if (name === 't3_thread_organize') { settlements++; thread.settled = true; thread.settledAt = '2026-10-19T12:00:00Z'; if (lose) throw Error('Acknowledgement lost'); return { sequence: 17 }; }
    throw Error(name);
  } };
  return { store, release, thread, t3, settlement: new ShipmentSettlement(store, t3), count: () => settlements, pending: () => { pending = ['question'] }, queue: () => { queue = [{ queuedRunId: 'follow-up' }] }, lose: () => { lose = true } };
}

test('verified shipment settles once, records acknowledgement and preserves delivery', async t => {
  const f = fixture(t);
  assert.equal((await f.settlement.settle(f.release)).status, 'settled');
  assert.deepEqual(f.store.get('shipment-settlement:release').acknowledgement, { sequence: 17 });
  await new ShipmentSettlement(f.store, f.t3).settle(f.release);
  assert.equal(f.count(), 1); assert.equal(f.store.get('release-events')[0].status, 'shipped');
});

test('pending input, queued follow-up, newer active run, unfinished scope and failed delivery preserve their worker', async t => {
  for (const kind of ['pending', 'queued', 'new-run', 'scope', 'failed']) await t.test(kind, async t => {
    const f = fixture(t);
    if (kind === 'pending') f.pending();
    if (kind === 'queued') f.queue();
    if (kind === 'new-run') { f.thread.latestRunId = 'new-run'; f.thread.activeRunId = 'new-run'; }
    if (kind === 'scope') f.store.set('goal:owner', { parts: [{ id: 'next', state: 'running' }] });
    if (kind === 'failed') f.release.status = 'failed';
    assert.equal((await f.settlement.settle(f.release)).status, 'deferred');
    assert.equal(f.count(), 0); assert.equal(f.thread.settled, false);
  });
});

test('lost settlement acknowledgement recovers through native state without another mutation', async t => {
  const f = fixture(t); f.lose();
  assert.equal((await f.settlement.settle(f.release)).status, 'unconfirmed');
  assert.equal(f.store.get('release-events')[0].status, 'shipped');
  assert.equal((await new ShipmentSettlement(f.store, f.t3).settle(f.release)).status, 'settled');
  assert.equal(f.count(), 1);
});
