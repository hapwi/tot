import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import type { HostUpdateNotice } from "../src/shared/host-update.ts";

test("reopening retries an unfinished native bootstrap and renews authorization even with cached shell state", async (t) => {
  const shell = {
    harnessPending: true,
    instanceId: "existing",
    coordinator: {
      backend: "tot-t3",
      session: { environmentId: "host", threadId: "existing-thread" },
    },
    messages: [],
    work: [],
    knowledge: [],
    pullRequests: [],
    releases: [],
    pendingInputs: [],
  };
  let metadataReads = 0,
    failMetadata = false;
  const liveCallbacks: ((live: boolean) => void)[] = [];
  const updateCallbacks: ((notice: HostUpdateNotice) => void)[] = [];
  let bootstraps = 0,
    streams = 0,
    cancelled = 0,
    stallMetadata = false,
    metadataCancelled = 0;
  const fixture = {
    async bootstrap(signal: AbortSignal) {
      if (++bootstraps === 1)
        return new Promise((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () => {
              cancelled++;
              reject(new DOMException("retired bootstrap", "AbortError"));
            },
            { once: true },
          ),
        );
      return shell;
    },
    getJson: async (_path: string, options: RequestInit) => {
      metadataReads++;
      if (failMetadata) throw new Error("Metadata connection failed");
      if (stallMetadata)
        return new Promise((_resolve, reject) =>
          options.signal!.addEventListener(
            "abort",
            () => {
              metadataCancelled++;
              stallMetadata = false;
              reject(new DOMException("retired metadata", "AbortError"));
            },
            { once: true },
          ),
        );
      return {
        ...shell,
        harnessPending: false,
        discovery: { projects: [{ id: "project" }] },
        work: [{ id: "task", status: "running" }],
      };
    },
    subscribeChanges: (
      _change: unknown,
      live: (live: boolean) => void,
      _thread: unknown,
      _native: unknown,
      _terminals: unknown,
      onUpdate: (notice: HostUpdateNotice) => void,
    ) => {
      streams++;
      liveCallbacks.push(live);
      updateCallbacks.push(onUpdate);
      queueMicrotask(() => live(true));
      return () => live(false);
    },
  };
  Reflect.set(globalThis, "__totForegroundFixture", fixture);
  const module = (text: string) => `data:text/javascript,${encodeURIComponent(text)}`;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "@/lib/native-bootstrap")
        return next(
          module("export const openNativeConversation=globalThis.__totForegroundFixture.bootstrap"),
          context,
        );
      if (specifier === "@/lib/act-as")
        return next(module("export const refreshPersonas=()=>{}"), context);
      if (specifier === "@/lib/api")
        return next(
          module(
            "export const getJson=globalThis.__totForegroundFixture.getJson;export const post=async()=>({});export const isConnected=()=>true;export class ApiError extends Error{}",
          ),
          context,
        );
      if (specifier === "@/lib/machines")
        return next(
          module(
            "export const currentMachine=()=>null;export const canUseNativeClient=()=>true;export const subscribeChanges=globalThis.__totForegroundFixture.subscribeChanges;export const machineStorageKey=k=>k",
          ),
          context,
        );
      if (specifier === "@/lib/work-area-client")
        return next(module("export const messageClientToken=()=> 'fixture'"), context);
      if (specifier.startsWith("@/"))
        return next(pathToFileURL(resolve("web/src", `${specifier.slice(2)}.ts`)).href, context);
      return next(specifier, context);
    },
    load(url, context, next) {
      const loaded = next(url, context);
      if (url.endsWith("/hooks/use-outgoing-messages.ts"))
        return {
          ...loaded,
          format: "module",
          source: stripTypeScriptTypes(String(loaded.source)),
        };
      return loaded;
    },
  });
  const globals = ["window", "document", "localStorage"] as const;
  const previous = globals.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  const win = new EventTarget(),
    doc = Object.assign(new EventTarget(), { hidden: false });
  const values = new Map<string, string>([["tot:draft", "Retained unsent draft"]]);
  Object.defineProperty(globalThis, "window", { configurable: true, value: win });
  Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
  t.after(() => {
    hook.deregister();
    Reflect.deleteProperty(globalThis, "__totForegroundFixture");
    globals.forEach((key, index) =>
      previous[index]
        ? Object.defineProperty(globalThis, key, previous[index]!)
        : Reflect.deleteProperty(globalThis, key),
    );
  });
  const { TotStore } = await import("../web/src/state/tot-store.ts");
  const store = new TotStore();
  t.after(() => store.stop());
  store.start();
  assert.equal(store.getState().loaded, false);
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  win.dispatchEvent(new Event("pageshow"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(cancelled, 1);
  assert.equal(bootstraps, 2);
  assert.equal(store.getState().loaded, true);
  assert.equal(store.getState().meta?.coordinator?.session?.threadId, "existing-thread");
  assert.equal(metadataReads, 1, "initial stream opening must share the startup metadata read");
  const loaded = store.getState();
  const resets: string[] = [];
  const unsubscribe = store.subscribe(() => {
    const current = store.getState();
    if (current.meta?.harnessPending || !current.work.length || !current.meta?.discovery)
      resets.push("loaded content replaced by bootstrap shell");
  });
  t.after(unsubscribe);
  stallMetadata = true;
  const suspendedRead = store.refresh();
  win.dispatchEvent(new Event("online"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  await suspendedRead;
  assert.equal(bootstraps, 3, "cached state must not bypass cookie renewal");
  assert.equal(streams, 2);
  assert.deepEqual(resets, [], "foreground authorization must not reset loaded UI");
  assert.equal(store.getState().work, loaded.work);
  assert.equal(store.getState().meta?.discovery, loaded.meta?.discovery);
  assert.equal(metadataCancelled, 1, "a frozen metadata read cannot hold the new foreground sync");
  assert.equal(values.get("tot:draft"), "Retained unsent draft");
  assert.equal(store.getState().error, null);
  const stable = store.getState();
  await store.refresh();
  assert.equal(
    store.getState(),
    stable,
    "unchanged refreshes must retain the whole state identity",
  );
  failMetadata = true;
  await store.refresh();
  assert.equal(store.getState().error, "Metadata connection failed");
  assert.equal(store.getState().work, loaded.work);
  failMetadata = false;
  await store.refresh();
  assert.equal(store.getState().error, null);
  const recovered = store.getState();
  liveCallbacks[0](false);
  assert.equal(
    store.getState(),
    recovered,
    "retired transport callbacks cannot change the current connection",
  );
  liveCallbacks[1](false);
  assert.equal(store.getState().live, false, "real disconnections remain visible");
  const updating = {
    instanceId: "existing",
    request: { id: "phone-update", phase: "installing", version: "0.2.0" },
  } as const;
  updateCallbacks[1](updating);
  assert.equal(store.getState().hostUpdate?.request?.phase, "installing");
  liveCallbacks[1](true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(store.getState().live, true);
  assert.equal(streams, 2, "reconnect must not add a second subscription");
  const complete = { ...updating, request: { ...updating.request, phase: "completed" } } as const;
  updateCallbacks[1]({ ...complete, instanceId: "another-host" });
  assert.equal(store.getState().hostUpdate?.request?.phase, "installing");
  updateCallbacks[1](complete);
  await store.refresh();
  assert.equal(
    store.getState().hostUpdate?.request?.phase,
    "completed",
    "HTTP is not chat readiness",
  );
  store.finishHostUpdate(complete);
  updateCallbacks[1](updating); // A slower Settings read must not resurrect this receipt.
  assert.equal(store.getState().hostUpdate, null);
  assert.deepEqual(resets, []);
});
