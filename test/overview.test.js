import test from 'node:test';
import assert from 'node:assert/strict';
import { overview } from '../src/overview.js';

test('overview excludes settled PR history while retaining links from unsettled work', async () => {
  const threads = [
    { threadId: 'auth', status: 'failed', settled: true, linkedPullRequest: { number: 29, url: 'https://cursor.com/codebase/hapwi/builtbypete/pull/29' } },
    { threadId: 'tools', status: 'failed', settled: true, linkedPullRequest: { number: 30, url: 'https://cursor.com/codebase/hapwi/builtbypete/pull/30' } },
  ];
  const t3 = { async call(name, args) {
    if (name === 't3_project_list') return { projects: [{ id: 'bbp', title: 'builtbypete', workspaceRoot: process.cwd() }], nextCursor: null };
    if (name === 't3_thread_list') return { threads: threads.filter(thread => args.settled == null || thread.settled === args.settled), nextCursor: null };
    throw new Error(`Unexpected call ${name}`);
  } };
  const store = { all: () => [], get: () => null };

  let result = await overview(t3, store);
  assert.deepEqual(result.projects[0].prs, []);
  assert.deepEqual(result.projects[0].threads, []);

  const pr = { number: 31, url: 'https://cursor.com/codebase/hapwi/builtbypete/pull/31' };
  threads.push({ threadId: 'current', title: 'Current work', status: 'waiting', settled: false, linkedPullRequest: pr });
  result = await overview(t3, store);
  assert.deepEqual(result.projects[0].prs, [pr]);
  assert.deepEqual(result.projects[0].threads.map(thread => thread.id), ['current']);
  assert.equal(result.waiting, 1);
});
