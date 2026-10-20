import test from "node:test";
import assert from "node:assert/strict";
import { cachedThread, cacheThread, threadCacheKey } from "../web/src/lib/agent-thread-cache.ts";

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
