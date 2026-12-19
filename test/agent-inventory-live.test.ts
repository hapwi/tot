import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { WorkerStream } from "../src/provider/worker-stream.ts";
import type { T3 } from "../src/t3.ts";

class FakeSocket extends EventTarget {
  sent: unknown[] = [];
  closed = false;
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.dispatchEvent(new Event("close"));
  }
  open() {
    this.dispatchEvent(new Event("open"));
  }
  chunk(...values: unknown[]) {
    const event = new Event("message") as Event & { data: string };
    event.data = JSON.stringify({ _tag: "Chunk", requestId: "1", values });
    this.dispatchEvent(event);
  }
}

const thread = (id: string, title = id) => ({ id, projectId: "project", title });

function fixture(t: test.TestContext, native = false) {
  const directory = mkdtempSync(join(tmpdir(), "tot-inventory-"));
  const store = new Store(directory);
  t.after(() => {
    stream.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const worker = {
    connection: () => ({ ...(native ? { owner: "tot" } : {}), environmentId: "env", endpoint: "http://t3.test" }),
    descriptor: async () => ({ environmentId: "env" }),
  } as unknown as T3;
  const stream = new WorkerStream(store, worker, undefined, () => {});
  store.set(stream.authKey, {
    environmentId: "env",
    endpoint: "http://t3.test",
    accessToken: "token",
    expiresAt: Date.now() + 60_000,
    grantId: "grant",
  });
  const sockets: FakeSocket[] = [];
  t.mock.method(
    stream as unknown as { publicSocket: () => Promise<FakeSocket> },
    "publicSocket",
    async () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      setImmediate(() => socket.open());
      return socket;
    },
  );
  // Waits for the subscription to reach the expected socket count and send its request, not a fixed delay.
  const settle = async (count = sockets.length || 1) => {
    const deadline = Date.now() + 5000;
    while (!(sockets.length >= count && sockets[count - 1]!.sent.length)) {
      if (Date.now() > deadline) throw new Error(`No subscription request on socket ${count}.`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  return { store, stream, sockets, settle };
}

test("the worker list follows one live thread-list subscription instead of a snapshot per read", async (t) => {
  const { stream, sockets, settle } = fixture(t);
  const first = stream.agentInventory();
  await settle();
  assert.equal(sockets.length, 1);
  assert.deepEqual(sockets[0]!.sent, [
    { _tag: "Request", id: "1", tag: "orchestration.subscribeShell", payload: {}, headers: [] },
  ]);
  sockets[0]!.chunk({
    kind: "snapshot",
    snapshot: {
      snapshotSequence: 1,
      projects: [],
      threads: [thread("a"), thread("b")],
      archivedThreads: [],
    },
  });
  assert.deepEqual(
    (await first).threads.map((item) => item.id),
    ["a", "b"],
  );

  // Later reads come from the live list; the backend builds no new snapshot.
  sockets[0]!.chunk(
    { kind: "thread.updated", sequence: 2, location: "active", thread: thread("a", "renamed") },
    { kind: "thread.updated", sequence: 3, location: "active", thread: thread("c") },
    { kind: "thread.updated", sequence: 4, location: "archive", thread: thread("b") },
  );
  const updated = await stream.agentInventory();
  assert.deepEqual(
    updated.threads.map((item) => [item.id, item.title]),
    [
      ["a", "renamed"],
      ["c", "c"],
    ],
  );
  assert.deepEqual(
    updated.archivedThreads.map((item) => item.id),
    ["b"],
  );
  sockets[0]!.chunk({ kind: "thread.removed", sequence: 5, location: "active", threadId: "c" });
  assert.deepEqual(
    (await stream.agentInventory()).threads.map((item) => item.id),
    ["a"],
  );
  assert.equal(sockets.length, 1);

  // A closed subscription is followed again on the next read.
  sockets[0]!.close();
  const again = stream.agentInventory();
  await settle(2);
  assert.equal(sockets.length, 2);
  sockets[1]!.chunk({
    kind: "snapshot",
    snapshot: { snapshotSequence: 9, projects: [], threads: [thread("d")], archivedThreads: [] },
  });
  assert.deepEqual(
    (await again).threads.map((item) => item.id),
    ["d"],
  );
});

test("a new read grant or stream shutdown ends the live thread list", async (t) => {
  const { store, stream, sockets, settle } = fixture(t);
  const first = stream.agentInventory();
  await settle();
  sockets[0]!.chunk({
    kind: "snapshot",
    snapshot: { snapshotSequence: 1, projects: [], threads: [thread("a")], archivedThreads: [] },
  });
  const current = await first;
  assert.equal(stream.isCurrentInventory(current), true);
  store.set(stream.authKey, { ...store.get(stream.authKey)!, grantId: "renewed" });
  assert.equal(stream.isCurrentInventory(current), false);
  const renewed = stream.agentInventory();
  await settle(2);
  assert.equal(sockets[0]!.closed, true);
  assert.equal(sockets.length, 2);
  stream.close();
  assert.equal(sockets[1]!.closed, true);
  await assert.rejects(renewed, /closed before confirmation/);
});

test("a silent worker reconnects from its cursor despite another target failing", async (t) => {
  const { stream, store } = fixture(t);
  const targets = new Map(["broken", "silent"].map((key) =>
    [key, { key, threadId: key, environmentId: "env", runs: [] }] as const));
  t.mock.method(stream, "targets", () => targets);
  t.mock.method(globalThis, "fetch", async () => Response.json({ ticket: "test" }));
  const sockets: FakeSocket[] = [];
  const Original = globalThis.WebSocket;
  globalThis.WebSocket = class extends FakeSocket {
    constructor() { super(); sockets.push(this); }
  } as unknown as typeof WebSocket;
  t.after(() => { globalThis.WebSocket = Original; });
  const start = Date.now();
  t.mock.method(Date, "now", () => start - 100_000);
  const subscribe = stream.subscribe.bind(stream);
  t.mock.method(stream, "subscribe", async (...[target, auth]: Parameters<typeof subscribe>) => {
    if (target.key === "broken") throw new Error("unavailable");
    return subscribe(target, auth);
  });
  await stream.recover();
  sockets[0]!.open();
  store.set("worker-stream-cursor:silent", 28);
  t.mock.method(Date, "now", () => start);
  await stream.recover();
  assert.equal(sockets[0]!.closed, true);
  sockets[1]!.open();
  assert.equal((sockets[1]!.sent[0] as { payload: { afterSequence: number } }).payload.afterSequence, 28);
  await stream.recover();
  assert.equal(sockets.length, 2);
});

test("native inventory retains workers through enrichment and waits for replay on reconnect", async (t) => {
  const { stream, sockets, settle, store } = fixture(t, true);
  const first = stream.agentInventory();
  await settle();
  sockets[0]!.chunk({ kind: "snapshot", snapshot: {
    snapshotSequence: 3, projects: [], threads: [thread("a")], archivedThreads: [],
  } });
  await first;
  sockets[0]!.chunk({ kind: "snapshot", resolvedRepositoryIdentityRoots: ["/repo"],
    snapshot: { snapshotSequence: 10, projects: [], threads: [], archivedThreads: [] } });
  assert.equal((await stream.agentInventory()).threads.length, 1);
  sockets[0]!.close();
  let complete = false;
  const next = stream.agentInventory().then(value => { complete = true; return value; });
  await settle(2);
  assert.deepEqual((sockets[1]!.sent[0] as { payload: unknown }).payload,
    { afterSequence: 3, requestCompletionMarker: true });
  sockets[1]!.chunk({ kind: "thread.updated", sequence: 4, location: "active", thread: thread("b") });
  await Promise.resolve();
  assert.equal(complete, false);
  sockets[1]!.chunk({ kind: "synchronized" });
  assert.deepEqual((await next).threads.map(item => item.id), ["a", "b"]);
  sockets[1]!.close();
  store.set(stream.authKey, { ...store.get(stream.authKey)!, grantId: "replacement" });
  const fresh = stream.agentInventory();
  await settle(3);
  assert.deepEqual((sockets[2]!.sent[0] as { payload: unknown }).payload, {});
  sockets[2]!.chunk({ kind: "snapshot", snapshot: {
    snapshotSequence: 1, projects: [], threads: [], archivedThreads: [],
  } });
  assert.equal((await fresh).threads.length, 0);
});
