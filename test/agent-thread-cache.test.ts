import test from "node:test";
import assert from "node:assert/strict";
import {
  cachedThread,
  cacheThread,
  threadCacheKey,
  warmThread,
} from "../web/src/lib/agent-thread-cache.ts";

test("thread snapshots are environment-scoped and bounded, without resetting the tail poll cursor after trimming", () => {
  const snapshot = {
    thread: { title: "A" },
    items: [{ itemId: "one", text: "A content" }],
    nextPosition: null,
    hasMore: false,
    afterPosition: 12,
  };
  const key = threadCacheKey("environment-a", "same-thread");
  cacheThread(key, snapshot);
  assert.equal(cachedThread(key)!.items[0].text, "A content");
  assert.equal(cachedThread(threadCacheKey("environment-b", "same-thread")), undefined);
  for (let i = 0; i < 6; i++) cacheThread(`other-${i}`, snapshot);
  assert.equal(cachedThread(key), undefined, "least recently used thread was evicted");
  cacheThread("large", {
    ...snapshot,
    items: Array.from({ length: 300 }, (_, i) => ({
      itemId: String(i),
      position: i,
      text: "x".repeat(10000),
    })),
  });
  const trimmed = cachedThread("large");
  assert.ok(trimmed);
  assert.ok(trimmed.items.length < 300);
  assert.equal(trimmed.items.at(-1)!.itemId, "299");
  assert.equal(trimmed.afterPosition, 12);
  assert.equal(trimmed.hasMore, false);
  assert.equal(trimmed.historyBefore, trimmed.items[0].position);
});

test("warming reads an external thread's recent window once and never replaces a viewer's copy", async () => {
  const key = threadCacheKey("environment-warm", "worker");
  let reads = 0;
  const response = {
    thread: { title: "Warm" },
    items: [
      { itemId: "b", text: "second", position: 8 },
      { itemId: "a", text: "first", position: 4 },
    ],
    historyBefore: 3,
  };
  const read = () => {
    reads++;
    return Promise.resolve(response as never);
  };
  warmThread(key, read);
  warmThread(key, read);
  await new Promise((resolve) => setTimeout(resolve));
  assert.equal(reads, 1, "concurrent warms share one read");
  const warmed = cachedThread(key)!;
  assert.deepEqual(
    warmed.items.map((item) => item.itemId),
    ["a", "b"],
  );
  assert.equal(warmed.afterPosition, 7, "the viewer continues after the warmed tail");
  assert.equal(warmed.historyBefore, 3);
  warmThread(key, read);
  await new Promise((resolve) => setTimeout(resolve));
  assert.equal(reads, 1, "a cached thread is left to its viewer's continuation read");
});
