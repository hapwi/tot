import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerResponse } from "node:http";
import { Store } from "../src/store.ts";
import { DesktopBrowsers } from "../src/desktop-browser.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import type { WorkClientAccess } from "../src/shared/work-area.ts";
import { readBrowserLines } from "../src/shared/browser-transport.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-device-browser-"));
  const store = new Store(directory);
  t.after(() => {
    store.db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const requests: { name: string; input: Record<string, unknown> }[] = [];
  const sessions: { tabId: string }[] = [];
  const chat = {
    rpc: {
      request: async (name: string, input: Record<string, unknown>) => {
        requests.push({ name, input });
        if (name === "preview.list") return { sessions };
        const tab = { tabId: randomUUID() };
        sessions.push(tab);
        return tab;
      },
    },
  } as unknown as T3ChatCoordinator;
  const browsers = new DesktopBrowsers(store, chat);
  const access = (deviceId: string) => ({ device: { deviceId } }) as WorkClientAccess;
  const response = () => {
    const frames: Record<string, unknown>[] = [];
    const res = Object.assign(new EventEmitter(), {
      destroyed: false,
      writableLength: 0,
      writeHead() {},
      write(line: string) {
        frames.push(JSON.parse(line));
        return true;
      },
      destroy() {
        this.destroyed = true;
        (this as any).emit("close");
      },
    });
    t.after(() => res.destroy());
    return { res: res as unknown as ServerResponse, frames };
  };
  const runtime = response();
  browsers.attachRuntime(runtime.res);
  const connect = (deviceId: string) => {
    const auth = access(deviceId),
      instanceId = randomUUID();
    const { clientId } = browsers.register({ instanceId }, auth);
    assert.equal(browsers.register({ instanceId }, auth).clientId, clientId);
    const stream = response();
    browsers.attachClient(clientId, auth, stream.res);
    return { clientId, auth, ...stream };
  };
  return { browsers, requests, runtime, connect, store };
}

test("desktop browser routes automation to its exact owner, reuses a local tab, and fails closed on disconnect", async (t) => {
  const { browsers, requests, runtime, connect } = fixture(t);
  const mac = connect("mac"),
    linux = connect("linux");
  const tab = await browsers.open(mac.clientId, "parent", {
    localTabId: "local-1",
    url: "https://example.com",
  });
  assert.equal(requests[0]?.input.desktopRequired, true);
  assert.equal(
    (await browsers.open(mac.clientId, "parent", { localTabId: "local-1" })).tabId,
    tab.tabId,
  );
  assert.equal(requests.filter((r) => r.name === "preview.open").length, 1);
  await assert.rejects(
    browsers.event(linux.clientId, linux.auth, { type: "attached", ...tab }),
    /another device/,
  );
  assert.throws(() => browsers.client(mac.clientId, linux.auth), /not registered/);
  await browsers.event(mac.clientId, mac.auth, { type: "attached", ...tab });
  browsers.command({
    type: "cdp",
    threadId: tab.threadId,
    tabId: tab.tabId,
    message: "local only",
  });
  assert.equal(mac.frames.at(-1)?.message, "local only");
  assert.equal(
    linux.frames.some((f) => f.type === "cdp"),
    false,
  );
  const invoke = async () => ({
    content: [{ type: "text", text: JSON.stringify({ tabs: [tab, { tabId: "other-device" }] }) }],
  });
  const result = await browsers.call(mac.clientId, "parent", "preview_status", {}, invoke);
  assert.equal(JSON.parse(result.content![0]!.text as string).tabs.length, 1);
  await assert.rejects(
    browsers.call(linux.clientId, "parent", "preview_snapshot", { tabId: tab.tabId }, invoke),
    /requesting computer/,
  );
  await assert.rejects(
    browsers.call(mac.clientId, "child", "preview_snapshot", { tabId: tab.tabId }, invoke),
    /requesting computer/,
  );
  mac.res.destroy();
  assert.equal(runtime.frames.at(-1)?.type, "detached");
  await assert.rejects(
    browsers.open(mac.clientId, "parent", { url: "https://example.org" }),
    /disconnected/,
  );
  assert.equal(requests.filter((r) => r.name === "preview.open").length, 1);
});

test("tab management references require the same device, connection, request and explicit authorization", async (t) => {
  const { browsers, connect, requests } = fixture(t);
  const mac = connect("mac"), linux = connect("linux");
  const original = mac.res.write.bind(mac.res);
  const commands: Record<string, unknown>[] = [];
  t.mock.method(mac.res, "write", ((line: string) => {
    original(line);
    const command = JSON.parse(line);
    if (command.type === "manage-tabs") {
      commands.push(command);
      queueMicrotask(() => void browsers.event(mac.clientId, mac.auth, {
        type: "managed-tabs", requestId: command.requestId,
        result: command.operation === "list"
          ? { tabs: [{ localTabId: "persona-page", url: "https://login:password@sleeper.com/private?account=secret" }] }
          : { status: "closed" },
      }));
    }
    return true;
  }) as typeof mac.res.write);
  const list = async () => {
    const value = await browsers.manage(mac.clientId, "tot", "preview_list", {}, () => {}, "request-one");
    assert.doesNotMatch(JSON.stringify(value), /password|private|secret|login/);
    const tabs = (value.structuredContent as { tabs: { tabRef: string; site: string }[] }).tabs;
    assert.equal(tabs[0]!.site, "https://sleeper.com");
    return tabs[0]!.tabRef;
  };
  let tabRef = await list();
  await assert.rejects(browsers.manage(mac.clientId, "tot", "preview_close", { tabRef }, () => {}, "request-one"), /authorization/);
  await assert.rejects(browsers.manage(linux.clientId, "tot", "preview_close", { tabRef, userAuthorized: true }, () => {}, "request-one"), /stale/);
  await assert.rejects(browsers.manage(mac.clientId, "persona", "preview_close", { tabRef, userAuthorized: true }, () => {}, "request-one"), /stale/);
  await assert.rejects(browsers.manage(mac.clientId, "tot", "preview_close", { tabRef, userAuthorized: true }, () => {}, "request-two"), /stale/);
  await assert.rejects(browsers.manage(mac.clientId, "tot", "preview_close", { tabRef, userAuthorized: true }, () => { throw Error("Stopped"); }, "request-one"), /Stopped/);
  assert.equal(commands.length, 1, "rejected operations never reach the device");
  const old = tabRef;
  tabRef = await list();
  await assert.rejects(browsers.manage(mac.clientId, "tot", "preview_close", { tabRef: old, userAuthorized: true }, () => {}, "request-one"), /stale/);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(60001);
  await assert.rejects(browsers.manage(mac.clientId, "tot", "preview_close", { tabRef, userAuthorized: true }, () => {}, "request-one"), /stale/);
  tabRef = await list();
  const replacement = Object.assign(new EventEmitter(), {
    destroyed: false, writableLength: 0, writeHead() {}, write() { return true; },
    destroy(this: EventEmitter & { destroyed: boolean }) { this.destroyed = true; this.emit("close"); },
  });
  browsers.attachClient(mac.clientId, mac.auth, replacement as never);
  t.after(() => replacement.destroy());
  await assert.rejects(browsers.manage(mac.clientId, "tot", "preview_close", { tabRef, userAuthorized: true }, () => {}, "request-one"), /stale/);
  replacement.destroy();
  await assert.rejects(browsers.manage(mac.clientId, "tot", "preview_list", {}, () => {}, "request-one"), /disconnected/);
  await assert.rejects(browsers.manage(null, "tot", "preview_list", {}, () => {}, "request-one"), /require Tot Desktop/);
  assert.equal(requests.length, 0, "management never borrows another browser or opens a replacement");
});

test("a compound browser target preserves a completed action but rejects observation after disconnect", async (t) => {
  const { browsers, requests, connect } = fixture(t);
  const mac = connect("mac");
  const tab = await browsers.open(mac.clientId, "parent", { localTabId: "local-1" });
  await browsers.event(mac.clientId, mac.auth, { type: "attached", ...tab });
  const before = requests.length;
  const target = await browsers.pin(mac.clientId, "parent", tab.tabId);
  const calls: string[] = [];
  const invoke = async (operation: string) => {
    calls.push(operation);
    mac.res.destroy();
    return { structuredContent: { completed: true } };
  };
  const action = await target.run("preview_click", {}, invoke);
  assert.equal((action.structuredContent as any)?.completed, true);
  await assert.rejects(target.run("preview_snapshot", {}, invoke), /disconnected/);
  assert.deepEqual(calls, ["preview_click"]);
  assert.equal(
    requests.length,
    before,
    "a device target does not need another backend tab/status lookup",
  );
});

test("open waits for the attached page's backend status without creating another page or replaying navigation", async (t) => {
  const { browsers, connect, requests } = fixture(t);
  const mac = connect("mac");
  const pending = browsers.call(mac.clientId, "parent", "preview_open", { url: "https://example.com" }, async (name, input) => {
    calls.push({ name, input });
    return { structuredContent: { available: calls.length > 1, tabId: input.tabId, tabs: [] }, content: [] };
  });
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  await new Promise<void>((resolve) => setImmediate(resolve));
  const frame = mac.frames.find((frame) => frame.type === "open")!;
  await browsers.event(mac.clientId, mac.auth, { type: "attached", threadId: "parent", tabId: frame.tabId, localTabId: "local-page" });
  const result = await pending;
  assert.equal((result.structuredContent as any)?.available, true);
  assert.equal(requests.filter((request) => request.name === "preview.open").length, 1);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.name === "preview_status" && call.input.tabId === frame.tabId));
});

test("a restarted desktop's confirmed missing page does not block implicit status or a fresh open", async (t) => {
  for (const operation of ["preview_status", "preview_open", "preview_snapshot"] as const) {
    const { browsers, connect, requests } = fixture(t);
    const mac = connect("mac");
    const old = await browsers.open(mac.clientId, "parent", { localTabId: "previous-app-page" });
    const calls: string[] = [];
    const pending = browsers.call(mac.clientId, "parent", operation,
      operation === "preview_open" ? { url: "https://example.com" } : {},
      async (name) => { calls.push(name); return { content: [], structuredContent: { available: true } }; });
    const rejected = operation === "preview_snapshot"
      ? assert.rejects(pending, /tab or connection changed/) : undefined;
    await new Promise<void>((resolve) => setImmediate(resolve));
    // The device reports that this exact saved page is absent, without a disconnect.
    await browsers.event(mac.clientId, mac.auth, { type: "closed", ...old });
    if (operation === "preview_open") {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const opened = mac.frames.filter((frame) => frame.type === "open").at(-1)!;
      assert.notEqual(opened.tabId, old.tabId);
      assert.equal(opened.url, "https://example.com");
      await browsers.event(mac.clientId, mac.auth, { type: "attached", threadId: "parent",
        tabId: opened.tabId, localTabId: "fresh-page" });
      await pending;
      assert.deepEqual(calls, ["preview_status"]);
      assert.equal(requests.filter((request) => request.name === "preview.open").length, 2);
    } else if (operation === "preview_status") {
      const value = await pending;
      assert.equal((value.structuredContent as any)?.tabId, null);
      assert.equal((value.structuredContent as any)?.available, true);
      assert.deepEqual(calls, []);
    } else await rejected;
  }
});

test("closing a newly requested page before attachment never replays open", async (t) => {
  const { browsers, connect, requests } = fixture(t);
  const mac = connect("mac");
  const pending = browsers.call(mac.clientId, "parent", "preview_open", { url: "https://example.com" },
    async () => { throw Error("No operation should run"); });
  const rejected = assert.rejects(pending, /tab or connection changed/);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const frame = mac.frames.find((frame) => frame.type === "open")!;
  await browsers.event(mac.clientId, mac.auth, { type: "closed", threadId: "parent", tabId: frame.tabId });
  await rejected;
  assert.equal(requests.filter((request) => request.name === "preview.open").length, 1);
});

test("disconnect during backend readiness never retries an open or changes computers", async (t) => {
  const { browsers, connect, requests } = fixture(t);
  const mac = connect("mac");
  const tab = await browsers.open(mac.clientId, "parent", { localTabId: "local-page" });
  await browsers.event(mac.clientId, mac.auth, { type: "attached", ...tab });
  let reads = 0;
  await assert.rejects(browsers.call(mac.clientId, "parent", "preview_status", {}, async () => {
    reads++;
    mac.res.destroy();
    return { content: [{ type: "text", text: JSON.stringify({ available: false }) }] };
  }), /disconnected/);
  assert.equal(reads, 1);
  assert.equal(requests.filter((request) => request.name === "preview.open").length, 1);
});

test("pin reattaches one known detached tab without a blank page or a second open", async (t) => {
  const { browsers, requests, connect } = fixture(t);
  const mac = connect("mac");
  const tab = await browsers.open(mac.clientId, "parent", {
    localTabId: "local-1",
    url: "https://example.com",
  });
  await browsers.event(mac.clientId, mac.auth, {
    type: "attached",
    ...tab,
    localTabId: "local-1",
  });
  await browsers.event(mac.clientId, mac.auth, { type: "detached", ...tab });
  const previewOpens = requests.filter((request) => request.name === "preview.open").length;
  const first = browsers.pin(mac.clientId, "parent", tab.tabId);
  const second = browsers.pin(mac.clientId, "parent", tab.tabId);
  const reattach = mac.frames.filter((frame) => frame.type === "open" && !("url" in frame));
  assert.equal(reattach.length, 1);
  assert.equal(reattach[0]?.localTabId, "local-1");
  assert.equal(reattach[0]?.tabId, tab.tabId);
  assert.equal(requests.filter((request) => request.name === "preview.open").length, previewOpens);
  await browsers.event(mac.clientId, mac.auth, { type: "detached", ...tab });
  const calls: string[] = [];
  const running = first.then((target) =>
    target.run("preview_click", {}, async (operation) => {
      calls.push(operation);
      return { structuredContent: { ok: true } };
    }),
  );
  await browsers.event(mac.clientId, mac.auth, {
    type: "attached",
    ...tab,
    localTabId: "local-1",
  });
  assert.equal(((await running).structuredContent as any)?.ok, true);
  await second;
  assert.deepEqual(calls, ["preview_click"]);
  assert.equal(mac.frames.filter((frame) => frame.type === "open" && !("url" in frame)).length, 1);
});

test("pin fails before any action when the local page is unknown or the channel changes", async (t) => {
  const { browsers, requests, connect } = fixture(t);
  const mac = connect("mac");
  const tab = await browsers.open(mac.clientId, "parent", { url: "https://example.com" });
  await browsers.event(mac.clientId, mac.auth, { type: "attached", ...tab });
  await browsers.event(mac.clientId, mac.auth, { type: "detached", ...tab });
  const frames = mac.frames.length;
  const previewOpens = requests.filter((request) => request.name === "preview.open").length;
  await assert.rejects(browsers.pin(mac.clientId, "parent", tab.tabId), /no known local page/);
  assert.equal(mac.frames.length, frames);
  assert.equal(requests.filter((request) => request.name === "preview.open").length, previewOpens);
  const known = await browsers.open(mac.clientId, "parent", { localTabId: "local-2" });
  await browsers.event(mac.clientId, mac.auth, {
    type: "attached",
    ...known,
    localTabId: "local-2",
  });
  await browsers.event(mac.clientId, mac.auth, { type: "detached", ...known });
  const pending = browsers.pin(mac.clientId, "parent", known.tabId);
  mac.res.destroy();
  await assert.rejects(pending, /not replayed/);
  assert.equal(requests.filter((request) => request.name === "preview.open").length, previewOpens + 1);
});

test("inventory reconnects retain child-tab ownership rather than moving a page to the parent", async (t) => {
  const { browsers, connect } = fixture(t);
  const mac = connect("mac"),
    other = connect("other");
  const tab = await browsers.open(mac.clientId, "private-child", { localTabId: "page" });
  assert.equal(browsers.restoreThread(mac.clientId, { localTabId: "page" }), "private-child");
  assert.equal(
    browsers.restoreThread(mac.clientId, { localTabId: "page", ...tab }),
    "private-child",
  );
  assert.throws(
    () => browsers.restoreThread(other.clientId, { localTabId: "page", ...tab }),
    /not registered/,
  );
  assert.throws(
    () =>
      browsers.restoreThread(mac.clientId, {
        localTabId: "page",
        tabId: tab.tabId,
        threadId: "parent",
      }),
    /not registered/,
  );
  assert.equal(browsers.restoreThread(mac.clientId, { localTabId: "new-user-page" }), undefined);
});

test("browser command transport handles split UTF-8 messages and rejects malformed messages", async () => {
  const encoded = new TextEncoder().encode('{"type":"cdp","message":"✓"}\n{"type":"heartbeat"}\n');
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (const byte of encoded) c.enqueue(Uint8Array.of(byte));
      c.close();
    },
  });
  const events: Record<string, unknown>[] = [];
  await readBrowserLines(stream, (event) => {
    events.push(event);
  });
  assert.deepEqual(events, [{ type: "cdp", message: "✓" }, { type: "heartbeat" }]);
  await assert.rejects(
    readBrowserLines(new Response("[]\n").body!, () => {}),
    /Invalid browser message/,
  );
});

test("an existing backend grant without browser permission is renewed", (t) => {
  const { store } = fixture(t);
  store.set("chat-t3-runtime", {
    endpoint: "http://127.0.0.1:4319",
    environmentId: "owned",
  } as never);
  const auth = {
    environmentId: "owned",
    expiresAt: Date.now() + 60000,
    scopes: [
      "orchestration:read",
      "orchestration:operate",
      "settings:write",
      "providers:manage",
      "filesystem:read",
      "filesystem:write",
    ],
  };
  store.set("chat-t3-auth", auth as never);
  const client = new T3ChatClient(store);
  assert.equal(client.authorized(), false);
  store.set("chat-t3-auth", { ...auth, scopes: [...auth.scopes, "preview:operate"] } as never);
  assert.equal(client.authorized(), true);
});

test("a desktop open failure reaches Tot without disconnecting the channel or replaying the page", async (t) => {
  const { browsers, connect, requests } = fixture(t);
  const mac = connect("mac");
  const pending = browsers.call(mac.clientId, "parent", "preview_open", { url: "http://127.0.0.1:4462" }, async () => { throw new Error("No debugger should be invoked."); });
  const rejected = assert.rejects(pending, /Protected storage is unavailable/);
  await new Promise<void>(resolve => setImmediate(resolve));
  const frame = mac.frames.find(frame => frame.type === "open")!;
  await browsers.event(mac.clientId, mac.auth, { type: "error", threadId: "parent", tabId: frame.tabId, message: "Protected storage is unavailable." });
  await rejected;
  const status = await browsers.call(mac.clientId, "parent", "preview_status", {}, async () => ({}));
  assert.equal((status.structuredContent as any).tabId, null, "a confirmed failed creation leaves no stale reservation");
  assert.equal(browsers.connected(mac.clientId).id, mac.clientId);
  assert.equal(requests.filter(request => request.name === "preview.open").length, 1);
});


test("authorized close uses the fresh exact Mac tab across persona owners without contacting Linux", async (t) => {
  const { browsers, connect } = fixture(t);
  const mac = connect("mac"), linux = connect("linux");
  const commands: Record<string, unknown>[] = [];
  t.mock.method(mac.res, "write", ((line: string) => {
    const command = JSON.parse(line);
    if (command.type === "manage-tabs") {
      commands.push(command);
      queueMicrotask(() => void browsers.event(mac.clientId, mac.auth, {
        type: "managed-tabs", requestId: command.requestId,
        result: command.operation === "list" ? { tabs: [
          { localTabId: "persona-one", url: "https://user:password@example.com/private?secret=1" },
          { localTabId: "persona-two", url: "https://example.com/other" },
        ] } : { status: "closed" },
      }));
    }
    return true;
  }) as typeof mac.res.write);
  const listed = await browsers.manage(mac.clientId, "tot", "preview_list", {}, () => {}, "request");
  const data = listed.structuredContent as { tabs: { site: string; tabRef: string }[] };
  assert.deepEqual(data.tabs.map((tab) => tab.site), ["https://example.com", "https://example.com"]);
  assert.notEqual(data.tabs[0]!.tabRef, data.tabs[1]!.tabRef, "same-origin ambiguity never collapses tab identities");
  assert.doesNotMatch(JSON.stringify(listed), /password|private|secret|persona-one|\/other/);
  const closed = await browsers.manage(mac.clientId, "tot", "preview_close", {
    tabRef: data.tabs[0]!.tabRef, userAuthorized: true,
  }, () => {}, "request");
  assert.equal((closed.structuredContent as { status: string }).status, "closed");
  assert.deepEqual(commands.at(-1), { type: "manage-tabs", requestId: commands.at(-1)!.requestId,
    operation: "close", localTabId: "persona-one", expectedUrl: "https://user:password@example.com/private?secret=1" });
  assert.equal(linux.frames.filter((frame) => frame.type === "manage-tabs").length, 0);
});
