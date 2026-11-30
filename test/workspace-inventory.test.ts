import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createWorkspaceInventory, currentWorkspaces } from "../web/src/lib/workspace-inventory.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  let epoch = 1;
  const page = { visible: true };
  const events = new Set<() => void>();
  const requests: {
    project: string;
    signal: AbortSignal;
    reply: ReturnType<typeof deferred<string[]>>;
  }[] = [];
  const store = createWorkspaceInventory({
    epoch: () => epoch,
    visible: () => page.visible,
    watch: (notify) => {
      events.add(notify);
      return () => events.delete(notify);
    },
    list: (project, signal) => {
      const reply = deferred<string[]>();
      requests.push({ project, signal, reply });
      return reply.promise;
    },
  });
  return {
    requests, page, events,
    scope: (project = "p") => store.scope(epoch, project),
    fire: () => events.forEach((listener) => listener()),
    switchHost: () => {
      epoch++;
      store.reset();
    },
    tick: (ms: number) => t.mock.timers.tick(ms),
  };
}

const listen = () => {};

test("overlapping views and a revisit share six-second list reads", async (t) => {
  const f = fixture(t);
  const card = f.scope();
  const tab = f.scope();
  const observed: ReturnType<typeof tab.getSnapshot>[] = [];
  const closeCard = card.subscribe(listen);
  const closeTab = tab.subscribe(() => observed.push(tab.getSnapshot()));
  f.tick(6000);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].signal.aborted, false);
  assert.equal(card.getSnapshot().items, undefined);
  f.requests[0].reply.resolve(["first"]);
  await Promise.resolve();
  assert.deepEqual(observed, [{ items: ["first"], error: "" }]);
  f.tick(5000);
  f.tick(1000);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(tab.getSnapshot(), { items: ["first"], error: "" });
  closeCard();
  closeTab();
  assert.equal(f.events.size, 0);
  const revisit = f.scope();
  assert.deepEqual(revisit.getSnapshot(), { items: ["first"], error: "", stale: true });
  const close = revisit.subscribe(listen);
  f.tick(5000);
  f.requests[1].reply.resolve(["updated"]);
  await Promise.resolve();
  f.tick(1000);
  assert.deepEqual(revisit.getSnapshot().items, ["updated"]);
  assert.deepEqual(observed, [{ items: ["first"], error: "" }]);

  assert.equal(f.requests.length, 2);
  assert.ok(f.requests.every(({ signal }) => !signal.aborted));
  close();
  const freshVisit = f.scope();
  assert.deepEqual(freshVisit.getSnapshot().items, ["updated"]);
  const stop = freshVisit.subscribe(listen);
  assert.equal(f.requests.length, 2);
  stop();
  f.tick(60_000);
  assert.equal(f.requests.length, 2);
});

test("cold failure retries on a new visit and reconnect updates a stale empty result", async (t) => {
  const f = fixture(t);
  const view = f.scope();
  const close = view.subscribe(listen);
  f.requests[0].reply.reject(new Error("Host unavailable"));
  await Promise.resolve();
  assert.deepEqual(view.getSnapshot(), { items: undefined, error: "Host unavailable" });
  close();
  const stop = view.subscribe(listen);
  f.requests[1].reply.resolve([]);
  await Promise.resolve();
  assert.deepEqual(view.getSnapshot(), { items: [], error: "" });
  f.page.visible = false;
  f.fire();
  f.tick(20_000);
  assert.equal(f.requests.length, 2);
  f.page.visible = true;
  f.fire();
  assert.equal(f.requests.length, 3);
  f.fire();
  assert.equal(f.requests.length, 3);
  assert.equal(f.requests[2].signal.aborted, false);
  f.requests[2].reply.reject(new Error("Failed to fetch"));
  await Promise.resolve();
  assert.deepEqual(view.getSnapshot(), { items: [], error: "Failed to fetch" });

  // A reachable host can recover without the browser emitting an online event.
  f.tick(5000);
  assert.equal(f.requests.length, 4);
  f.requests[3].reply.reject(new Error("Host unavailable"));
  await Promise.resolve();
  f.fire();
  f.fire();
  assert.equal(f.requests.length, 5);
  f.requests[4].reply.resolve(["back"]);
  await Promise.resolve();
  assert.deepEqual(view.getSnapshot(), { items: ["back"], error: "" });
  stop();
});

test("a hung transport times out, retries and ignores late success", async (t) => {
  const f = fixture(t);
  const view = f.scope();
  const stop = view.subscribe(listen);
  f.tick(20_000);
  assert.ok(f.requests[0].signal.aborted);
  assert.match(view.getSnapshot().error, /timed out/i);
  assert.equal(view.getSnapshot().items, undefined);
  f.tick(5000);
  assert.equal(f.requests.length, 2);
  f.requests[1].reply.resolve(["retry"]);
  await Promise.resolve();
  f.requests[0].reply.resolve(["late"]);
  await Promise.resolve();
  assert.deepEqual(view.getSnapshot(), { items: ["retry"], error: "" });
  stop();
});

test("a mutation updates both views and supersedes older lists and writes", async (t) => {
  const f = fixture(t);
  const card = f.scope(), tab = f.scope();
  const stop = card.subscribe(listen);
  const older = deferred<string[]>(), newer = deferred<string[]>();
  const a = card.mutate(() => older.promise);
  const b = tab.mutate(() => newer.promise);
  newer.resolve(["approved"]);
  await b;
  older.resolve(["previous"]);
  await a;
  f.requests[0].reply.resolve(["unapproved"]);
  await Promise.resolve();
  assert.deepEqual(card.getSnapshot().items, ["approved"]);
  assert.deepEqual(tab.getSnapshot().items, ["approved"]);
  assert.equal(f.requests.length, 1);
  f.tick(4999);
  assert.equal(f.requests.length, 1);
  stop();
});

test("equal project IDs on another machine epoch start cold and reject late work", async (t) => {
  const f = fixture(t);
  const old = f.scope(), other = f.scope("other");
  const stopOld = old.subscribe(listen);
  const stopOther = other.subscribe(listen);
  assert.deepEqual(f.requests.map((r) => r.project), ["p", "other"]);
  f.requests[0].reply.resolve(["host A"]);
  await Promise.resolve();
  assert.equal(other.getSnapshot().items, undefined);
  const reply = deferred<string[]>();
  const mutation = old.mutate(() => reply.promise);
  f.tick(5000);
  f.switchHost();
  const fresh = f.scope();
  assert.equal(fresh.getSnapshot().items, undefined);
  const stopFresh = fresh.subscribe(listen);
  reply.resolve(["late write"]);
  await mutation;
  f.requests[2].reply.resolve(["late list"]);
  await Promise.resolve();
  assert.equal(fresh.getSnapshot().items, undefined);
  await assert.rejects(old.mutate(() => assert.fail("sent a write to another host")), /machine/i);
  f.requests[3].reply.resolve(["host B"]);
  await Promise.resolve();
  assert.deepEqual(fresh.getSnapshot().items, ["host B"]);
  stopOld();
  stopOther();
  stopFresh();
});

test("the cache bounds idle projects while preserving mounted subscribers", async (t) => {
  const f = fixture(t);
  const pinned = f.scope("mounted");
  const stop = pinned.subscribe(listen);
  f.requests[0].reply.resolve(["mounted"]);
  await Promise.resolve();
  for (let i = 0; i < 33; i++) {
    const view = f.scope(String(i));
    const close = view.subscribe(listen);
    f.requests.at(-1)!.reply.resolve([String(i)]);
    await Promise.resolve();
    close();
  }
  assert.equal(f.scope("0").getSnapshot().items, undefined);
  assert.deepEqual(f.scope("32").getSnapshot().items, ["32"]);
  assert.deepEqual(pinned.getSnapshot().items, ["mounted"]);
  stop();
});

test("the workspace picker keeps current and live previews and leaves old ones in history", () => {
  const old = { isDefault: false, running: false, workspace: { services: [], reviewed: true, waiting: { previous: true } } };
  const latest = { ...old, isDefault: true };
  const running = { ...old, running: true };
  const starting = { ...old, workspace: { services: [{ state: "starting" }] } };
  const interrupted = { ...old, workspace: { services: [], preview: { pending: true } } };
  assert.deepEqual(currentWorkspaces([old, latest, running, starting, interrupted]), [latest, running, starting, interrupted]);
});
