import test from "node:test";
import assert from "node:assert/strict";
import { NativeThreadSessions } from "../web/src/lib/native-thread-sessions.ts";
import { ChatSession } from "../web/src/lib/chat/session.ts";
import { nativeProjection, nativeThread } from "./fixtures/native-projection.ts";

function fixture(limit = 2) {
  const requests: { environment: string; threadId: string; input: Record<string, unknown> }[] = [];
  const closed: string[] = [], cancelled: string[] = [];
  const pool = new NativeThreadSessions((environment, threadId) => {
    const key = `${environment}:${threadId}`;
    const rpc = {
      subscribe: (_name: string, input: Record<string, unknown>) => {
        requests.push({ environment, threadId, input });
        return { cancel: () => cancelled.push(key), done: new Promise(() => {}) };
      },
      close: () => closed.push(key),
    };
    return new ChatSession(environment, threadId, rpc as never,
      { getItem: () => null, setItem() {}, removeItem() {} });
  }, limit);
  return { pool, requests, closed, cancelled };
}

test("native thread switching paints the cached snapshot and resumes its cursor without another full read", () => {
  const f = fixture();
  try {
    const first = f.pool.get("native", "worker");
    const snapshot = nativeProjection({ thread: nativeThread("worker") });
    first.thread.receive({ kind: "snapshot", projection: snapshot, snapshotSequence: 41 } as never);
    first.thread.receive({ kind: "synchronized" } as never);
    assert.deepEqual(f.cancelled, ["native:worker"], "hover warms a bounded snapshot and stops streaming");
    const reopened = f.pool.get("native", "worker");
    assert.equal(reopened, first);
    assert.equal(reopened.getState().projection?.thread.id, "worker", "cached content is available synchronously");
    assert.equal(f.requests.at(-1)?.input.afterSequence, 41);
    assert.equal(f.requests.at(-1)?.input.acceptBoundedSnapshot, true);
    const release = f.pool.retain("native", "worker");
    reopened.thread.receive({ kind: "synchronized" } as never);
    assert.equal(f.cancelled.length, 1, "a visible conversation keeps its live stream");
    release();
    assert.equal(f.cancelled.length, 2);
  } finally { f.pool.close(); }
});

test("native thread cache is environment scoped, bounded and never evicts a mounted conversation", () => {
  const f = fixture();
  try {
    const mounted = f.pool.get("one", "same-id");
    const release = f.pool.retain("one", "same-id");
    const external = f.pool.get("two", "same-id");
    assert.notEqual(mounted, external);
    f.pool.get("one", "third");
    assert.deepEqual(f.closed, ["two:same-id"]);
    assert.notEqual(mounted.getState().status, "closed");
    release();
    f.pool.get("one", "fourth");
    assert.deepEqual(f.closed, ["two:same-id", "one:same-id"]);
  } finally { f.pool.close(); }
});
