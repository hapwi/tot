import test from "node:test";
import assert from "node:assert/strict";
import { SharedBrowsers } from "../web/src/lib/browser/store.ts";
import {
  browserKey,
  externalBrowserAddress,
  type BrowserTab,
  type BrowserEvent,
} from "../web/src/lib/browser/types.ts";
import type { ChatRpc } from "../web/src/lib/chat/rpc.ts";

const tab = (threadId = "parent", tabId = "tab"): BrowserTab => ({
  threadId,
  tabId,
  runtime: "server",
  navStatus: { _tag: "Idle" },
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-10-23T00:00:00Z",
});
const event = (snapshot: BrowserTab, revision: number, serverEpoch = "one"): BrowserEvent => ({
  type: "opened",
  threadId: snapshot.threadId,
  tabId: snapshot.tabId,
  snapshot,
  serverEpoch,
  revision,
  createdAt: snapshot.updatedAt,
});
const tick = () => new Promise((resolve) => setImmediate(resolve));
test("remote clients keep host loopback pages inside the shared browser", () => {
  assert.equal(
    externalBrowserAddress("http://localhost:3000", "https://haplinux.example.ts.net"),
    false,
  );
  assert.equal(externalBrowserAddress("http://127.0.0.1:3000", "http://127.0.0.1:4317"), true);
  assert.equal(
    externalBrowserAddress("http://haplinux:3000", "https://haplinux.example.ts.net"),
    true,
  );
  assert.equal(
    externalBrowserAddress("https://example.com", "https://haplinux.example.ts.net"),
    true,
  );
});
function fixture(t: test.TestContext) {
  let list: (id: string) => Promise<unknown> = async () => ({
    sessions: [],
    serverEpoch: "one",
    revision: 0,
  });
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const rpc = {
    request: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      if (name === "preview.list") return list(String(args.threadId));
      if (name === "preview.open") return tab();
      return {};
    },
    subscribe: () => ({ cancel() {}, done: new Promise(() => {}) }),
  } as unknown as ChatRpc;
  const store = new SharedBrowsers("tot-environment", "parent", rpc);
  store.start();
  t.after(() => store.stop());
  return {
    store,
    calls,
    list: (next: typeof list) => {
      list = next;
    },
  };
}
test("shared tabs retain exact environment/thread identity and exclude unrelated events", async (t) => {
  const f = fixture(t);
  await tick();
  f.store.receive(event(tab(), 1));
  f.store.receive(event(tab("other"), 2));
  assert.equal(f.store.getState().tabs.length, 1);
  f.store.allowThreads(["child"]);
  await tick();
  f.store.receive(event(tab("child"), 3));
  assert.equal(f.store.getState().tabs.length, 2);
  assert.notEqual(f.store.key(tab()), f.store.key(tab("child")));
  assert.notEqual(f.store.key(tab()), browserKey("regular-t3", "parent", "tab"));
  await f.store.close(f.store.key(tab("child")));
  assert.deepEqual(f.calls.at(-1), {
    name: "preview.close",
    args: { threadId: "child", tabId: "tab" },
  });
  assert.equal(f.store.getState().tabs[0].threadId, "parent");
  await assert.rejects(f.store.refresh("unrelated"), /outside/);
});
test("slow lists cannot overwrite newer browser events or a restarted subscription", async (t) => {
  const f = fixture(t);
  await tick();
  let resolve!: (value: unknown) => void;
  f.list(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const old = f.store.refresh();
  f.store.receive(event(tab("parent", "new"), 5));
  resolve({ sessions: [tab()], serverEpoch: "one", revision: 1 });
  await old;
  assert.equal(f.store.getState().tabs[0].tabId, "new");
  const stale = f.store.refresh();
  const staleReply = resolve;
  f.store.stop();
  f.list(async () => ({ sessions: [tab("parent", "restart")], serverEpoch: "two", revision: 1 }));
  f.store.start();
  await tick();
  staleReply({ sessions: [tab()], serverEpoch: "one", revision: 100 });
  await stale;
  assert.equal(f.store.getState().tabs[0].tabId, "restart");
});
test("browser opening is one native mutation and discovers the accepted shared tab", async (t) => {
  const f = fixture(t);
  await tick();
  f.list(async () => ({ sessions: [tab()], serverEpoch: "one", revision: 1 }));
  await f.store.open("http://127.0.0.1:3000");
  assert.deepEqual(f.calls.find((call) => call.name === "preview.open")?.args, {
    threadId: "parent",
    runtime: "server",
    profileId: "default",
    reveal: true,
    url: "http://127.0.0.1:3000",
  });
  assert.equal(f.store.getState().tabs.length, 1);
  assert.equal(f.calls.filter((call) => call.name === "preview.open").length, 1);
});

test("web browser lists and events do not import another desktop's tabs", async (t) => {
  const f = fixture(t);
  await tick();
  const local = { ...tab("parent", "mac"), desktopRequired: true };
  f.store.receive(event(local, 1));
  assert.equal(f.store.getState().tabs.length, 0);
  f.list(async () => ({
    sessions: [local, tab("parent", "host")],
    serverEpoch: "one",
    revision: 2,
  }));
  await f.store.refresh();
  assert.deepEqual(
    f.store.getState().tabs.map((t) => t.tabId),
    ["host"],
  );
});

test("a disconnected subscription cannot resurrect a closed tab with a late list", async (t) => {
  let end!: () => void;
  let reply!: (value: unknown) => void;
  const rpc = {
    request: () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
    subscribe: () => ({
      cancel() {},
      done: new Promise<void>((resolve) => {
        end = resolve;
      }),
    }),
  } as unknown as ChatRpc;
  const store = new SharedBrowsers("host", "parent", rpc);
  t.after(() => store.stop());
  store.start();
  end();
  await tick();
  reply({ sessions: [tab()], serverEpoch: "one", revision: 0 });
  await tick();
  assert.equal(store.getState().connected, false);
  assert.deepEqual(store.getState().tabs, []);
});

test("one thread's server epoch change refreshes the other threads instead of clearing them", async (t) => {
  const f = fixture(t);
  await tick();
  f.store.allowThreads(["child"]);
  await tick();
  f.store.receive(event(tab("parent", "keep"), 1));
  f.store.receive(event(tab("child", "also"), 1));
  assert.deepEqual(
    f.store
      .getState()
      .tabs.map((item) => item.tabId)
      .sort(),
    ["also", "keep"],
  );
  const listed: string[] = [];
  f.list(async (id) => {
    listed.push(id);
    return {
      sessions: [tab(id, id === "child" ? "fresh-child" : "fresh-parent")],
      serverEpoch: "two",
      revision: 4,
    };
  });
  const published: number[] = [];
  const unsubscribe = f.store.subscribe(() => published.push(f.store.getState().tabs.length));
  t.after(unsubscribe);
  f.store.receive(event(tab("parent", "next"), 2, "two"));
  await tick();
  await tick();
  assert.deepEqual(listed, ["child"]);
  assert.deepEqual(
    f.store
      .getState()
      .tabs.map((item) => item.tabId)
      .sort(),
    ["fresh-child", "next"],
  );
  assert.equal(published.includes(0), false);
});

test("host and remote clients share exact tabs and reconcile closure after reconnect without opening replacements", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let sessions = [tab("parent", "shared")];
  let revision = 1;
  const streams: { event: (event: BrowserEvent) => void; end: () => void }[] = [];
  const mutations: string[] = [];
  const rpc = {
    request: async (name: string) => {
      if (name !== "preview.list") mutations.push(name);
      return { sessions, revision, serverEpoch: "one" };
    },
    subscribe: (_name: string, _args: unknown, event: (event: BrowserEvent) => void) => ({
      cancel() {},
      done: new Promise<void>((end) => streams.push({ event, end })),
    }),
  } as unknown as ChatRpc;
  const host = new SharedBrowsers("host", "parent", rpc);
  const remote = new SharedBrowsers("host", "parent", rpc);
  t.after(() => {
    host.stop();
    remote.stop();
  });
  host.start();
  remote.start();
  await tick();
  assert.deepEqual(host.getState().tabs, [tab("parent", "shared")]);
  assert.deepEqual(remote.getState().tabs, host.getState().tabs);
  assert.equal(host.key(host.getState().tabs[0]), remote.key(remote.getState().tabs[0]));
  streams[1].end();
  await tick();
  sessions = [];
  revision++;
  const closed = {
    type: "closed",
    threadId: "parent",
    tabId: "shared",
    serverEpoch: "one",
    revision,
    createdAt: "now",
  } as BrowserEvent;
  streams[0].event(closed);
  t.mock.timers.tick(1500);
  await tick();
  assert.equal(remote.getState().connected, true);
  assert.deepEqual(remote.getState().tabs, []);
  streams[1].event(event(tab("parent", "retired"), 100));
  assert.deepEqual(remote.getState().tabs, host.getState().tabs);
  assert.deepEqual(mutations, []);
});
