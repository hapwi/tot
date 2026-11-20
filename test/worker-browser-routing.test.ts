import test from "node:test";
import assert from "node:assert/strict";
import { NativeMcp } from "../src/chat/native-mcp.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { nativeProjection } from "./fixtures/native-projection.ts";

test("a native project worker uses its accepted request's exact browser computer and fails closed on missing authority", async (t) => {
  const projection = nativeProjection();
  const values = new Map<string, unknown>([
    [
      "workers:work",
      [
        {
          threadId: projection.thread.id,
          projectId: projection.thread.projectId,
          environmentId: "tot-host",
          routingReceipt: "native-mcp:dispatch",
        },
      ],
    ],
    [
      "native-mcp:dispatch",
      {
        phase: "accepted",
        environmentId: "tot-host",
        source: { workId: "request" },
        native: { commandId: "command" },
        accepted: { threadId: projection.thread.id },
      },
    ],
    ["work-client:request", { browserClientId: "mac-browser", nativePreview: true }],
  ]);
  let liveClient: { clientId: string; nativePreview: boolean; browserClientId: string } | null =
    null;
  const chat = {
    store: {
      all: () => [{ id: "work" }],
      get: (key: string, fallback?: unknown) => values.get(key) ?? fallback,
      set: (key: string, value: unknown) => values.set(key, value),
    },
    engine: { workArea: { clientFor: () => liveClient } },
    rpc: { runtime: () => ({ environmentId: "tot-host" }) },
  } as unknown as T3ChatCoordinator;
  const native = new NativeMcp(chat);
  t.mock.method(native, "tools", async () => [{ name: "preview_status" }] as never);
  const calls: unknown[] = [];
  native.browsers = {
    call: async (client: string, thread: string) => {
      calls.push({ client, thread });
      return { content: [] };
    },
    callHost: async (thread: string, name: string, input: unknown) => {
      assert.equal(thread, projection.thread.id);
      assert.equal(name, "preview_status");
      assert.deepEqual(input, {});
      return { content: [] };
    },
  } as never;
  let checked = 0;
  const call = () =>
    native.projectBrowserCall(
      {},
      projection,
      "tot_browser_status",
      {},
      () => {},
      async () => {
        checked++;
      },
    );
  await call();
  assert.deepEqual(calls, [{ client: "mac-browser", thread: projection.thread.id }]);
  assert.equal(checked, 1);
  await assert.rejects(
    native.projectBrowserCall(
      {},
      projection,
      "tot_browser_status",
      {},
      () => {},
      async () => {
        values.set("work-client:request", {
          browserClientId: "linux-browser",
          nativePreview: true,
        });
      },
    ),
    /browser computer changed/,
  );
  values.set("work-client:request", {
    clientId: "mac-window",
    browserClientId: "disconnected:mac-window",
    nativePreview: true,
  });
  liveClient = { clientId: "other-window", nativePreview: true, browserClientId: "linux-browser" };
  await assert.rejects(call(), /unresolved/);
  await native.projectBrowserCall(
    {},
    projection,
    "tot_browser_status",
    { browserComputer: "workerHost" },
    () => {},
    async () => {},
  );
  liveClient = { clientId: "mac-window", nativePreview: true, browserClientId: "mac-browser" };
  await call();
  liveClient = null;
  await call();
  assert.deepEqual(calls.slice(1), [
    { client: "mac-browser", thread: projection.thread.id },
    { client: "mac-browser", thread: projection.thread.id },
  ]);
  values.set("stop:request", true);
  await assert.rejects(call(), /no unambiguous accepted browser computer/);
  values.delete("stop:request");
  values.set("native-mcp:dispatch", {
    phase: "accepted",
    environmentId: "external-t3",
    source: { workId: "request" },
    accepted: { threadId: projection.thread.id },
  });
  await assert.rejects(call(), /no unambiguous accepted browser computer/);
  assert.equal(
    calls.length,
    3,
    "unresolved, stopped and external executions never borrow another browser",
  );
});

test("phone requests select an available background desktop once, while native desktop requests keep their own browser", async (t) => {
  const projection = nativeProjection();
  const values = new Map<string, unknown>([
    [
      "workers:work",
      [
        {
          threadId: projection.thread.id,
          projectId: projection.thread.projectId,
          environmentId: "tot-host",
          routingReceipt: "native-mcp:dispatch",
        },
      ],
    ],
    [
      "native-mcp:dispatch",
      {
        phase: "accepted",
        environmentId: "tot-host",
        source: { workId: "phone-request" },
        native: { commandId: "command" },
        accepted: { threadId: projection.thread.id },
      },
    ],
    ["work-client:phone-request", { nativePreview: false }],
  ]);
  const chat = {
    store: {
      all: () => [{ id: "work" }],
      get: (key: string, fallback?: unknown) => values.get(key) ?? fallback,
      set: (key: string, value: unknown) => {
        values.set(key, value);
      },
    },
    rpc: { runtime: () => ({ environmentId: "tot-host" }) },
  } as unknown as T3ChatCoordinator;
  const native = new NativeMcp(chat);
  t.mock.method(native, "tools", async () => [{ name: "preview_status" }] as never);
  let available = "linux-host",
    connected = true,
    selections = 0;
  const calls: string[] = [];
  native.browsers = {
    backgroundClientId: () => {
      selections++;
      return available;
    },
    call: async (client: string) => {
      calls.push(client);
      if (client === "linux-host" && !connected)
        throw Error("The selected Linux browser is disconnected");
      return { content: [] };
    },
    callHost: async () => {
      throw Error("Do not substitute the separate host-browser profile");
    },
  } as never;
  const call = () =>
    native.projectBrowserCall(
      {},
      projection,
      "tot_browser_status",
      {},
      () => {},
      async () => {},
    );
  await call();
  assert.deepEqual(calls, ["linux-host"]);
  available = "mac";
  connected = false;
  await assert.rejects(call(), /selected Linux browser is disconnected/);
  assert.equal(
    selections,
    1,
    "an accepted browser selection cannot move an account action to another machine",
  );
  const receipt = values.get("native-mcp:dispatch") as { source: { workId: string } };
  receipt.source.workId = "new-phone-request";
  values.set("work-client:new-phone-request", { nativePreview: false });
  await call();
  assert.equal(calls.at(-1), "mac");
  values.set("work-client:new-phone-request", {
    nativePreview: true,
    browserClientId: "own-desktop",
  });
  await call();
  assert.equal(calls.at(-1), "own-desktop");
});

test("a project worker for an iPhone request uses only the host browser, and retries after it was offline", async (t) => {
  const projection = nativeProjection();
  const values = new Map<string, unknown>([
    [
      "workers:work",
      [
        {
          threadId: projection.thread.id,
          projectId: projection.thread.projectId,
          environmentId: "tot-host",
          routingReceipt: "native-mcp:dispatch",
        },
      ],
    ],
    [
      "native-mcp:dispatch",
      {
        phase: "accepted",
        environmentId: "tot-host",
        source: { workId: "iphone-request" },
        native: { commandId: "command" },
        accepted: { threadId: projection.thread.id },
      },
    ],
    // Written by WorkArea.bindRequest from the iPhone's input-client link.
    ["work-client:iphone-request", { clientId: "browserless:phone", nativePreview: false }],
  ]);
  const chat = {
    store: {
      all: () => [{ id: "work" }],
      get: (key: string, fallback?: unknown) => values.get(key) ?? fallback,
      set: (key: string, value: unknown) => {
        values.set(key, value);
      },
    },
    rpc: { runtime: () => ({ environmentId: "tot-host" }) },
  } as unknown as T3ChatCoordinator;
  const native = new NativeMcp(chat);
  t.mock.method(native, "tools", async () => [{ name: "preview_status" }] as never);
  let hostOnline = false;
  const requested: boolean[] = [];
  const calls: string[] = [];
  native.browsers = {
    backgroundClientId: (hostOnly: boolean) => {
      requested.push(hostOnly);
      if (!hostOnline) throw Error("The host computer's Tot browser is offline.");
      return "linux-host";
    },
    call: async (client: string) => {
      calls.push(client);
      return { content: [] };
    },
  } as never;
  const call = () =>
    native.projectBrowserCall(
      {},
      projection,
      "tot_browser_status",
      {},
      () => {},
      async () => {},
    );
  await assert.rejects(call(), /host computer's Tot browser is offline/);
  assert.equal(values.get("background-browser-route:iphone-request"), undefined);
  hostOnline = true;
  await call();
  await call();
  assert.deepEqual(requested, [true, true], "selected once after the retry succeeds");
  assert.deepEqual(calls, ["linux-host", "linux-host"]);
});
