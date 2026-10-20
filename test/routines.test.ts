import test from 'node:test';
import assert from 'node:assert/strict';
import { routines } from '../src/routines.ts';

test('routine visibility reads authorized T3 projects and retains actual schedule/result and partial errors', async () => {
  const calls = [], task = { scheduledTaskId: 'actual-id', enabled: false, title: 'Routine', schedule: { type: 'interval', everyMs: 3600000 }, nextRunAt: null, lastRunStatus: 'succeeded' };
  const store = { get: () => ({ projects: [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }] }) };
  const result = await routines({ call: async (name, args: { projectId: string; }                        ) => { calls.push({ name, args }); if (args.projectId === 'two') throw new Error('Unavailable'); return { tasks: [task] }; } }, store);
  assert.equal(result.projects[0].tasks[0], task);
  assert.equal(result.projects[0].projectTitle, 'One');
  assert.equal(result.errors[0].projectId, 'two');
  assert.equal(result.timezone, null);
  assert.ok(calls.every(call => call.name === 'list_scheduled_tasks'));
});
