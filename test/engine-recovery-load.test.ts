import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { Engine } from '../src/engine.ts';

test('a recovery tick recovers provider-owned work once, not once per unfinished row', t => {
  const directory = mkdtempSync(join(tmpdir(), 'tot-engine-recovery-')), store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  for (let i = 0; i < 40; i++) store.put('work', { id: `w${i}`, project_id: 'p', coordinator_id: 'tot-t3:chat', request: 'Fix it', prompt: '', status: 'waiting_for_workers', thread_id: 'main', run_id: `r${i}`, activity: '[]', created_at: `2026-10-20T00:00:${String(i).padStart(2, '0')}Z`, updated_at: '2026-10-20T00:00:00Z' });
  const engine = new Engine(store, {});
  let recovered = 0;
  engine.provider = { owns: (work) => Boolean(work), recover: () => { recovered++; } };
  engine.recover();
  assert.equal(recovered, 1);
});
