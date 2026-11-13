import test from "node:test";
import assert from "node:assert/strict";
import { ChatRpc } from "../web/src/lib/chat/rpc.ts";
import { ChatThreadStore } from "../web/src/lib/chat/thread.ts";
import { nativeProjection, nativeRun } from "./fixtures/native-projection.ts";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const snapshot = (sequence = 41) => ({
  snapshotSequence: sequence,
  projection: nativeProjection({ runs: [nativeRun("run", "thread", "running")] }),
  historyCursor: "older",
  hasMoreHistory: true,
  latestLocalTurnOrdinal: 3,
});
function fixture() {
  let resolve!: (value: unknown) => void;
  let receive!: (value: unknown) => void;
  const done = new Promise<unknown>((r) => {
    resolve = r;
  });
  const rpc = {
    initialSnapshot: () => done,
    subscribe: (_: string, __: unknown, item: typeof receive) => {
      receive = item;
      return { cancel() {}, done: new Promise(() => {}) };
    },
    close() {},
    reset() {},
  };
  const store = new ChatThreadStore("thread", rpc as never);
  store.start();
  return { store, resolve, receive: (value: unknown) => receive(value) };
}

test("cold HTTP history paints while synchronizing, retaining paging and forbidding writes", async () => {
  const f = fixture();
  try {
    f.resolve(snapshot());
    await tick();
    assert.equal(f.store.getState().sequence, 41);
    assert.equal(f.store.getState().status, "synchronizing");
    assert.equal(f.store.getState().history.cursor, "older");
    await assert.rejects(f.store.dispatch({ threadId: "thread" } as never), /reconnect/);
    f.receive({ ...snapshot(42), kind: "snapshot" });
    f.receive({ kind: "synchronized" });
    assert.equal(f.store.getState().sequence, 42);
    assert.equal(f.store.getState().status, "live");
    f.receive({
      kind: "event",
      sequence: 43,
      event: {
        id: "update",
        threadId: "thread",
        occurredAt: "2026-11-02T00:00:00Z",
        type: "thread.metadata-updated",
        payload: { ...snapshot().projection.thread, title: "Latest title" },
      },
    });
    assert.equal(f.store.getState().projection?.thread.title, "Latest title");
  } finally {
    f.store.close();
  }
});

test("late HTTP never rewinds a socket snapshot, a deletion, or a stopped viewer", async () => {
  for (const outcome of ["snapshot", "deleted", "stopped"]) {
    const f = fixture();
    try {
      if (outcome === "stopped") f.store.stop();
      else {
        f.receive({ ...snapshot(52), kind: "snapshot" });
        if (outcome === "deleted")
          f.receive({
            kind: "event",
            sequence: 53,
            event: { type: "thread.deleted", threadId: "thread" },
          });
      }
      f.resolve(snapshot());
      await tick();
      assert.equal(
        f.store.getState().sequence,
        outcome === "stopped" ? 0 : outcome === "deleted" ? 53 : 52,
      );
      if (outcome !== "snapshot") assert.equal(f.store.getState().projection, null);
    } finally {
      f.store.close();
    }
  }
});

test("wrong-thread HTTP is ignored and unavailable history leaves the socket loading path usable", async () => {
  for (const value of [
    null,
    { ...snapshot(), projection: nativeProjection({ thread: { id: "other" } as never }) },
  ]) {
    const f = fixture();
    try {
      f.resolve(value);
      await tick();
      assert.equal(f.store.getState().projection, null);
      f.receive({ ...snapshot(60), kind: "snapshot" });
      f.receive({ kind: "synchronized" });
      assert.equal(f.store.getState().status, "live");
    } finally {
      f.store.close();
    }
  }
});

test("bounded initial HTTP uses same-origin credentials, protocol and no cached or redirected responses", async () => {
  const rpc = new ChatRpc({
    origin: "https://tot.example",
    initialHistory: true,
    fetch: (async (url, options) => {
      assert.equal(
        String(url),
        "https://tot.example/api/orchestration/threads/a%2Fb/bounded?compactTurnItems=1",
      );
      assert.equal(options?.credentials, "same-origin");
      assert.equal(options?.redirect, "error");
      assert.equal(options?.cache, "no-store");
      assert.equal(new Headers(options?.headers).get("x-t3-orchestration-protocol"), "2");
      return Response.json(snapshot());
    }) as typeof fetch,
  });
  try {
    assert.equal((await rpc.initialSnapshot("a/b")).snapshotSequence, 41);
  } finally {
    rpc.close();
  }
});
