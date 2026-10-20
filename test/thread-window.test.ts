import test from 'node:test';
import assert from 'node:assert/strict';
import { readThreadWindow } from '../src/thread-window.ts';

test('supported recent window is bounded; explicit older pages include position zero without fetching all history', async () => {
  const calls = [];
  const t3 = { async call(name, input) {
    calls.push(input);
    const from = (input.afterPosition ?? -1) + 1;
    const items = Array.from({ length: Math.max(0, Math.min(input.limit, 1816 - from)) }, (_, i) => ({ position: from + i }));
    return { thread: { itemCount: 1816 }, items, hasMore: from + items.length < 1816, nextPosition: items.at(-1)?.position ?? null };
  } };
  const recent = await readThreadWindow(t3, 'owner', { recent: true });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].limit, 1);
  assert.deepEqual([recent.items[0].position, recent.items.at(-1).position, recent.historyBefore], [1766, 1815, 1766]);
  const earlier = await readThreadWindow(t3, 'owner', { beforePosition: recent.historyBefore });
  assert.deepEqual([earlier.items[0].position, earlier.items.at(-1).position], [1716, 1765]);
  const beginning = await readThreadWindow(t3, 'owner', { beforePosition: 12 });
  assert.deepEqual(beginning.items.map((i) => i.position), Array.from({ length: 12 }, (_, i) => i));
  assert.equal(beginning.historyBefore, null);
  await readThreadWindow(t3, 'owner');
  assert.equal('afterPosition' in calls.at(-1), false);
  await readThreadWindow(t3, 'owner', { afterPosition: 1810 });
  assert.equal(calls.at(-1).afterPosition, 1810);
  await assert.rejects(readThreadWindow(t3, 'owner', { beforePosition: -1 }), /Invalid thread position/);
});
