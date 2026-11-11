import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

type Row = { id: string; role: "assistant"; text: string };
type PageBody = { messages: Row[]; hasOlder: boolean; cursor: string | null };
type PendingPage = {
  signal: AbortSignal | undefined;
  finish: (page: PageBody) => void;
  fail: (error: unknown) => void;
};

const row = (id: string): Row => ({ id, role: "assistant", text: id });

test("loadEarlier keeps a matching page and drops a stale one without sticking loading", async (t) => {
  const pendingPages: PendingPage[] = [];
  let delta: { rev: number; history: { hasOlder: boolean; cursor: string | null } } | null = null;
  let snap = {
    rev: 1,
    messages: [row("w1"), row("w2")],
    work: [],
    knowledge: [],
    pullRequests: [],
    releases: [],
    pendingInputs: [],
    history: { hasOlder: true, cursor: "c1" as string | null },
  };
  const fixture = {
    getJson(path: string, init: RequestInit | undefined, ApiError: new (message: string, status: number) => Error) {
      if (path.startsWith("/api/state/delta")) {
        if (!delta) throw new ApiError("no delta", 404);
        return delta;
      }
      if (path.startsWith("/api/messages")) {
        return new Promise((resolvePage, reject) => {
          const signal = init?.signal ?? undefined;
          let settled = false;
          const finish = (page: PageBody) => {
            if (settled) return;
            settled = true;
            resolvePage(page);
          };
          const fail = (error: unknown) => {
            if (settled) return;
            settled = true;
            reject(error);
          };
          signal?.addEventListener("abort", () => fail(new DOMException("The operation was aborted.", "AbortError")), { once: true });
          pendingPages.push({ signal, finish, fail });
        });
      }
      if (path.startsWith("/api/state")) return snap;
      throw new Error(`unexpected ${path}`);
    },
  };
  Reflect.set(globalThis, "__totEarlierPage", fixture);
  const module = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "@/lib/api")
        return next(
          module(
            "export class ApiError extends Error { constructor(message, status) { super(message); this.status = status; } } export const getJson = (path, init) => globalThis.__totEarlierPage.getJson(path, init, ApiError); export const post = async () => ({}); export const isConnected = () => true;",
          ),
          context,
        );
      if (specifier === "@/hooks/use-outgoing-messages")
        return next(
          module("export class Outbox { entries = []; pending() { return []; } prune() {} } export const outgoingEcho = () => null;"),
          context,
        );
      if (specifier === "@/lib/machines")
        return next(
          module("export const canUseNativeClient = () => false; export const subscribeChanges = () => () => {}; export const machineStorageKey = (key) => key;"),
          context,
        );
      if (specifier === "@/lib/native-bootstrap")
        return next(module("export const openNativeConversation = async () => null;"), context);
      if (specifier === "@/lib/act-as") return next(module("export const refreshPersonas = () => {};"), context);
      if (specifier.startsWith("@/"))
        return next(pathToFileURL(resolve("web/src", `${specifier.slice(2)}.ts`)).href, context);
      return next(specifier, context);
    },
  });
  const globals = ["window", "document"] as const;
  const previous = globals.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { hidden: false });
  Object.defineProperty(globalThis, "window", { configurable: true, value: win });
  Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
  t.after(() => {
    hook.deregister();
    Reflect.deleteProperty(globalThis, "__totEarlierPage");
    globals.forEach((key, index) => {
      const prior = previous[index];
      if (prior) Object.defineProperty(globalThis, key, prior);
      else Reflect.deleteProperty(globalThis, key);
    });
  });

  const { TotStore: Store, acceptEarlierPage } = await import("../web/src/state/tot-store.ts");
  assert.equal(
    acceptEarlierPage({
      requestedGeneration: 4,
      requestedCursor: "c1",
      currentGeneration: 4,
      currentCursor: "c1",
    }),
    true,
  );
  assert.equal(
    acceptEarlierPage({
      requestedGeneration: 4,
      requestedCursor: "c1",
      currentGeneration: 5,
      currentCursor: "c1",
    }),
    false,
  );
  assert.equal(
    acceptEarlierPage({
      requestedGeneration: 4,
      requestedCursor: "c1",
      currentGeneration: 4,
      currentCursor: "c2",
    }),
    false,
  );
  assert.equal(
    acceptEarlierPage({
      requestedGeneration: 4,
      requestedCursor: "c1",
      currentGeneration: 4,
      currentCursor: null,
    }),
    false,
  );

  const ids = (store: { getState(): { messages: { id: string; text: string }[] } }) =>
    store.getState().messages.map((message) => message.id);
  const loaded = async () => {
    pendingPages.length = 0;
    delta = null;
    snap = {
      rev: 1,
      messages: [row("w1"), row("w2")],
      work: [],
      knowledge: [],
      pullRequests: [],
      releases: [],
      pendingInputs: [],
      history: { hasOlder: true, cursor: "c1" },
    };
    const store = new Store();
    t.after(() => store.stop());
    await store.refresh();
    assert.deepEqual(ids(store), ["w1", "w2"]);
    assert.equal(store.getState().history.cursor, "c1");
    assert.equal(store.getState().history.loading, false);
    return store;
  };
  const settled = (pending: Promise<void>) =>
    Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("history.loading stuck")), 500)),
    ]);

  {
    const store = await loaded();
    const pending = store.loadEarlier();
    const page = pendingPages[0];
    assert.ok(page);
    page.finish({ messages: [row("o1"), row("w1")], hasOlder: true, cursor: "c0" });
    await settled(pending);
    assert.deepEqual(ids(store), ["o1", "w1", "w2"]);
    assert.equal(store.getState().messages[1].text, "w1");
    assert.equal(store.getState().history.loading, false);
    assert.equal(store.getState().history.error, null);
    assert.equal(store.getState().history.cursor, "c0");
    assert.equal(store.getState().history.hasOlder, true);
  }

  {
    const store = await loaded();
    const pending = store.loadEarlier();
    assert.equal(store.getState().history.loading, true);
    delta = { rev: 2, history: { hasOlder: true, cursor: "c2" } };
    await store.refresh();
    assert.equal(store.getState().history.cursor, "c2");
    assert.equal(store.getState().history.loading, true);
    pendingPages[0].finish({ messages: [row("stale")], hasOlder: true, cursor: "c0" });
    await settled(pending);
    assert.deepEqual(ids(store), ["w1", "w2"]);
    assert.equal(store.getState().history.loading, false);
    assert.equal(store.getState().history.error, null);
    assert.equal(store.getState().history.cursor, "c2");
  }

  {
    const store = await loaded();
    const pending = store.loadEarlier();
    pendingPages[0].finish({ messages: [row("stale")], hasOlder: false, cursor: null });
    store.stop();
    await settled(pending);
    assert.deepEqual(ids(store), ["w1", "w2"]);
    assert.equal(store.getState().history.loading, false);
    assert.equal(store.getState().history.error, null);
    assert.equal(store.getState().history.cursor, "c1");
  }

  {
    const store = await loaded();
    const pending = store.loadEarlier();
    delta = { rev: 2, history: { hasOlder: true, cursor: "c2" } };
    await store.refresh();
    pendingPages[0].fail(new Error("The page failed."));
    await settled(pending);
    assert.deepEqual(ids(store), ["w1", "w2"]);
    assert.equal(store.getState().history.loading, false);
    assert.equal(store.getState().history.error, null);
    assert.equal(store.getState().history.cursor, "c2");
  }

  {
    const store = await loaded();
    const pending = store.loadEarlier();
    pendingPages[0].fail(new Error("The page failed."));
    await settled(pending);
    assert.deepEqual(ids(store), ["w1", "w2"]);
    assert.equal(store.getState().history.loading, false);
    assert.equal(store.getState().history.error, "The page failed.");
    assert.equal(store.getState().history.cursor, "c1");
  }

  {
    pendingPages.length = 0;
    const store = new Store();
    t.after(() => store.stop());
    store.start();
    await store.refresh();
    assert.equal(store.getState().history.cursor, "c1");
    assert.equal(store.getState().error, null);
    const pending = store.loadEarlier();
    const signal = pendingPages[0]?.signal;
    assert.ok(signal);
    assert.equal(signal.aborted, false);
    store.stop();
    assert.equal(signal.aborted, true);
    await settled(pending);
    assert.deepEqual(ids(store), ["w1", "w2"]);
    assert.equal(store.getState().history.loading, false);
    assert.equal(store.getState().history.error, null);
  }
});
