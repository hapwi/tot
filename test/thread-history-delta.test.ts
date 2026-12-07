import assert from "node:assert/strict";
import test from "node:test";
import { boundScopedHistoryPage, scopedHistoryFrame, scopedHistoryPage } from "../src/chat/thread-history-delta.ts";

const row = (position: number, text = "r".repeat(500)) => ({ position, itemId: `row-${position}`, text });
const page = (items: ReturnType<typeof row>[], meta: Record<string, unknown> = {}) => {
  const valid = scopedHistoryPage({ ...meta, items });
  assert.ok(valid);
  return valid;
};

test("a byte budget preserves the newest complete row and never skips the next older page", () => {
  const original = page([row(20, "界".repeat(100)), row(25, "界".repeat(100))], {
    hasMore: false, historyBefore: null, nextPosition: 25,
  });
  assert.equal(boundScopedHistoryPage(original, 1024, 2048), original);
  assert.deepEqual(boundScopedHistoryPage(original, 200, 1024), {
    items: [original.items[1]], hasMore: true, historyBefore: 25, nextPosition: 25,
  });
  assert.equal(boundScopedHistoryPage(original, 200, 250), null, "a single row above the hard cap retains fallback");
  assert.deepEqual(original.items.map(({ position }) => position), [20, 25], "paging never mutates the original window");
});

test("a rolling window can trim, append and change metadata without retransmitting retained rows", () => {
  const source = page(Array.from({ length: 50 }, (_, position) => row(position)), { nextPosition: 49, stale: true });
  const next = page([...source.items.slice(1) as ReturnType<typeof row>[], row(50)], { nextPosition: 50 });
  const patch = JSON.parse(scopedHistoryFrame({ sequence: 80, page: source }, 82, next));
  assert.deepEqual(patch, { v: 1, sequence: 82, base: 80, drop: 1, keep: 49, items: [row(50)], meta: { nextPosition: 50 } });
  assert.deepEqual({ ...patch.meta, items: [...source.items.slice(1, 50), ...patch.items] }, next);
  const current = page([...next.items.slice(0, -1) as ReturnType<typeof row>[], row(50, "updated")], { nextPosition: 50 });
  assert.deepEqual(JSON.parse(scopedHistoryFrame({ sequence: 82, page: next }, 83, current)), {
    v: 1, sequence: 83, base: 82, drop: 0, keep: 49, items: [row(50, "updated")],
  });
});

test("an empty, shortened, or reindexed timeline gets a full reset instead of adding to stale history", () => {
  const source = page([row(6), row(7), row(8)]);
  for (const next of [page([]), page([row(6), row(7)]),
    page([row(6), { ...row(7), itemId: "replaced" }, row(8)]), page([row(6), row(8)])]) {
    assert.deepEqual(JSON.parse(scopedHistoryFrame({ sequence: 2, page: source }, 3, next)),
      { v: 1, sequence: 3, page: next, reset: true });
  }
  const newer = page([row(100), row(101)]);
  assert.deepEqual(JSON.parse(scopedHistoryFrame({ sequence: 2, page: source }, 3, newer)),
    { v: 1, sequence: 3, page: newer });
  assert.deepEqual(JSON.parse(scopedHistoryFrame(undefined, 3, newer)), { v: 1, sequence: 3, page: newer });
  assert.equal(scopedHistoryPage({ items: [row(1), row(1)] }), null);
  assert.equal(scopedHistoryPage({ items: [row(1), { ...row(1), position: 2 }] }), null);
  assert.equal(scopedHistoryPage({ items: [{ itemId: "raw-provider-event" }] }), null);
});

test("a late insertion shifts positions without invalidating loaded older history", () => {
  const source = page([row(6), row(7), row(8)]);
  const next = page([row(6), { ...row(7), itemId: "late-echo" },
    { ...row(7), position: 8 }, { ...row(8), position: 9 }]);
  const frame = JSON.parse(scopedHistoryFrame({ sequence: 2, page: source }, 3, next));
  assert.equal(frame.reset, undefined);
  assert.deepEqual(frame.page ?? { items: [...source.items.slice(frame.drop, frame.drop + frame.keep), ...frame.items] }, next);
});
