import test from "node:test";
import assert from "node:assert/strict";
import { NativeThreadSessions } from "../web/src/lib/native-thread-sessions.ts";
import { watchForeground } from "../web/src/lib/chat/foreground.ts";
import { ChatSession } from "../web/src/lib/chat/session.ts";
import type { NativeThreadSnapshot } from "../web/src/lib/native-thread-snapshots.ts";
import { nativeProjection, nativeThread } from "./fixtures/native-projection.ts";

function fixture(limit = 2) {
  const requests: { environment: string; threadId: string; input: Record<string, unknown> }[] = [];
  const closed: string[] = [],
    cancelled: string[] = [],
    probed: string[] = [];
  const pool = new NativeThreadSessions((environment, threadId) => {
    const key = `${environment}:${threadId}`;
    const rpc = {
      subscribe: (_name: string, input: Record<string, unknown>) => {
        requests.push({ environment, threadId, input });
        return { cancel: () => cancelled.push(key), done: new Promise(() => {}) };
      },
      checkConnection: async () => {
        probed.push(key);
        return true;
      },
      close: () => closed.push(key),
    };
    return new ChatSession(environment, threadId, rpc as never, {
      getItem: () => null,
      setItem() {},
      removeItem() {},
    });
  }, limit);
  return { pool, requests, closed, cancelled, probed };
}

test("native thread switching paints the cached snapshot and resumes its cursor without another full read", () => {
  const f = fixture();
  try {
    const first = f.pool.get("native", "worker");
    const snapshot = nativeProjection({ thread: nativeThread("worker") });
    first.thread.receive({ kind: "snapshot", projection: snapshot, snapshotSequence: 41 } as never);
    first.thread.receive({ kind: "synchronized" } as never);
    assert.deepEqual(
      f.cancelled,
      ["native:worker"],
      "hover warms a bounded snapshot and stops streaming",
    );
    const reopened = f.pool.get("native", "worker");
    assert.equal(reopened, first);
    assert.equal(
      reopened.getState().projection?.thread.id,
      "worker",
      "cached content is available synchronously",
    );
    assert.equal(f.requests.at(-1)?.input.afterSequence, 41);
    assert.equal(f.requests.at(-1)?.input.acceptBoundedSnapshot, true);
    const release = f.pool.retain("native", "worker");
    reopened.thread.receive({ kind: "synchronized" } as never);
    assert.equal(f.cancelled.length, 1, "a visible conversation keeps its live stream");
    release();
    assert.equal(f.cancelled.length, 2);
  } finally {
    f.pool.close();
  }
});

test("a mounted thread stays in the cache while other threads pass the limit, and leaves only after release", () => {
  const f = fixture(2);
  try {
    const hidden = f.pool.get("native", "hidden");
    const release = f.pool.retain("native", "hidden");
    f.pool.get("native", "second");
    f.pool.get("native", "third");
    assert.deepEqual(f.closed, ["native:second"], "a mounted thread is not evicted to make room");
    assert.equal(
      f.pool.get("native", "hidden"),
      hidden,
      "the same session reopens without a new connection",
    );
    release();
    f.pool.get("native", "fourth");
    f.pool.get("native", "fifth");
    assert.ok(f.closed.includes("native:hidden"), "an unmounted thread may still be evicted");
  } finally {
    f.pool.close();
  }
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
  } finally {
    f.pool.close();
  }
});

test("a restored conversation paints before the network and starts with its saved replay cursor", async () => {
  const requests: unknown[] = [];
  const snapshot = {
    projection: nativeProjection({ thread: nativeThread("worker") }),
    sequence: 73,
    history: { cursor: "older-page", hasMore: true, latestLocalTurnOrdinal: 3 },
  };
  const pool = new NativeThreadSessions(
    (environment, threadId) =>
      new ChatSession(
        environment,
        threadId,
        {
          subscribe: (_name: string, input: unknown) => {
            requests.push(input);
            return { cancel() {}, done: new Promise(() => {}) };
          },
          close() {},
        } as never,
        { getItem: () => null, setItem() {}, removeItem() {} },
      ),
    6,
    { load: async () => snapshot as never, save: async () => {} },
  );
  try {
    const session = pool.get("native", "worker");
    const release = pool.retain("native", "worker");
    assert.equal(requests.length, 1, "live history starts alongside the display cache");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(session.getState().projection?.thread.id, "worker");
    assert.equal(
      session.getState().status,
      "synchronizing",
      "saved history never claims to be live",
    );
    assert.equal(
      (requests[0] as any).afterSequence,
      undefined,
      "the live stream owns its authoritative snapshot",
    );
    assert.equal(session.getState().history.cursor, "older-page");
    release();
  } finally {
    pool.close();
  }
});

test("warming an already-cached thread does not start another subscription", () => {
  const f = fixture();
  try {
    const session = f.pool.get("native", "worker");
    session.thread.receive({
      kind: "snapshot",
      projection: nativeProjection({ thread: nativeThread("worker") }),
      snapshotSequence: 5,
    } as never);
    session.thread.receive({ kind: "synchronized" } as never);
    const count = f.requests.length;
    f.pool.warm("native", "worker");
    f.pool.warm("native", "worker");
    assert.equal(f.requests.length, count);
  } finally {
    f.pool.close();
  }
});

test("running conversations retain bounded display history before the run finishes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const saves: { key: string; value: NativeThreadSnapshot }[] = [];
  const pool = new NativeThreadSessions(
    (environment, threadId) =>
      new ChatSession(
        environment,
        threadId,
        { subscribe: () => ({ cancel() {}, done: new Promise(() => {}) }), close() {} } as never,
        { getItem: () => null, setItem() {}, removeItem() {} },
      ),
    6,
    {
      load: async () => undefined,
      save: async (key, value) => {
        saves.push({ key, value });
      },
    },
  );
  try {
    const session = pool.get("native", "running");
    const release = pool.retain("native", "running");
    await new Promise<void>((resolve) => setImmediate(resolve));
    const projection = nativeProjection({
      thread: nativeThread("running"),
      runs: [{ id: "active", status: "running" } as never],
    });
    session.thread.receive({ kind: "snapshot", projection, snapshotSequence: 81 } as never);
    session.thread.receive({ kind: "synchronized" } as never);
    t.mock.timers.tick(1000);
    assert.equal(
      saves.length,
      1,
      "running history is cached without serializing every streaming token",
    );
    assert.equal(saves[0].value.projection, projection);
    assert.equal(saves[0].value.sequence, 81);
    release();
  } finally {
    pool.close();
  }
});

test("a stalled display cache never blocks the live history subscription", () => {
  const requests: unknown[] = [];
  const pool = new NativeThreadSessions(
    (environment, threadId) =>
      new ChatSession(
        environment,
        threadId,
        {
          subscribe: (_name: string, input: unknown) => {
            requests.push(input);
            return { cancel() {}, done: new Promise(() => {}) };
          },
          close() {},
        } as never,
        { getItem: () => null, setItem() {}, removeItem() {} },
      ),
    6,
    { load: () => new Promise(() => {}), save: async () => {} },
  );
  try {
    const session = pool.get("native", "worker");
    assert.equal(requests.length, 1);
    assert.equal(session.getState().projection, null);
    assert.equal(session.getState().status, "connecting");
  } finally {
    pool.close();
  }
});

test("late display history cannot rewind live content or cross thread and environment boundaries", async () => {
  const loads = new Map<string, (value: NativeThreadSnapshot | undefined) => void>();
  const pool = new NativeThreadSessions(
    (environment, threadId) =>
      new ChatSession(
        environment,
        threadId,
        { subscribe: () => ({ cancel() {}, done: new Promise(() => {}) }), close() {} } as never,
        { getItem: () => null, setItem() {}, removeItem() {} },
      ),
    6,
    { load: (key) => new Promise((resolve) => loads.set(key, resolve)), save: async () => {} },
  );
  const snapshot = (id: string, sequence: number) => ({
    projection: nativeProjection({ thread: nativeThread(id) }),
    sequence,
    history: { cursor: null, hasMore: false, latestLocalTurnOrdinal: null },
  });
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  try {
    const live = pool.get("one", "worker");
    live.thread.receive({
      kind: "snapshot",
      projection: snapshot("worker", 91).projection,
      snapshotSequence: 91,
    } as never);
    live.thread.receive({ kind: "synchronized" } as never);
    const other = pool.get("two", "worker");
    const switched = pool.get("one", "other");
    loads.get(JSON.stringify(["one", "worker"]))!(snapshot("worker", 7) as never);
    loads.get(JSON.stringify(["two", "worker"]))!(snapshot("worker", 3) as never);
    loads.get(JSON.stringify(["one", "other"]))!(snapshot("worker", 91) as never);
    await tick();
    assert.equal(live.getState().sequence, 91);
    assert.equal(live.getState().status, "live");
    assert.equal(other.getState().sequence, 3);
    assert.equal(other.getState().status, "synchronizing");
    assert.equal(switched.getState().projection, null);
    await assert.rejects(
      other.thread.dispatch({ threadId: "worker" } as never),
      /reconnect before sending/,
    );
  } finally {
    pool.close();
  }
});

test("retained project panes keep their cursor but only the active pane streams and wakes", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(3);
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden: false });
  const live = () =>
    f.requests.map(({ environment, threadId }) => [environment + ":" + threadId, 1] as const)
      .reduce((counts, [id, inc]) => counts.set(id, (counts.get(id) ?? 0) + inc), new Map<string, number>());
  const activeStreams = () => {
    const counts = live();
    for (const id of f.cancelled) counts.set(id, (counts.get(id) ?? 0) - 1);
    return [...counts.entries()].filter(([, count]) => count).map(([id]) => id);
  };
  const mount = (id: string) => {
    const session = f.pool.get("host", id, false);
    const unpin = f.pool.retain("host", id, false);
    const select = () => {
      const release = f.pool.retain("host", id);
      const stop = watchForeground({ window, document }, session.thread.resume, session.thread.offline);
      return () => { stop(); release(); };
    };
    return { session, unpin, select };
  };
  try {
    const a = mount("a");
    let hide = a.select();
    const projection = nativeProjection({ thread: nativeThread("a") });
    a.session.thread.receive({ kind: "snapshot", projection, snapshotSequence: 45 } as never);
    a.session.thread.receive({ kind: "synchronized" } as never);
    const b = mount("b");
    const c = mount("c");
    hide();
    hide = b.select();
    hide();
    hide = c.select();
    c.session.thread.receive({ kind: "snapshot", projection: nativeProjection({ thread: nativeThread("c") }), snapshotSequence: 7 } as never);
    c.session.thread.receive({ kind: "synchronized" } as never);

    assert.deepEqual(activeStreams(), ["host:c"]);
    window.dispatchEvent(new Event("focus"));
    t.mock.timers.tick(0);
    assert.deepEqual(f.probed, ["host:c"]);
    f.pool.get("host", "d", false); // Exceed the cache limit while A/B/C are pinned.
    assert.equal(f.pool.get("host", "a", false), a.session);
    assert.equal(a.session.getState().projection, projection);
    hide();
    hide = a.select();
    assert.equal(f.requests.at(-1)?.input.afterSequence, 45);
    assert.deepEqual(activeStreams(), ["host:a"]);

    // Another visible surface sharing A owns its own active lease.
    const releaseOther = f.pool.retain("host", "a");
    hide();
    assert.deepEqual(activeStreams(), ["host:a"]);
    releaseOther();
    assert.deepEqual(activeStreams(), []);
    a.unpin();
    b.unpin();
    c.unpin();
  } finally {
    f.pool.close();
  }
});
