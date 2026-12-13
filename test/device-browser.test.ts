import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type ServerResponse } from "node:http";
import { WebSocket } from "ws";
import { Store } from "../src/store.ts";
import { DeviceBrowser } from "../desktop/device-browser.ts";
import { NativeMcp } from "../src/chat/native-mcp.ts";
import { WorkArea } from "../src/work-area.ts";
import type { T3 } from "../src/t3.ts";
import { DesktopBrowsers } from "../src/desktop-browser.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import type { WorkClientAccess } from "../src/shared/work-area.ts";
import { desktopBrowserKey, readBrowserLines } from "../src/shared/browser-transport.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import { runBrowserAction } from "../src/chat/browser-actions.ts";

test("Rune uses the scoped device socket for exact tab actions and managed captures, not CDP", async (t) => {
  const { browsers, runtime } = fixture(t);
  const auth = { device: { deviceId: "rune-native" } } as WorkClientAccess;
  const { clientId } = browsers.register({ instanceId: randomUUID(), engine: "rune-webkit" }, auth);
  const server = createServer();
  server.on("upgrade", (req, stream, head) => browsers.sockets.upgrade(req, stream, head));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const ticket = browsers.deviceTicket(clientId, auth, () => {});
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/desktop-browser/socket`, [
    "tot-browser-v1", `ticket.${ticket}`,
  ]);
  t.after(() => { socket.terminate(); server.close(); });
  const localTabId = randomUUID();
  const commands: Record<string, unknown>[] = [];
  let tabId: string | undefined;
  let url: string | undefined;
  let pressSupported = true;
  let failNext: string | undefined;
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
  socket.on("message", (frame) => {
    const message = JSON.parse(frame.toString());
    if (message.type === "open") {
      tabId = message.tabId;
      url = message.url;
      socket.send(JSON.stringify({
        type: "attached", threadId: "thread", tabId, localTabId, controlledBy: "tot", controlRevision: 0,
      }));
    }
    if (message.type !== "manage-tabs") return;
    if (message.operation === "list") {
      socket.send(JSON.stringify({ type: "managed-tabs", requestId: message.requestId, result: {
        tabs: [{ localTabId, url, binding: { threadId: "thread", tabId } }],
      } }));
      return;
    }
    commands.push(message);
    assert.equal(message.localTabId, localTabId);
    assert.deepEqual(message.binding, { threadId: "thread", tabId });
    const respond = (result: unknown) => socket.send(JSON.stringify({
      type: "managed-tabs", requestId: message.requestId, result,
    }));
    if (failNext && message.action === failNext) {
      failNext = undefined;
      respond({ error: "failed" });
    } else if (message.operation === "sign-in") {
      assert.equal(message.expectedUrl, url);
      assert.equal(message.revision, 0);
      respond({ status: "revealed" });
    } else if (message.operation === "reveal") {
      respond({ status: "revealed" });
    } else if (message.operation === "resize") {
      respond({ status: "resized", viewport: { width: 390, height: 844 } });
    } else if (message.action === "press" && !pressSupported) {
      respond({ error: "unsupported" });
    } else {
      if (message.action === "navigate") url = message.input.url;
      respond({ status: "acted", data: {
        available: true, tabId, url, navStatus: { _tag: "Success", url }, tabs: [{ tabId, url }],
        ...(message.action === "wait_for" && { matched: true }),
        ...(message.input.includeImage && { image: png }),
      } });
    }
  });
  await once(socket, "open");
  const invoke = async () => assert.fail("Rune must not invoke the Chromium runtime");
  const call = (name: string, args: Record<string, unknown>, owner = "request") =>
    browsers.call(clientId, "thread", name, args, invoke, owner);
  try {
    const opened = await call("preview_open", { url: "https://example.test/first", open: true });
    assert.equal(opened.structuredContent?.tabId, tabId);
    assert.deepEqual(commands.map((message) => message.operation), ["action", "reveal"]);
    assert.equal(commands[0]?.action, "status");
    await assert.rejects(call("preview_status", { tabId }, "unrelated"), /closed or unavailable/);
    await assert.rejects(call("preview_evaluate", { tabId, expression: "document.cookie" }), /unavailable/);
    await assert.rejects(browsers.event(clientId, auth, { type: "closed", threadId: "thread", tabId }),
      /active device socket/);
    assert.equal((await call("preview_navigate", { tabId, url: "https://example.test/next" }))
      .structuredContent?.url, "https://example.test/next");
    // The backend reservation still points at /first. Rune has navigated to /next.
    const beforeReveal = commands.length;
    const again = await call("preview_open", { url: "https://example.test/next", open: true });
    assert.equal(again.structuredContent?.tabId, opened.structuredContent?.tabId);
    assert.deepEqual(commands.slice(beforeReveal).map((m) => m.action ?? m.operation), ["status", "reveal"]);
    const press = (input: Record<string, unknown> = { key: "Enter" }) => runBrowserAction({
      tabId,
      operation: "preview_press",
      input,
      wait: { text: "Submitted", timeoutMs: 500 },
      observation: { includeImage: false },
      imageRequired: false,
      recoveryObservation: { includeImage: false },
    }, () => browsers.pin(clientId, "thread", tabId, "request"), () => {}, invoke);
    const beforeRead = commands.length;
    failNext = "snapshot";
    assert.equal((await call("preview_snapshot", { tabId })).structuredContent?.tabId, tabId);
    failNext = "click";
    await assert.rejects(call("preview_click", { tabId, locator: "aria-ref=e5" }), /could not confirm/);
    assert.deepEqual(commands.slice(beforeRead).map((message) => message.action), ["snapshot", "snapshot", "click"]);
    const beforePress = commands.length;
    const pressed = await press();
    assert.equal(pressed.isError, false, JSON.stringify(pressed.structuredContent));
    assert.deepEqual(commands.slice(beforePress).map((message) => message.action),
      ["press", "wait_for", "snapshot"]);
    assert.deepEqual(commands[beforePress]?.input, { key: "Enter" });
    const beforeRejected = commands.length;
    const rejected = await press({ key: "Enter", modifiers: ["Control"] });
    assert.deepEqual(rejected.structuredContent?.action, {
      status: "failed",
      error: "Rune supports only Enter without modifiers on the focused page control.",
    });
    assert.deepEqual(commands.slice(beforeRejected).map((message) => message.action), ["snapshot"]);
    pressSupported = false;
    const unsupported = await press();
    assert.deepEqual(unsupported.structuredContent?.action, {
      status: "failed",
      error: "This browser action or option is unavailable in Rune. No script or debugger command was run.",
    });
    pressSupported = true;
    const changeControl = async (controlledBy: string, controlRevision: number) => {
      socket.send(JSON.stringify({
        type: "control-changed", threadId: "thread", tabId, controlledBy, controlRevision, returnedToTot: controlledBy === "tot",
      }));
      // A status round trip drains the control event before testing the authority check.
      const status = await call("preview_status", { tabId });
      assert.equal(status.structuredContent?.controlledBy, controlledBy);
    };
    const lease = await browsers.pin(clientId, "thread", tabId, "request");
    assert.ok(url);
    assert.equal(await lease.openPrivateSignIn?.(url), true);
    await changeControl("you", 1);
    const beforeTakeover = commands.length;
    const held = await press();
    assert.match(String(held.structuredContent?.guidance), /user is using this tab/);
    assert.equal(commands.length, beforeTakeover);
    await changeControl("tot", 2);
    assert.equal(await lease.openPrivateSignIn?.(url), false, "a stale approval cannot reopen the tab");
    await assert.rejects(call("preview_press", { tabId, key: "Enter" }), /fresh snapshot/);
    await call("preview_snapshot", { tabId });
    assert.equal((await press({ key: "Enter", modifiers: [] })).isError, false);
    const resized = await call("preview_resize", { tabId, mode: "preset", preset: "iphone-12-pro" });
    assert.deepEqual(resized.structuredContent?.viewport, { width: 390, height: 844 });
    const observation = await call("preview_snapshot", { tabId, includeImage: true });
    assert.ok(observation.content?.some((item) => item.type === "image"));
    assert.equal(observation.structuredContent?.image, undefined);
    const saved = await call("preview_snapshot", { tabId, save: true, includeImage: false });
    const path = saved.structuredContent?.screenshotPath;
    assert.equal(typeof path, "string");
    assert.equal(readFileSync(path as string).toString("base64"), png);
    assert.ok(runtime.frames.every((message) => message.type !== "attached"));
  } finally {
    socket.close();
    await once(socket, "close");
  }
});

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-device-browser-"));
  const store = new Store(directory);
  t.after(() => {
    store.db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const requests: { name: string; input: Record<string, unknown> }[] = [];
  const sessions: { tabId: string; automationOwner?: string; navStatus?: { _tag: "Success" | "LoadFailed"; url: string } }[] = [];
  const chat = {
    terminals: {
      browserPreviewUrl: async (value: string) => {
        const url = new URL(value);
        url.hostname = "tot-host.example.ts.net";
        return url.href;
      },
    },
    rpc: {
      request: async (name: string, input: Record<string, unknown>) => {
        requests.push({ name, input });
        if (name === "preview.list") return { sessions };
        const tab = {
          tabId: randomUUID(),
          ...(typeof input.url === "string" && {
            navStatus: { _tag: "Success" as const, url: input.url },
          }),
        };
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
  return { browsers, requests, runtime, connect, store, response, sessions };
}

test("phone/PWA browsing prefers the hosting desktop, then another connected browser, without allowing remote host impersonation", (t) => {
  const { browsers, connect, response, store } = fixture(t);
  assert.equal(browsers.backgroundClientId(), null, "standalone host browser remains supported");
  const mac = connect("mac");
  assert.equal(browsers.backgroundClientId(), mac.clientId);
  const instanceId = randomUUID();
  assert.throws(
    () => browsers.register({ instanceId, hosting: true, label: "Linux" }, mac.auth),
    /Only the local hosting app/,
  );
  assert.throws(
    () => browsers.register({ instanceId, hosting: true }, {}, false),
    /Only the local hosting app/,
  );
  const host = browsers.register({ instanceId, hosting: true, label: "Linux" }, {}, true);
  const stream = response();
  browsers.attachClient(host.clientId, {}, stream.res);
  assert.equal(store.get("desktop-browser-host-client"), host.clientId);
  assert.equal(browsers.backgroundClientId(), host.clientId);
  stream.res.destroy();
  assert.equal(
    browsers.backgroundClientId(),
    mac.clientId,
    "new phone requests can use another working desktop",
  );
  mac.res.destroy();
  assert.throws(() => browsers.backgroundClientId(), /No connected Tot desktop browser/);
  const restarted = new DesktopBrowsers(store, browsers.chat);
  assert.throws(
    () => restarted.backgroundClientId(),
    /No connected Tot desktop browser/,
    "a restarted app host must not borrow a separate signed-out profile",
  );
});

test("a pending replacement registration cannot displace a connected host browser", (t) => {
  const { browsers, connect, response, store } = fixture(t);
  const mac = connect("mac");
  const registerHost = () => browsers.register({ instanceId: randomUUID(), hosting: true }, {}, true);
  const electron = registerHost();
  const first = response();
  browsers.attachClient(electron.clientId, {}, first.res);
  const replacement = registerHost();
  assert.equal(browsers.backgroundClientId(true), electron.clientId);
  assert.equal(browsers.backgroundClientId(), electron.clientId);
  const second = response();
  browsers.attachClient(replacement.clientId, {}, second.res);
  assert.equal(browsers.backgroundClientId(true), electron.clientId);
  first.res.destroy();
  assert.equal(browsers.backgroundClientId(true), replacement.clientId);
  assert.equal(store.get("desktop-browser-host-client"), replacement.clientId);
  assert.throws(() => browsers.connected(electron.clientId), /disconnected/);
  second.res.destroy();
  assert.equal(browsers.backgroundClientId(), mac.clientId);
  assert.throws(() => browsers.backgroundClientId(true), /host computer's Tot browser is offline/);
  browsers.attachClient(replacement.clientId, {}, response().res);
  assert.equal(browsers.backgroundClientId(true), replacement.clientId);
});

test("a cold window can retain its exact Electron browser across registration and reconnect, not another pairing", async (t) => {
  const { browsers, store, response, connect } = fixture(t);
  const area = new WorkArea(store, { connection: () => ({ environmentId: "tot" }) } as T3, "http://localhost");
  const chat = { store, engine: { workArea: area } } as unknown as T3ChatCoordinator;
  const native = new NativeMcp(chat);
  native.browsers = browsers;
  const macAuth = { device: { deviceId: "mac" } };
  const linux = connect("linux");
  const instanceId = randomUUID();
  const beforeRestart = new DesktopBrowsers(store, chat).register({ instanceId }, macAuth);
  const cold = browsers.windowBrowser(beforeRestart.clientId, macAuth);
  assert.equal(cold.pending, true);
  assert.throws(() => browsers.windowBrowser(linux.clientId, macAuth), /not registered with the host/);
  assert.throws(() => browsers.windowBrowser("not-a-browser-id", macAuth), /not registered with the host/);

  const bind = (source: string, access: WorkClientAccess) => {
    const window = area.register({ nativePreview: true }, access, cold.id);
    area.bind(source, window.clientToken, access);
  };
  bind("mac-request-after-restart", macAuth);
  bind("other-request-after-restart", linux.auth);
  assert.equal(native.browserReachable("mac-request-after-restart"), false);

  const mac = browsers.register({ instanceId, label: "Mac" }, macAuth);
  assert.equal(mac.clientId, beforeRestart.clientId);
  assert.equal(native.browserReachable("other-request-after-restart"), false);
  assert.equal(native.browserReachable("mac-request-after-restart"), true);
  assert.equal(store.get("work-client:mac-request-after-restart")?.browserClientId, mac.clientId);
  const status = () => browsers.call(mac.clientId, "main", "preview_status", {}, async () => {
    assert.fail("no implicit tab or alternate browser");
  });
  await assert.rejects(status(), /browser on Mac is disconnected/);
  const first = response();
  browsers.attachClient(mac.clientId, macAuth, first.res);
  assert.equal((await status()).structuredContent?.device, "Mac");
  first.res.destroy();
  await assert.rejects(status(), /browser on Mac is disconnected/);
  browsers.attachClient(mac.clientId, macAuth, response().res);
  assert.equal((await status()).structuredContent?.device, "Mac");
});

test("Tot and personas open host browser tabs in the background unless visibility is explicit", async (t) => {
  const { browsers } = fixture(t);
  for (const threadId of ["tot-chat:main", "tot-persona:fantasy"]) {
    for (const args of [{}, { show: true }, { open: true }, { open: false, show: true }]) {
      let received: Record<string, unknown> | undefined;
      await browsers.callHost(threadId, "preview_open", args, async (_name, input) => {
        received = input;
        return { content: [] };
      });
      assert.equal(received?.open, "open" in args ? args.open : "show" in args ? args.show : false);
    }
  }
});

test("browser tools see takeover and require a fresh observation on the same tab after handback", async (t) => {
  const { browsers, connect, requests } = fixture(t);
  const mac = connect("mac");
  const tab = await browsers.open(mac.clientId, "owner", { url: "https://example.test" }, true);
  const key = { threadId: tab.threadId, tabId: tab.tabId };
  const event = (data: Record<string, unknown>) => browsers.event(mac.clientId, mac.auth, { ...data, ...key });
  await event({ type: "attached", localTabId: "local", controlledBy: "tot", controlRevision: 0 });
  const invoke = t.mock.fn(async () => ({ structuredContent: { tabId: tab.tabId, tabs: [key] } }));
  const call = (name: string) => browsers.call(mac.clientId, "owner", name, { tabId: tab.tabId }, invoke);
  await event({ type: "control-changed", controlledBy: "you", controlRevision: 1 });
  const taken = (await call("preview_status")).structuredContent;
  assert.equal(taken?.controlledBy, "you");
  assert.equal(taken?.attached, true);
  await assert.rejects(call("preview_click"), /user is using this tab/);

  await event({ type: "control-changed", controlledBy: "tot", controlRevision: 2, returnedToTot: true });
  await event({ type: "control-changed", controlledBy: "you", controlRevision: 1 });
  const returned = (await call("preview_status")).structuredContent;
  assert.equal(returned?.controlledBy, "tot");
  assert.equal(returned?.observationRequired, true);
  const lease = await browsers.pin(mac.clientId, "owner", tab.tabId);
  await assert.rejects(lease.run("preview_click", {}, invoke), /fresh snapshot/);
  await lease.run("preview_snapshot", {}, invoke);
  await lease.run("preview_click", {}, invoke);
  await lease.run("preview_press", { key: "ArrowDown", modifiers: ["Shift"] }, invoke);
  assert.deepEqual(invoke.mock.calls.at(-1)?.arguments, [
    "preview_press", { tabId: tab.tabId, key: "ArrowDown", modifiers: ["Shift"] },
  ]);
  assert.equal(requests.filter(({ name }) => name === "preview.open").length, 1);
});

test("desktop browser routes automation to its exact owner, reuses a local tab, and fails closed on disconnect", async (t) => {
  const { browsers, requests, runtime, connect } = fixture(t);
  const mac = connect("mac"),
    linux = connect("linux");
  const tab = await browsers.open(mac.clientId, "parent", {
    localTabId: "local-1",
    url: "https://example.com",
  }, true);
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

test(
  "late events after a tab closes leave the desktop socket usable for its other tabs",
  { timeout: 5000 },
  async (t) => {
    const { browsers, connect, runtime } = fixture(t);
    const mac = connect("mac");
    const { createServer } = await import("node:http");
    const { connectBrowserDuplex } = await import("../src/shared/browser-duplex.ts");
    const server = createServer();
    server.on("upgrade", (req, socket, head) => browsers.sockets.upgrade(req, socket, head));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert(address && typeof address === "object");
    const peer = await connectBrowserDuplex(
      `http://127.0.0.1:${address.port}/api/desktop-browser/socket`,
      browsers.deviceTicket(mac.clientId, mac.auth, () => {}),
      { role: "device", signal: new AbortController().signal, onMessage: () => {} },
    );
    t.after(() => {
      peer.close();
      browsers.close();
      server.close();
    });
    const first = await browsers.open(mac.clientId, "one", {});
    const other = await browsers.open(mac.clientId, "two", {});
    const report = (type: string, tab: typeof first, message?: string) =>
      peer.send({ type, threadId: tab.threadId, tabId: tab.tabId, message });
    report("attached", first);
    report("attached", other);
    report("detached", first);
    report("cdp", first, "late reply");
    const originalRequest = browsers.chat.rpc.request.bind(browsers.chat.rpc);
    t.mock.method(browsers.chat.rpc, "request", async (name: string, args: never) => {
      if (name === "preview.close") throw new Error("Preview already removed");
      return originalRequest(name as "preview.list", args);
    });
    report("closed", first);
    report("closed", first);
    report("detached", first);
    await new Promise((resolve) => setTimeout(resolve, 50));
    report("cdp", other, "sibling reply");
    const deadline = Date.now() + 2000;
    while (!runtime.frames.some((frame) => frame.message === "sibling reply")) {
      assert(browsers.connected(mac.clientId));
      assert(Date.now() < deadline, "sibling reply never arrived");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert(!runtime.frames.some((frame) => frame.message === "late reply"));
  },
);

test("a reconnect forgets absent pages while preserving open tabs", async (t) => {
  const { browsers, connect, store, response } = fixture(t);
  const desktop = connect("desktop");
  const live = await browsers.open(desktop.clientId, "live", { localTabId: "open" });
  const closed = await browsers.open(desktop.clientId, "gone", { localTabId: "closed-offline" });
  desktop.res.destroy();
  assert.equal(browsers.tabs.size, 2);

  const reconnect = response();
  browsers.attachClient(desktop.clientId, desktop.auth, reconnect.res);
  const request = reconnect.frames.find((frame) => frame.type === "manage-tabs");
  assert.equal(request?.operation, "list");
  await browsers.event(desktop.clientId, desktop.auth, {
    type: "managed-tabs",
    requestId: request?.requestId,
    result: { tabs: [{ localTabId: "open", url: "https://example.com" }] },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual([...browsers.tabs.values()], [live]);
  assert.equal(store.get<object[]>("desktop-browser-tabs", []).length, 1);
  assert.equal(closed.closed, true);
});

test("a device with stale saved tabs can open again after verifying its live inventory", async (t) => {
  const { browsers, requests, connect, store } = fixture(t);
  const linux = connect("linux");
  const mac = connect("mac");
  const live = await browsers.open(linux.clientId, "live", { localTabId: "visible" });
  const stale = Array.from({ length: 127 }, (_, index) => ({
    clientId: linux.clientId,
    threadId: `worker-${index}`,
    tabId: `stale-${index}`,
    localTabId: `closed-local-${index}`,
    claimed: true,
  }));
  for (const tab of stale) browsers.tabs.set(desktopBrowserKey(tab), tab);

  const other = await browsers.open(mac.clientId, "other", { localTabId: "other-device" });
  const original = linux.res.write.bind(linux.res);
  let rows: unknown[] = [{ localTabId: "incomplete-reply" }];
  t.mock.method(linux.res, "write", (line: string) => {
    const command = JSON.parse(line);
    if (command.type === "manage-tabs" && command.operation === "list") {
      queueMicrotask(() => void browsers.event(linux.clientId, linux.auth, {
        type: "managed-tabs",
        requestId: command.requestId,
        result: { tabs: rows },
      }));
    }
    return original(line);
  });

  const open = () => browsers.open(linux.clientId, "new", { url: "https://example.com" });
  await assert.rejects(open, /Invalid desktop tab identity/);
  assert.equal(browsers.tabs.size, 129);
  rows = [{ localTabId: "visible", url: "https://example.com" }];
  const opened = await open();
  assert.deepEqual([...browsers.tabs.keys()], [live, other, opened].map(desktopBrowserKey));
  assert.equal(store.get<object[]>("desktop-browser-tabs", []).length, 3);
  assert.equal(requests.filter((request) => request.name === "preview.close").length, stale.length);
  assert.equal(linux.frames.some((frame) => frame.operation === "close"), false);
});

test("tab management references require the same device, connection, request and explicit authorization", async (t) => {
  const { browsers, connect, requests } = fixture(t);
  const mac = connect("mac"),
    linux = connect("linux");
  const original = mac.res.write.bind(mac.res);
  const commands: Record<string, unknown>[] = [];
  t.mock.method(mac.res, "write", ((line: string) => {
    original(line);
    const command = JSON.parse(line);
    if (command.type === "manage-tabs") {
      commands.push(command);
      queueMicrotask(
        () =>
          void browsers.event(mac.clientId, mac.auth, {
            type: "managed-tabs",
            requestId: command.requestId,
            result:
              command.operation === "list"
                ? {
                    tabs: [
                      {
                        localTabId: "persona-page",
                        url: "https://login:password@sleeper.com/private?account=secret",
                      },
                    ],
                  }
                : { status: "closed" },
          }),
      );
    }
    return true;
  }) as typeof mac.res.write);
  const list = async () => {
    const value = await browsers.manage(
      mac.clientId,
      "tot",
      "preview_list",
      { userAuthorized: true },
      () => {},
      "request-one",
    );
    assert.doesNotMatch(JSON.stringify(value), /password|private|secret|login/);
    const tabs = (value.structuredContent as { tabs: { tabRef: string; site: string }[] }).tabs;
    assert.equal(tabs[0]!.site, "https://sleeper.com");
    return tabs[0]!.tabRef;
  };
  let tabRef = await list();
  await assert.rejects(
    browsers.manage(mac.clientId, "tot", "preview_close", { tabRef }, () => {}, "request-one"),
    /authorization/,
  );
  await assert.rejects(
    browsers.manage(
      linux.clientId,
      "tot",
      "preview_close",
      { tabRef, userAuthorized: true },
      () => {},
      "request-one",
    ),
    /stale/,
  );
  await assert.rejects(
    browsers.manage(
      mac.clientId,
      "persona",
      "preview_close",
      { tabRef, userAuthorized: true },
      () => {},
      "request-one",
    ),
    /stale/,
  );
  await assert.rejects(
    browsers.manage(
      mac.clientId,
      "tot",
      "preview_close",
      { tabRef, userAuthorized: true },
      () => {},
      "request-two",
    ),
    /stale/,
  );
  await assert.rejects(
    browsers.manage(
      mac.clientId,
      "tot",
      "preview_close",
      { tabRef, userAuthorized: true },
      () => {
        throw Error("Stopped");
      },
      "request-one",
    ),
    /Stopped/,
  );
  assert.equal(commands.length, 1, "rejected operations never reach the device");
  const old = tabRef;
  tabRef = await list();
  await assert.rejects(
    browsers.manage(
      mac.clientId,
      "tot",
      "preview_close",
      { tabRef: old, userAuthorized: true },
      () => {},
      "request-one",
    ),
    /stale/,
  );
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(60001);
  await assert.rejects(
    browsers.manage(
      mac.clientId,
      "tot",
      "preview_close",
      { tabRef, userAuthorized: true },
      () => {},
      "request-one",
    ),
    /stale/,
  );
  tabRef = await list();
  const replacement = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableLength: 0,
    writeHead() {},
    write() {
      return true;
    },
    destroy(this: EventEmitter & { destroyed: boolean }) {
      this.destroyed = true;
      this.emit("close");
    },
  });
  browsers.attachClient(mac.clientId, mac.auth, replacement as never);
  t.after(() => replacement.destroy());
  await assert.rejects(
    browsers.manage(
      mac.clientId,
      "tot",
      "preview_close",
      { tabRef, userAuthorized: true },
      () => {},
      "request-one",
    ),
    /stale/,
  );
  replacement.destroy();
  await assert.rejects(
    browsers.manage(mac.clientId, "tot", "preview_list", {}, () => {}, "request-one"),
    /disconnected/,
  );
  await assert.rejects(
    browsers.manage(
      null,
      "tot",
      "preview_close",
      { tabRef, userAuthorized: true },
      () => {},
      "request-one",
    ),
    /fresh host tab reference/,
  );
  assert.equal(
    requests.length,
    0,
    "management never borrows another browser or opens a replacement",
  );
});

test("a compound browser target preserves a completed action but rejects observation after disconnect", async (t) => {
  const { browsers, requests, connect } = fixture(t);
  const mac = connect("mac");
  const tab = await browsers.open(mac.clientId, "parent", { localTabId: "local-1" }, true);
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

test("compound resize confirms the exact desktop viewport before observation", async (t) => {
  const { browsers, connect } = fixture(t);
  const mac = connect("mac");
  const other = connect("other");
  const tab = await browsers.open(mac.clientId, "parent", { localTabId: "local-1" }, true);
  await browsers.event(mac.clientId, mac.auth, { type: "attached", ...tab });
  const order: string[] = [];
  const viewport = { width: 390, height: 844 };
  const write = mac.res.write.bind(mac.res);
  t.mock.method(mac.res, "write", ((line: string) => {
    write(line);
    const frame = JSON.parse(line);
    if (frame.type === "manage-tabs") {
      assert.equal(frame.operation, "resize");
      assert.equal(frame.localTabId, "local-1");
      assert.deepEqual(frame.binding, { threadId: "parent", tabId: tab.tabId });
      assert.deepEqual(frame.viewport, viewport);
      order.push("desktop-resize");
      queueMicrotask(() => void browsers.event(mac.clientId, mac.auth, {
        type: "managed-tabs", requestId: frame.requestId, result: { status: "resized", viewport },
      }));
    }
    return true;
  }) as typeof mac.res.write);
  let allowed = true;
  const target = await browsers.pin(mac.clientId, "parent", tab.tabId, undefined, () => {
    if (!allowed) throw new Error("Request stopped");
  });
  const invoke = async (name: string) => {
    order.push(name);
    return { structuredContent: name === "preview_resize" ? { setting: { _tag: "freeform", ...viewport } } : {} };
  };
  const resized = await target.run("preview_resize", {}, invoke);
  assert.deepEqual((resized.structuredContent as { viewport: unknown }).viewport, viewport);
  await target.run("preview_snapshot", {}, invoke);
  assert.deepEqual(order, ["preview_resize", "desktop-resize", "preview_snapshot"]);
  await assert.rejects(target.run("preview_resize", {}, async () => {
    allowed = false;
    return { structuredContent: { setting: { _tag: "freeform", ...viewport } } };
  }), /Request stopped/);
  assert.equal(order.filter((step) => step === "desktop-resize").length, 1);
  assert.equal(other.frames.filter((frame) => frame.type === "manage-tabs").length, 0);
});

test("open waits for the attached page's backend status without creating another page or replaying navigation", async (t) => {
  const { browsers, connect, requests } = fixture(t);
  const mac = connect("mac");
  const pending = browsers.call(
    mac.clientId,
    "parent",
    "preview_open",
    { url: "https://example.com" },
    async (name, input) => {
      calls.push({ name, input });
      return {
        structuredContent: { available: calls.length > 1, tabId: input.tabId, tabs: [] },
        content: [],
      };
    },
  );
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  await new Promise<void>((resolve) => setImmediate(resolve));
  const frame = mac.frames.find((frame) => frame.type === "open")!;
  await browsers.event(mac.clientId, mac.auth, {
    type: "attached",
    threadId: "parent",
    tabId: frame.tabId,
    localTabId: "local-page",
  });
  const result = await pending;
  assert.equal((result.structuredContent as any)?.available, true);
  assert.equal(requests.filter((request) => request.name === "preview.open").length, 1);
  assert.equal(calls.length, 2);
  assert.ok(
    calls.every((call) => call.name === "preview_status" && call.input.tabId === frame.tabId),
  );
});

test("a restarted desktop's confirmed missing page does not block implicit status or a fresh open", async (t) => {
  for (const operation of ["preview_status", "preview_open", "preview_snapshot"] as const) {
    const { browsers, connect, requests } = fixture(t);
    const mac = connect("mac");
    const old = await browsers.open(mac.clientId, "parent", { url: "https://example.com" }, true);
    await browsers.event(mac.clientId, mac.auth, { type: "attached", ...old, localTabId: "previous-app-page" });
    await browsers.event(mac.clientId, mac.auth, { type: "detached", ...old });
    const calls: string[] = [];
    const pending = browsers.call(
      mac.clientId,
      "parent",
      operation,
      operation === "preview_open" ? { url: "https://example.com", reuseExistingTab: true } : {},
      async (name) => {
        calls.push(name);
        return { content: [], structuredContent: { available: true } };
      },
    );
    const rejected =
      operation === "preview_snapshot" ? assert.rejects(pending, /browser tab closed/) : undefined;
    await new Promise<void>((resolve) => setImmediate(resolve));
    // The device reports that this exact saved page is absent, without a disconnect.
    await browsers.event(mac.clientId, mac.auth, { type: "closed", ...old });
    if (operation === "preview_open") {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const opened = mac.frames.filter((frame) => frame.type === "open").at(-1)!;
      assert.notEqual(opened.tabId, old.tabId);
      assert.equal(opened.url, "https://example.com");
      await browsers.event(mac.clientId, mac.auth, {
        type: "attached",
        threadId: "parent",
        tabId: opened.tabId,
        localTabId: "fresh-page",
      });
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
  const pending = browsers.call(
    mac.clientId,
    "parent",
    "preview_open",
    { url: "https://example.com" },
    async () => {
      throw Error("No operation should run");
    },
  );
  const rejected = assert.rejects(pending, /browser tab closed/);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const frame = mac.frames.find((frame) => frame.type === "open")!;
  await browsers.event(mac.clientId, mac.auth, {
    type: "closed",
    threadId: "parent",
    tabId: frame.tabId,
  });
  await rejected;
  assert.equal(requests.filter((request) => request.name === "preview.open").length, 1);
});

test("disconnect during backend readiness never retries an open or changes computers", async (t) => {
  const { browsers, connect, requests } = fixture(t);
  const mac = connect("mac");
  const tab = await browsers.open(mac.clientId, "parent", { localTabId: "local-page" }, true);
  await browsers.event(mac.clientId, mac.auth, { type: "attached", ...tab });
  let reads = 0;
  await assert.rejects(
    browsers.call(mac.clientId, "parent", "preview_status", {}, async () => {
      reads++;
      mac.res.destroy();
      return { content: [{ type: "text", text: JSON.stringify({ available: false }) }] };
    }),
    /disconnected/,
  );
  assert.equal(reads, 1);
  assert.equal(requests.filter((request) => request.name === "preview.open").length, 1);
});

test("pin reattaches one known detached tab without a blank page or a second open", async (t) => {
  const { browsers, requests, connect } = fixture(t);
  const mac = connect("mac");
  const tab = await browsers.open(mac.clientId, "parent", {
    localTabId: "local-1",
    url: "https://example.com",
  }, true);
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
  const tab = await browsers.open(mac.clientId, "parent", { url: "https://example.com" }, true);
  await browsers.event(mac.clientId, mac.auth, { type: "attached", ...tab });
  await browsers.event(mac.clientId, mac.auth, { type: "detached", ...tab });
  const frames = mac.frames.length;
  const previewOpens = requests.filter((request) => request.name === "preview.open").length;
  await assert.rejects(browsers.pin(mac.clientId, "parent", tab.tabId), /no known local page/);
  assert.equal(mac.frames.length, frames);
  assert.equal(requests.filter((request) => request.name === "preview.open").length, previewOpens);
  const known = await browsers.open(mac.clientId, "parent", { localTabId: "local-2" }, true);
  await browsers.event(mac.clientId, mac.auth, {
    type: "attached",
    ...known,
    localTabId: "local-2",
  });
  await browsers.event(mac.clientId, mac.auth, { type: "detached", ...known });
  const pending = browsers.pin(mac.clientId, "parent", known.tabId);
  mac.res.destroy();
  await assert.rejects(pending, /not replayed/);
  assert.equal(
    requests.filter((request) => request.name === "preview.open").length,
    previewOpens + 1,
  );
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
      "terminal:read",
      "terminal:operate",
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
  const pending = browsers.call(
    mac.clientId,
    "parent",
    "preview_open",
    { url: "http://127.0.0.1:4462" },
    async () => {
      throw new Error("No debugger should be invoked.");
    },
  );
  const rejected = assert.rejects(pending, /Protected storage is unavailable/);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const frame = mac.frames.find((frame) => frame.type === "open")!;
  assert.equal(frame.url, "http://tot-host.example.ts.net:4462/");
  await browsers.event(mac.clientId, mac.auth, {
    type: "error",
    threadId: "parent",
    tabId: frame.tabId,
    message: "Protected storage is unavailable.",
  });
  await rejected;
  const status = await browsers.call(
    mac.clientId,
    "parent",
    "preview_status",
    {},
    async () => ({}),
  );
  assert.equal(
    (status.structuredContent as any).tabId,
    null,
    "a confirmed failed creation leaves no stale reservation",
  );
  assert.equal(browsers.connected(mac.clientId).id, mac.clientId);
  assert.equal(requests.filter((request) => request.name === "preview.open").length, 1);
});

test("authorized close uses the fresh exact Mac tab across persona owners without contacting Linux", async (t) => {
  const { browsers, connect } = fixture(t);
  const mac = connect("mac"),
    linux = connect("linux");
  const commands: Record<string, unknown>[] = [];
  t.mock.method(mac.res, "write", ((line: string) => {
    const command = JSON.parse(line);
    if (command.type === "manage-tabs") {
      commands.push(command);
      queueMicrotask(
        () =>
          void browsers.event(mac.clientId, mac.auth, {
            type: "managed-tabs",
            requestId: command.requestId,
            result:
              command.operation === "list"
                ? {
                    tabs: [
                      {
                        localTabId: "persona-one",
                        url: "https://user:password@example.com/private?secret=1",
                      },
                      { localTabId: "persona-two", url: "https://example.com/other" },
                    ],
                  }
                : { status: "closed" },
          }),
      );
    }
    return true;
  }) as typeof mac.res.write);
  const listed = await browsers.manage(
    mac.clientId,
    "tot",
    "preview_list",
    { userAuthorized: true },
    () => {},
    "request",
  );
  const data = listed.structuredContent as { tabs: { site: string; tabRef: string }[] };
  assert.deepEqual(
    data.tabs.map((tab) => tab.site),
    ["https://example.com", "https://example.com"],
  );
  assert.notEqual(
    data.tabs[0]!.tabRef,
    data.tabs[1]!.tabRef,
    "same-origin ambiguity never collapses tab identities",
  );
  assert.doesNotMatch(JSON.stringify(listed), /password|private|secret|persona-one|\/other/);
  const closed = await browsers.manage(
    mac.clientId,
    "tot",
    "preview_close",
    {
      tabRef: data.tabs[0]!.tabRef,
      userAuthorized: true,
    },
    () => {},
    "request",
  );
  assert.equal((closed.structuredContent as { status: string }).status, "closed");
  assert.deepEqual(commands.at(-1), {
    type: "manage-tabs",
    requestId: commands.at(-1)!.requestId,
    operation: "close",
    localTabId: "persona-one",
    expectedUrl: "https://user:password@example.com/private?secret=1",
  });
  assert.equal(linux.frames.filter((frame) => frame.type === "manage-tabs").length, 0);
});

test("workers claim and release individual local tabs without navigating, creating pages, changing computers or retaining the old relay", async (t) => {
  const { browsers, requests, connect } = fixture(t);
  const mac = connect("mac"),
    linux = connect("linux");
  const original = await browsers.open(mac.clientId, "tot", {
    localTabId: "local",
    url: "https://example.com/account",
  });
  await browsers.event(mac.clientId, mac.auth, { type: "attached", ...original });
  const wc = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    ipc: new EventEmitter(),
    getURL: () => "https://example.com/account",
    debugger: Object.assign(new EventEmitter(), { isAttached: () => true }),
    send() {},
  });
  const page = { id: "local", wc: wc as never, selected: true };
  const viewports: unknown[] = [];
  const device = new DeviceBrowser({
    origin: "http://fixture",
    fetchHost: fetch,
    identityFile: "unused",
    label: "Mac",
    create: async () => {
      throw Error("Claim must not create a page");
    },
    pages: () => [
      page,
      {
        id: "other",
        wc: { isDestroyed: () => false, getURL: () => "https://example.com/other" } as never,
      },
    ],
    closePage: async () => {
      throw Error("Claim must not close a page");
    },
    resizePage: async (id, viewport) => {
      assert.equal(id, "local");
      viewports.push(viewport);
      return viewport ?? { width: 1280, height: 800 };
    },
    changed() {},
  });
  t.after(() => device.stop());
  let events = Promise.resolve();
  t.mock.method(device, "send", (event: Parameters<typeof device.send>[0]) => {
    events = events.then(() => browsers.event(mac.clientId, mac.auth, event));
  });
  device.attach(page, { threadId: original.threadId, tabId: original.tabId });
  await events;
  const write = mac.res.write.bind(mac.res);
  t.mock.method(mac.res, "write", (line: string) => {
    write(line);
    const command = JSON.parse(line);
    if (command.type === "manage-tabs" || command.type === "release-control")
      void device.command(command);
    return true;
  });
  const list = async (thread: string) => {
    const result = await browsers.manage(mac.clientId, thread, "preview_list", { userAuthorized: true }, () => {}, "run");
    return (result.structuredContent as { tabs: { tabRef: string; owner: string }[] }).tabs[0]!;
  };
  const discovery = { scopeId: "run", assertCurrent() {} };
  const status = await browsers.call(
    mac.clientId,
    "worker-one",
    "preview_status",
    {},
    async () => {
      throw Error("An inventory must not inspect or attach a page");
    },
    undefined,
    discovery,
  );
  assert.deepEqual((status.structuredContent as { existingTabs: unknown[] }).existingTabs, [],
    "ordinary discovery never lists personal tabs");
  const inventory = await browsers.manage(mac.clientId, "worker-one", "preview_list",
    { userAuthorized: true }, () => {}, "run");
  const { tabs: existingTabs } = inventory.structuredContent as {
    tabs: { tabRef: string; site: string; selected?: boolean; owner: string }[];
  };
  assert.equal(existingTabs.length, 2);
  assert.ok(existingTabs.every((tab) => tab.site === "https://example.com"));
  const [ref] = existingTabs.filter((tab) => tab.selected);
  assert.ok(ref, "the selected tab is distinguishable from another tab on the same site");
  assert.equal(ref.owner, "unclaimed");
  await assert.rejects(
    browsers.manage(mac.clientId, "worker-one", "preview_claim", { tabRef: ref.tabRef }, () => {}, "run"),
    /the user's tab/,
  );
  const authorized = await list("worker-one");
  // A parallel task's inventory cannot invalidate this request's reference.
  await browsers.manage(mac.clientId, "worker-one", "preview_list", {}, () => {}, "another run");
  const before = mac.frames.length;
  const claimed = await browsers.manage(
    mac.clientId,
    "worker-one",
    "preview_claim",
    { tabRef: authorized.tabRef, userAuthorized: true },
    () => {},
    "run",
  );
  const tabId = (claimed.structuredContent as { tabId: string }).tabId;
  assert.equal(device.attached.get("local")?.key.threadId, "worker-one");
  assert.equal(device.attached.get("local")?.wc, wc);
  assert.equal(
    mac.frames.slice(before).some((frame) => frame.type === "open" || frame.type === "close"),
    false,
  );
  assert.equal(
    linux.frames.some((frame) => frame.type === "manage-tabs"),
    false,
  );
  const inspection = await browsers.pin(mac.clientId, "worker-one", tabId, undefined, undefined, "run");
  await inspection.run("preview_snapshot", {}, async () => ({ structuredContent: { tabId } }));
  await assert.rejects(inspection.run("preview_click", {}, async () => assert.fail()), /read-only/);
  await assert.rejects(browsers.pin(mac.clientId, "worker-one", tabId, undefined, undefined, "next"), /No matching/);
  await assert.rejects(browsers.call(mac.clientId, "worker-one", "preview_navigate", { tabId, url: "https://example.com" },
    async () => assert.fail(), undefined, discovery), /read-only/);
  const control = await list("worker-one");
  await browsers.manage(mac.clientId, "worker-one", "preview_claim",
    { tabRef: control.tabRef, userAuthorized: true, control: true }, () => {}, "run");
  const resize = (mode: "preset" | "fill") =>
    browsers.call(
      mac.clientId,
      "worker-one",
      "preview_resize",
      {
        tabId,
        mode,
        ...(mode === "preset" && { preset: "iphone-12-pro" }),
      },
      async (_name, args) => {
        assert.equal(args.tabId, tabId);
        return {
          structuredContent: {
            tabId,
            viewport: { width: 1280, height: 800 },
            setting:
              mode === "preset"
                ? { _tag: "preset", width: 390, height: 844, presetId: "iphone-12-pro" }
                : { _tag: "fill" },
          },
        };
      },
      undefined, discovery,
    );
  const resized = await resize("preset");
  assert.deepEqual((resized.structuredContent as { viewport: object }).viewport, {
    width: 390,
    height: 844,
    presetId: "iphone-12-pro",
  });
  assert.equal(device.takeOver("local"), true);
  await events;
  await assert.rejects(resize("fill"), /using this tab/);
  device.handBack("local");
  await events;
  await assert.rejects(resize("fill"), /fresh snapshot/);
  await browsers.call(mac.clientId, "worker-one", "preview_snapshot", { tabId }, async () => ({
    structuredContent: { tabId },
  }), undefined, discovery);
  await resize("fill");
  assert.deepEqual(viewports, [{ width: 390, height: 844, presetId: "iphone-12-pro" }, null]);
  await assert.rejects(
    browsers.call(mac.clientId, "tot", "preview_snapshot", { tabId: original.tabId }, async () => ({
      content: [],
    })),
    /requesting computer/,
  );
  await assert.rejects(
    browsers.manage(mac.clientId, "worker-two", "preview_release", { tabId }, () => {}, "run"),
    /does not own/,
  );
  const rpc = browsers.chat.rpc.request.bind(browsers.chat.rpc);
  t.mock.method(browsers.chat.rpc, "request", (async (
    name: string,
    input: Record<string, unknown>,
  ) => {
    if (name === "orchestration.getThreadProjection")
      return { thread: { id: "worker-one" }, runs: [{ status: "running" }] };
    return rpc(name as never, input as never);
  }) as typeof browsers.chat.rpc.request);
  const active = await list("worker-two");
  await assert.rejects(
    browsers.manage(
      mac.clientId,
      "worker-two",
      "preview_claim",
      { tabRef: active.tabRef, userAuthorized: true },
      () => {},
      "run",
    ),
    /Another worker is using/,
  );
  assert.equal(device.attached.get("local")?.key.threadId, "worker-one");
  await browsers.manage(mac.clientId, "worker-one", "preview_release", { tabId }, () => {}, "run");
  await assert.rejects(browsers.pin(mac.clientId, "worker-one", tabId), /No matching/);
  const next = await list("worker-two");
  await browsers.manage(
    mac.clientId,
    "worker-two",
    "preview_claim",
    { tabRef: next.tabRef, userAuthorized: true },
    () => {},
    "run",
  );
  assert.equal(device.attached.get("local")?.key.threadId, "worker-two");
  assert.equal(
    [...browsers.tabs.values()].filter((tab) => !tab.closed && tab.localTabId === "local").length,
    1,
  );
  assert.equal(
    requests.filter((request) => request.name === "preview.open").length,
    3,
    "each lease has native metadata, but all use the same existing local page",
  );
  assert.equal(device.controlOf("local"), "tot");
  await browsers.manage(
    mac.clientId,
    "worker-two",
    "preview_release",
    { tabId: device.attached.get("local")!.key.tabId },
    () => {},
    "run",
  );
  assert.equal(device.controlOf("local"), null);
  wc.ipc.emit("tot:browser-human-input");
  const busy = await list("worker-three");
  await assert.rejects(
    browsers.manage(
      mac.clientId,
      "worker-three",
      "preview_claim",
      { tabRef: busy.tabRef, userAuthorized: true },
      () => {},
      "run",
    ),
    /using this tab/,
  );
  assert.equal(device.attached.get("local")?.key.threadId, "worker-two");
  assert.equal(
    [...browsers.tabs.values()].filter((tab) => tab.localTabId === "local").length,
    1,
    "a definitive busy reply removes only the unused reservation",
  );
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  t.mock.timers.tick(2000);
  const send = device.send.bind(device);
  let dropClaimReply = true;
  t.mock.method(device, "send", (event: Parameters<typeof device.send>[0]) => {
    if (
      dropClaimReply &&
      (["attached", "detached"].includes(String(event.type)) ||
        (event.type === "managed-tabs" &&
          (event.result as { status?: string })?.status === "claimed"))
    )
      return;
    send(event);
  });
  const uncertain = await list("worker-three");
  const claimedAgain = browsers.manage(
    mac.clientId,
    "worker-three",
    "preview_claim",
    { tabRef: uncertain.tabRef, userAuthorized: true },
    () => {},
    "run",
  );
  const lost = assert.rejects(claimedAgain, /may be uncertain/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(device.attached.get("local")?.key.threadId, "worker-three");
  t.mock.timers.tick(5000);
  await lost;
  assert.equal(
    [...browsers.tabs.values()].filter((tab) => tab.localTabId === "local").length,
    2,
    "uncertainty retains the reservation until device evidence resolves it",
  );
  dropClaimReply = false;
  const openings = requests.filter((request) => request.name === "preview.open").length;
  const confirmed = await list("worker-three");
  assert.equal(confirmed.owner, "this conversation");
  assert.equal([...browsers.tabs.values()].filter((tab) => tab.localTabId === "local").length, 1);
  assert.equal(
    requests.filter((request) => request.name === "preview.open").length,
    openings,
    "inventory recovers ownership without replaying the claim",
  );
  t.mock.method(browsers.chat.rpc, "request", async () => ({
    thread: { id: "worker-three", projectId: "project" }, runs: [{ status: "completed" }], runtimeRequests: [],
  }));
  browsers.workerActivity("worker-three", "project", true);
  t.mock.timers.tick(12000);
  await new Promise(resolve => setImmediate(resolve));
  await events;
  assert.equal(device.controlOf("local"), null, "finished run gives a shared tab back");
  assert.equal(device.attached.has("local"), true);
});

test("routine cleanup closes only an agent-created page still owned by this exact thread", async (t) => {
  const { browsers, connect, store } = fixture(t);
  const device = connect("mac");
  const tab = await browsers.open(
    device.clientId,
    "persona",
    { url: "https://example.com" },
    true,
    false,
    "opening-turn",
  );
  await browsers.event(device.clientId, device.auth, {
    type: "attached",
    threadId: "persona",
    tabId: tab.tabId,
    localTabId: "agent-page",
  });
  const commands: Record<string, unknown>[] = [];
  const write = device.res.write.bind(device.res);
  let capability = true;
  t.mock.method(device.res, "write", ((line: string) => {
    write(line);
    const command = JSON.parse(line);
    if (command.type === "manage-tabs") {
      commands.push(command);
      queueMicrotask(
        () =>
          void browsers.event(device.clientId, device.auth, {
            type: "managed-tabs",
            requestId: command.requestId,
            result:
              command.operation === "list"
                ? {
                    ownedTabCleanup: capability,
                    tabs: [
                      {
                        localTabId: "agent-page",
                        url: "https://example.com",
                        binding: { threadId: "persona", tabId: tab.tabId },
                      },
                    ],
                  }
                : { status: "closed" },
          }),
      );
    }
    return true;
  }) as typeof device.res.write);
  const close = (threadId = "persona") =>
    browsers.manage(
      device.clientId,
      threadId,
      "preview_close",
      { tabId: tab.tabId },
      () => {},
      "request",
      "later-turn",
    );
  const inventory = await browsers.manage(
    device.clientId,
    "persona",
    "preview_list",
    { userAuthorized: true },
    () => {},
    "request",
    "later-turn",
  );
  assert.deepEqual(
    (inventory.structuredContent as { tabs: { tabId: string; openedBy: string }[] }).tabs.map(
      ({ tabId, openedBy }) => [tabId, openedBy],
    ),
    [[tab.tabId, "this conversation"]],
  );
  await assert.rejects(close("another-persona"), /created and still owned/);
  await assert.rejects(close(), /created and still owned/, "a listing alone cannot transfer ownership");
  assert.equal(browsers.resumeTab(device.clientId, "persona", tab.tabId, "later-turn",
    owner => owner === "opening-turn"), true);
  tab.agentCreated = false; // User-created or legacy pages remain protected, even when claimed.
  await assert.rejects(close(), /created and still owned/);
  tab.agentCreated = true;
  capability = false;
  await assert.rejects(close(), /does not support owned-tab cleanup/);
  assert.equal(commands.filter((c) => c.operation === "close").length, 0);
  capability = true;
  const result = await close();
  assert.equal((result.structuredContent as { status: string }).status, "closed");
  const command = commands.find((c) => c.operation === "close")!;
  assert.deepEqual(command.expectedOwner, { threadId: "persona", tabId: tab.tabId });
  assert.equal(command.expectedUrl, "https://example.com");
  assert.deepEqual(store.get("desktop-browser-tabs"), []);
  assert.equal(browsers.tabs.size, 0);
});

test("persona cleanup waits for idle and rechecks live runs before closing", async (t) => {
  const { browsers, connect } = fixture(t);
  const device = connect("desktop");
  t.after(() => browsers.close());
  const tab = await browsers.open(device.clientId, "persona", { url: "https://example.com" }, true);
  await browsers.event(device.clientId, device.auth, {
    type: "attached", threadId: "persona", tabId: tab.tabId, localTabId: "page",
  });
  let status = "running";
  const rpc = t.mock.method(browsers.chat.rpc, "request", async () => ({
    thread: { id: "persona", projectId: "p" }, runs: [{ status }], runtimeRequests: [],
  }));
  const manage = t.mock.method(browsers, "manage", async () => ({}));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const finish = () => browsers.workerActivity("persona", "p", true);
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  finish();
  await tick(11999);
  browsers.workerActivity("persona", "p", false);
  await tick(1);
  assert.equal(rpc.mock.callCount(), 0);
  finish();
  await tick(12000);
  assert.equal(manage.mock.callCount(), 0);
  status = "completed";
  finish();
  await tick(12000);
  assert.equal(manage.mock.callCount(), 1);
  assert.deepEqual(manage.mock.calls[0]!.arguments.slice(0, 4),
    [device.clientId, "persona", "preview_close", { tabId: tab.tabId }]);
});

test("idle project workers keep their own development tabs across turns", async (t) => {
  const { browsers, connect, requests } = fixture(t);
  const device = connect("desktop");
  t.after(() => browsers.close());
  const projectId = "calendar";
  const projectLead = "tot-project-bot:calendar";
  let pendingDecision = false;
  const url = "http://tot-host.example.ts.net:3413/admin";
  const pages = new Map<string, { localTabId: string; url: string; binding: { threadId: string; tabId: string } }>();
  const rpc = browsers.chat.rpc.request.bind(browsers.chat.rpc);
  t.mock.method(browsers.chat.rpc, "request", (async (name: string, input: Record<string, unknown>) =>
    name === "orchestration.getThreadProjection"
      ? { thread: { id: input.threadId, projectId, lineage: { relationshipToParent: "subagent", parentThreadId: projectLead } },
          runs: [{ status: input.threadId === "worker-one" ? "running" : "completed" }],
          runtimeRequests: pendingDecision && input.threadId === "worker-two" ? [{ status: "pending" }] : [] }
      : rpc(name as never, input as never)) as typeof browsers.chat.rpc.request);
  const open = browsers.open.bind(browsers);
  t.mock.method(browsers, "open", async (...args: Parameters<typeof open>) => {
    const tab = await open(...args);
    if (!args[4]) {
      const localTabId = `page:${tab.tabId}`;
      const binding = { threadId: tab.threadId, tabId: tab.tabId };
      pages.set(localTabId, { localTabId, url: String(args[2].url), binding });
      await browsers.event(device.clientId, device.auth, { type: "attached", ...binding, localTabId });
    }
    return tab;
  });
  const revealed: string[] = [];
  const write = device.res.write.bind(device.res);
  t.mock.method(device.res, "write", ((line: string) => {
    write(line);
    const command = JSON.parse(line);
    if (command.type !== "manage-tabs") return true;
    queueMicrotask(async () => {
      let reply: unknown;
      if (command.operation === "list")
        reply = { tabs: [...pages.values()], ownedTabCleanup: true };
      else if (command.operation === "claim") {
        pages.get(command.localTabId)!.binding = command.target;
        await browsers.event(device.clientId, device.auth, {
          type: "attached", ...command.target, localTabId: command.localTabId,
        });
        reply = { status: "claimed" };
      } else if (command.operation === "reveal") {
        assert.deepEqual(command.binding, pages.get(command.localTabId)?.binding);
        revealed.push(command.localTabId);
        reply = { status: "revealed" };
      } else {
        pages.delete(command.localTabId);
        reply = { status: "closed" };
      }
      await browsers.event(device.clientId, device.auth, {
        type: "managed-tabs", requestId: command.requestId, result: reply,
      });
    });
    return true;
  }) as typeof device.res.write);
  const calls: string[] = [];
  const browse = (threadId: string, args: Record<string, unknown> = { url }) => browsers.call(
    device.clientId, threadId, "preview_open", args,
    async (name, input) => {
      calls.push(name);
      return { structuredContent: { tabId: input.tabId } };
    },
    undefined, { workerProject: projectId, projectLead, scopeId: threadId, assertCurrent() {} },
  );
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = (await browse("worker-one")).structuredContent?.tabId;
  const samePage = [...pages.keys()][0]!;
  browsers.workerActivity("worker-one", projectId, false);
  const second = (await browse("worker-two")).structuredContent?.tabId;
  assert.notEqual(second, first);
  assert.equal(pages.get(samePage)?.binding.threadId, "worker-one", "an idle worker's tab is still owned");
  t.mock.timers.tick(12000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pages.get(samePage)?.binding.tabId, first);
  assert.equal((await browse("worker-one")).structuredContent?.tabId, first);
  assert.equal(requests.filter((request) => request.name === "preview.open").length, 2);
  assert.deepEqual(calls, ["preview_status", "preview_status", "preview_status"]);
  assert.deepEqual(revealed, []);
  await browse("worker-two", { url, reuseExistingTab: false, open: true });
  assert.deepEqual(revealed, [[...pages.keys()].at(-1)]);
  browsers.workerActivity("worker-two", projectId, true);
  t.mock.timers.tick(12000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pages.get(samePage)?.binding.tabId, first);
  assert.equal(pages.size, 2, "settlement closes only that worker's temporary tab");
  Object.assign(browsers.chat.rpc, { shellSnapshot: async () => ({ threads: [
    { id: "worker-one", lineage: { relationshipToParent: "subagent", parentThreadId: "lead" } },
  ] }) });
  const manage = (id: string, op: string, args: Record<string, unknown> = {}) =>
    browsers.manage(device.clientId, id, op, args, () => {}, "run");
  for (const id of ["peer", "lead"]) {
    const result = await manage(id, "preview_list");
    const { tabs } = result.structuredContent as { tabs: { openedBy: string; tabRef: string; managedByYou?: boolean }[] };
    const row = tabs.find(item => item.openedBy === "worker-one")!;
    assert.equal(!!row.managedByYou, id === "lead");
    const claim = manage(id, "preview_claim", { tabRef: row.tabRef });
    if (id === "peer") await assert.rejects(claim);
    else await claim;
  }
  assert.equal(pages.get(samePage)?.binding.threadId, "lead");
  assert.equal(pages.size, 2);
  const shown = revealed[0]!;
  pendingDecision = true;
  await browse("worker-waiting");
  assert.equal(pages.get(shown)?.binding.threadId, "worker-two", "a pending decision keeps its tab");
  browsers.workerActivity("worker-waiting", projectId, true);
  t.mock.timers.tick(12000);
  await new Promise((resolve) => setImmediate(resolve));
  pendingDecision = false;
  const next = await browse("worker-three", { url, open: true });
  assert.equal(pages.size, 2, "follow-up worker should inherit the completed worker's page");
  assert.equal(pages.get(shown)?.binding.threadId, "worker-three");
  assert.equal(pages.get(shown)?.binding.tabId, (next.structuredContent as { tabId: string }).tabId);
  assert.equal(revealed.at(-1), shown);
  const route = await browse("worker-three", { url: url + "/details", open: true });
  assert.equal((route.structuredContent as { tabId: string }).tabId, (next.structuredContent as { tabId: string }).tabId);
  assert.equal(calls.at(-1), "preview_navigate");
  assert.equal(pages.size, 2);
});

test("Main Tot finds its finished turn's tab without borrowing a live task or user tab", async (t) => {
  for (const route of ["device", "host"] as const) {
    const { browsers, connect, store, sessions } = fixture(t);
    const threadId = "tot";
    const url = "https://fixture.example/start";
    const device = route === "device" ? connect("desktop") : null;
    const open = browsers.open.bind(browsers);
    if (device) {
      const user = await open(device.clientId, threadId, { localTabId: "user-tab", url });
      await browsers.event(device.clientId, device.auth, { type: "attached", ...user });
      t.mock.method(browsers, "manage", async () => ({ structuredContent: { tabs: [] } }));
      t.mock.method(browsers, "open", async (...args: Parameters<typeof open>) => {
        const tab = await open(...args);
        await browsers.event(device.clientId, device.auth, { type: "attached", ...tab, localTabId: `local-${tab.tabId}` });
        return tab;
      });
    } else {
      sessions.push({ tabId: "user-tab", navStatus: { _tag: "Success", url } });
      t.mock.method(browsers.chat.rpc, "request", async () => ({ sessions: sessions.slice() }));
    }
    const native = new NativeMcp({
      store,
      requireSession: () => ({ threadId }),
      source: () => ({ assertCurrent() {}, verify: async () => {} }),
    } as unknown as T3ChatCoordinator);
    native.browsers = browsers;
    t.mock.method(native, "tools", async () => ["preview_open", "preview_status"].map((name) => ({ name })) as never);
    t.mock.method(native, "client", () => ({
      rpc: async (_method: string, { arguments: args }: { arguments: Record<string, unknown> }) => {
        const tabId = typeof args.tabId === "string" ? args.tabId : randomUUID();
        const session = sessions.find((row) => row.tabId === tabId);
        if (typeof args.url === "string") {
          const navStatus = { _tag: "Success" as const, url: args.url };
          if (session) session.navStatus = navStatus;
          else sessions.push({ tabId, navStatus });
        }
        return { structuredContent: { tabId, tabs: sessions.map((row) => ({ tabId: row.tabId })) } };
      },
    }));
    const work = (id: string, status: string) => {
      store.put("work", {
        id, status, thread_id: threadId, run_id: `run-${id}`, project_id: "", coordinator_id: "",
        request: "", prompt: "", message_id: null, credential_id: null, result: null, error: null,
        activity: "", created_at: "", updated_at: "",
      });
      store.set(`work-client:${id}`, device
        ? { browserClientId: device.clientId, nativePreview: true }
        : { nativePreview: false });
    };
    const call = async (workId: string, name: string, args: Record<string, unknown> = {}) =>
      (await native.call({ workId, coordinatorRunId: `run-${workId}` }, {}, name, args) as { structuredContent: unknown }).structuredContent as
        { tabId: string; tabs: { tabId: string }[] };
    work("first", "running");
    const original = await call("first", "tot_browser_open", { url });
    work("other", "running");
    const protectedTab = await call("other", "tot_browser_open", { url });
    assert.notEqual(protectedTab.tabId, original.tabId);
    work("first", "completed");
    work("next", "running");
    if (!device) native.browsers = new DesktopBrowsers(store, browsers.chat);
    assert.equal((await call("next", "tot_browser_status")).tabId, original.tabId, `${route} status on a new turn`);
    await assert.rejects(call("next", "tot_browser_status", { tabId: protectedTab.tabId }));
    assert.equal((await call("next", "tot_browser_open", { url: "https://elsewhere.example/" })).tabId, original.tabId);
    work("next", "completed");
    work("follow-up", "running");
    assert.equal((await call("follow-up", "tot_browser_open", { url: "https://elsewhere.example/next" })).tabId, original.tabId);
    assert.equal((await call("follow-up", "tot_browser_status", { tabId: original.tabId })).tabId, original.tabId);
    assert.notEqual((await call("follow-up", "tot_browser_open", { url, reuseExistingTab: false })).tabId, original.tabId);
    assert.equal(sessions.find((row) => row.tabId === protectedTab.tabId)?.navStatus?.url, url);
    assert.equal(sessions[0]?.navStatus?.url, url, "the user's tab has not been navigated");
    assert.equal(sessions.length, 4, "only the user page, two task tabs and the explicit new tab exist");
  }
});

test("independent jobs in Tot's same conversation never borrow or implicitly navigate each other's tabs", async (t) => {
  const { browsers, connect } = fixture(t);
  const device = connect("desktop");
  const open = browsers.open.bind(browsers);
  t.mock.method(browsers, "open", async (...args: Parameters<typeof browsers.open>) => {
    const tab = await open(...args);
    tab.attached = true;
    tab.localTabId = `local-${tab.tabId}`;
    return tab;
  });
  const invoke = async (_name: string, args: Record<string, unknown>) => ({
    structuredContent: {
      tabId: args.tabId,
      tabs: [...browsers.tabs.values()].map(({ tabId }) => ({ tabId })),
    },
  });
  const call = (owner: string, name: string, args: Record<string, unknown> = {}) =>
    browsers.call(device.clientId, "tot", name, args, invoke, owner);
  const a = (await call("job-a", "preview_open", { url: "https://example.com/a" }))
    .structuredContent as any;
  const b = (await call("job-b", "preview_open", { url: "https://example.com/b" }))
    .structuredContent as any;
  assert.notEqual(a.tabId, b.tabId);
  assert.deepEqual((await call("job-a", "preview_status")).structuredContent, a);
  assert.equal(((await call("job-c", "preview_status")).structuredContent as any).tabId, null);
  await assert.rejects(
    call("job-a", "preview_navigate", { tabId: b.tabId, url: "https://example.com/other" }),
    /requesting computer/,
  );
  await assert.rejects(browsers.pin(device.clientId, "tot", b.tabId, "job-a"), /No matching/);
  const native = new NativeMcp({
    store: browsers.store,
    requireSession: () => ({ threadId: "tot" }),
    source: () => ({ assertCurrent() {}, verify: async () => {} }),
  } as unknown as T3ChatCoordinator);
  native.browsers = browsers;
  browsers.store.set("work-client:job-a", {
    bootId: "boot",
    clientId: "mac-window",
    nativePreview: true,
    browserClientId: device.clientId,
  });
  t.mock.method(native, "tools", async () => [{ name: "preview_snapshot" }, { name: "preview_open" }] as never);
  t.mock.method(native, "client", () => ({
    rpc: async (_method: string, payload: { name: string; arguments: Record<string, unknown> }) =>
      invoke(payload.name, payload.arguments),
  }));
  const afterFocus = (args: Record<string, unknown>) =>
    native.call(
      { workId: "job-b", sourceWorkId: "job-a", coordinatorRunId: "run" },
      {},
      "tot_browser_snapshot",
      args,
    );
  const openedTab = async (args: Record<string, unknown>) => {
    const response = (await afterFocus(args)) as { structuredContent: { tabId: string } };
    return response.structuredContent.tabId;
  };
  assert.equal(await openedTab({ tabId: a.tabId }), a.tabId);
  assert.equal(await openedTab({}), b.tabId);
  const focusedOpen = async (url: string) => {
    const response = (await native.call(
      { workId: "job-b", sourceWorkId: "job-a", coordinatorRunId: "run" },
      {},
      "tot_browser_open",
      { url },
    )) as { structuredContent: { tabId: string } };
    return response.structuredContent.tabId;
  };
  assert.equal(await focusedOpen("https://example.com/a"), a.tabId);
  assert.equal(await focusedOpen("https://example.com/c"), b.tabId);
  assert.equal(browsers.tabs.size, 2);
  const lease = await browsers.pin(device.clientId, "tot", a.tabId, "job-a");
  [...browsers.tabs.values()].find((tab) => tab.tabId === a.tabId)!.ownerId = "job-b";
  await assert.rejects(lease.run("preview_click", {}, invoke), /changed/);
});

test("device browser opens its own tab even when the same thread has the user's page", async (t) => {
  const { browsers, connect, requests } = fixture(t);
  const device = connect("desktop");
  const url = "https://example.com/";
  const personal = await browsers.open(device.clientId, "tot", { localTabId: "user-tab", url });
  await browsers.event(device.clientId, device.auth, { type: "attached", ...personal });
  const open = browsers.open.bind(browsers);
  t.mock.method(browsers, "open", async (...args: Parameters<typeof browsers.open>) => {
    const tab = await open(...args);
    tab.attached = true;
    tab.localTabId = `local-${tab.tabId}`;
    return tab;
  });
  const invoke = t.mock.fn(async (_name: string, input: Record<string, unknown>) => ({
    structuredContent: { tabId: input.tabId },
  }));
  const call = (operation: string, args: Record<string, unknown> = {}) =>
    browsers.call(device.clientId, "tot", operation, args, invoke);

  assert.equal((await call("preview_status")).structuredContent?.tabId, null);
  await assert.rejects(call("preview_navigate", { url }), /no Tot browser tab/);
  await assert.rejects(call("preview_snapshot", { tabId: personal.tabId }), /unavailable/);
  await assert.rejects(browsers.pin(device.clientId, "tot", personal.tabId), /No matching/);
  assert.equal(invoke.mock.callCount(), 0);

  const agent = (await call("preview_open", { url, reuseExistingTab: true })).structuredContent;
  assert.ok(agent?.tabId);
  assert.notEqual(agent.tabId, personal.tabId);
  assert.equal((await call("preview_open", { url })).structuredContent?.tabId, agent.tabId);
  assert.equal(personal.claimed, false);
  assert.equal(requests.filter(({ name }) => name === "preview.open").length, 2);
});

test("persona and worker steps reuse their own site tab and can open parallel tabs", async (t) => {
  const { browsers, connect, sessions } = fixture(t);
  const device = connect("desktop");
  const open = browsers.open.bind(browsers);
  t.mock.method(browsers, "open", async (...args: Parameters<typeof browsers.open>) => {
    const tab = await open(...args);
    tab.attached = true;
    tab.localTabId = `local-${tab.tabId}`;
    return tab;
  });
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const invoke = async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    return { structuredContent: { tabId: args.tabId, tabs: [] } };
  };
  for (const thread of ["persona", "worker"]) {
    const first = (
      await browsers.call(
        device.clientId,
        thread,
        "preview_open",
        { url: "https://example.com/a" },
        invoke,
      )
    ).structuredContent as any;
    const before = calls.length;
    const second = (
      await browsers.call(
        device.clientId,
        thread,
        "preview_open",
        { url: "https://example.com/b" },
        invoke,
      )
    ).structuredContent as any;
    assert.equal(first.tabId, second.tabId);
    assert.deepEqual(calls.slice(before), [{
      name: "preview_navigate",
      args: { tabId: first.tabId, url: "https://example.com/b", readiness: "domContentLoaded" },
    }]);
    const parallel = (
      await browsers.call(
        device.clientId,
        thread,
        "preview_open",
        { url: "https://example.com/b", reuseExistingTab: false },
        invoke,
      )
    ).structuredContent as any;
    assert.notEqual(parallel.tabId, first.tabId);
    const otherSite = (
      await browsers.call(
        device.clientId,
        thread,
        "preview_open",
        { url: "https://another.example", reuseExistingTab: false },
        invoke,
      )
    ).structuredContent as any;
    assert.notEqual(otherSite.tabId, parallel.tabId);
    assert.notEqual(otherSite.tabId, first.tabId);
    const beforeReopen = calls.length;
    const exact = await browsers.call(
      device.clientId,
      thread,
      "preview_open",
      { url: "https://example.com:443/b", reuseExistingTab: true },
      invoke,
    );
    assert.equal(exact.structuredContent?.tabId, parallel.tabId);
    assert.deepEqual(calls.slice(beforeReopen), [
      { name: "preview_status", args: { tabId: parallel.tabId } },
    ]);
    sessions.find((item) => item.tabId === first.tabId)!.navStatus = {
      _tag: "LoadFailed",
      url: "https://example.com/a",
    };
    const recovered = await browsers.call(
      device.clientId, thread, "preview_open",
      { url: "https://example.com/a" }, invoke,
    );
    assert.equal(recovered.structuredContent?.tabId, first.tabId);
    assert.deepEqual(calls.at(-1), {
      name: "preview_navigate",
      args: { tabId: first.tabId, url: "https://example.com/a", readiness: "domContentLoaded" },
    });
    const reused = (
      await browsers.call(
        device.clientId,
        thread,
        "preview_open",
        { url: "https://example.com/c", reuseExistingTab: true },
        invoke,
      )
    ).structuredContent as any;
    assert.equal(reused.tabId, parallel.tabId, "explicit reuse still prefers a tab on that site");
    const count = browsers.tabs.size;
    await browsers.call(device.clientId, thread, "preview_open", { url: "https://third.example" }, invoke);
    assert.equal(browsers.tabs.size, count, "another destination alone does not open a tab");
  }
});

test("concurrent worker opens reuse one tab and related steps can navigate to another origin", async (t) => {
  const { browsers, connect } = fixture(t);
  const device = connect("worker-desktop");
  const open = browsers.open.bind(browsers);
  t.mock.method(browsers, "open", async (...args: Parameters<typeof browsers.open>) => {
    const tab = await open(...args);
    tab.attached = true;
    return tab;
  });
  const invoke = async (_name: string, args: Record<string, unknown>) => ({
    structuredContent: { tabId: args.tabId },
  });
  const go = (url: string) => browsers.call(device.clientId, "worker", "preview_open", { url }, invoke);
  const results = await Promise.all(Array.from({ length: 4 }, () => go("https://example.com/start")));
  assert.equal(browsers.tabs.size, 1);
  for (const result of results) assert.deepEqual(result.structuredContent, results[0]?.structuredContent);
  assert.deepEqual((await go("https://other.example/next")).structuredContent, results[0]?.structuredContent);
  assert.equal(browsers.tabs.size, 1);
});

test("different project agents open independent tabs and a failed page cannot be revealed", async (t) => {
  const { browsers, connect } = fixture(t);
  const device = connect("worker-desktop");
  const open = browsers.open.bind(browsers);
  t.mock.method(browsers, "open", async (...args: Parameters<typeof browsers.open>) => {
    const tab = await open(...args);
    tab.attached = true;
    tab.localTabId = `local-${tab.tabId}`;
    return tab;
  });
  let releaseFirst!: () => void;
  const firstPage = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const invocations: string[] = [];
  const go = (thread: string, input: Record<string, unknown>, wait = false) => browsers.call(
    device.clientId, thread, "preview_open", input,
    async (_name, args) => {
      invocations.push(thread);
      if (wait) await firstPage;
      return { structuredContent: { tabId: args.tabId,
        navStatus: { _tag: input.open ? "LoadFailed" : "Success" } } };
    },
    thread, { workerProject: "project", scopeId: thread, assertCurrent() {} },
  );
  const show = go("worker-one", { url: "https://unavailable.example", open: true }, true);
  const failed = assert.rejects(show, /stayed in the background/);
  const other = go("worker-two", { url: "https://working.example" });
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
  const ranIndependently = invocations.includes("worker-two");
  releaseFirst();
  assert.equal(ranIndependently, true, "opening one worker's page must not queue another worker");
  const second = await other;
  await failed;
  const secondTab = browsers.tabs.values().find((tab) => tab.tabId === second.structuredContent?.tabId)!;
  secondTab.controlledBy = "you";
  const followUp = await go("worker-two", { url: "https://another.example" });
  assert.notEqual(followUp.structuredContent?.tabId, secondTab.tabId, "leave the busy tab with its current owner");
  assert.equal(browsers.tabs.size, 3);
});

test("parallel host opens record only the returned tab for each task and preserve the current page", async (t) => {
  const { browsers } = fixture(t);
  const url = "https://preview.example/admin";
  const sessions = [{ tabId: "user", navStatus: { url } }];
  t.mock.method(browsers.chat.rpc, "request", (async () => ({
    sessions: sessions.slice(),
  })) as never);
  const open = (owner: string, input: Record<string, unknown>) =>
    browsers.callHost(
      "main",
      "preview_open",
      input,
      async (_name, args) => {
        const tabId = args.tabId ?? owner;
        if (!args.tabId) sessions.push({ tabId: owner, navStatus: { url } });
        return { structuredContent: { tabId, requestedUrl: args.url } };
      },
      owner,
    );
  await Promise.all([open("first", { url }), open("second", { url })]);
  for (const owner of ["first", "second"]) {
    const reused = await open(owner, { url });
    assert.deepEqual(reused.structuredContent, { tabId: owner, requestedUrl: undefined });
    assert.ok(browsers.ownsCreatedTab(null, "main", owner, owner));
    assert.equal(browsers.ownsCreatedTab(null, "main", "user", owner), false);
  }
  assert.equal(sessions.length, 3);
});

test("host fallback opens fresh by default and honors an explicit owned tab", async (t) => {
  const { browsers } = fixture(t);
  t.mock.method(browsers.chat.rpc, "request", async () => ({ sessions: [
    { tabId: "personal" }, { tabId: "existing", automationOwner: "run" },
  ] }));
  await assert.rejects(browsers.pin(null, "persona", "personal"), /No matching/);
  const received: Record<string, unknown>[] = [];
  const invoke = async (_name: string, args: Record<string, unknown>) => {
    received.push(args);
    return { content: [] };
  };
  await browsers.callHost("persona", "preview_open", {}, invoke);
  assert.equal(received.at(-1)!.reuseExistingTab, false);
  assert.equal(received.at(-1)!.tabId, undefined);
  await browsers.callHost("persona", "preview_open", { reuseExistingTab: true }, invoke);
  assert.equal(received.at(-1)!.tabId, undefined, "reuse cannot take over an unowned tab");
  await browsers.callHost("persona", "preview_open", { tabId: "existing" }, invoke);
  assert.equal(received.at(-1)!.reuseExistingTab, true);
  assert.equal(received.at(-1)!.tabId, "existing");
  const lease = await browsers.pin(null, "persona", "existing");
  await lease.run("preview_press", { key: "Escape" }, invoke);
  assert.deepEqual(received.at(-1), { tabId: "existing", key: "Escape" });
});

test("host reloads wait for the DOM and honor explicit readiness without replaying", async (t) => {
  const { browsers, sessions } = fixture(t);
  sessions.push({ tabId: "game", automationOwner: "run" });
  const calls: unknown[] = [];
  for (const options of [{}, { readiness: "load", timeoutMs: 500 }]) {
    await browsers.callHost("worker", "preview_navigate", { reload: true, ...options }, async (_, input) => {
      calls.push(input);
      return { isError: true, structuredContent: { error: { _tag: "PreviewAutomationTimeoutError", operation: "navigate" } } };
    });
  }
  assert.deepEqual(calls, [
    { tabId: "game", reload: true, readiness: "domContentLoaded", timeoutMs: 30_000 },
    { tabId: "game", reload: true, readiness: "load", timeoutMs: 500 },
  ]);
});

test("host snapshots retry one transient timeout on the exact tab and never replay a save", async (t) => {
  const { browsers, sessions } = fixture(t);
  sessions.push({ tabId: "game", automationOwner: "run" });
  const calls: unknown[] = [];
  const timeout = { isError: true, structuredContent: { error: { _tag: "PreviewAutomationTimeoutError", operation: "snapshot" } } };
  const capture = (args = {}) => browsers.callHost("worker", "preview_snapshot", args, async (_, input) => {
    calls.push(input.tabId);
    if (calls.length === 1) sessions.push({ tabId: "other", automationOwner: "run" });
    return calls.length === 2 ? { structuredContent: { title: "Game" } } : timeout;
  });
  assert.deepEqual((await capture()).structuredContent, { title: "Game" });
  assert.equal((await capture({ save: true })).isError, true);
  assert.equal((await capture()).isError, true);
  assert.deepEqual(calls, ["game", "game", "other", "other", "other"]);
});

test("host browser opens keep the request on its site and only create tabs explicitly", async (t) => {
  const { browsers, store, sessions } = fixture(t);
  const thread = "tot";
  sessions.push(
    { tabId: "usage", navStatus: { _tag: "Success", url: "https://dashboard.example/usage" } },
    { tabId: "other", navStatus: { _tag: "Success", url: "https://other.example/" } },
    { tabId: "personal", navStatus: { _tag: "Success", url: "https://dashboard.example/usage?section=compute" } },
  );
  const ownerKey = (tabId: string) => desktopBrowserKey({ threadId: thread, tabId });
  store.set("browser-host-task-owners", { [ownerKey("usage")]: "request", [ownerKey("other")]: "request" });
  const host = new DesktopBrowsers(store, browsers.chat);
  const open = (args: Record<string, unknown>, owner = "request") =>
    host.callHost(thread, "preview_open", args, async (_name, input) => ({
      structuredContent: { tabId: input.tabId, url: input.url },
    }), owner, "request");
  const usage = "https://dashboard.example/usage?section=compute";
  assert.equal((await open({ url: usage, reuseExistingTab: true })).structuredContent?.tabId, "usage");
  assert.equal((await open({ url: usage }, "focused-step")).structuredContent?.tabId, "usage");
  assert.equal((await open({ url: "https://new.example/" })).structuredContent?.tabId, "other");
  assert.equal((await open({ url: usage, reuseExistingTab: false })).structuredContent?.tabId, undefined);
});

test("host run cleanup only closes its temporary agent page, preserving personal and revealed pages", async (t) => {
  const { browsers } = fixture(t);
  t.after(() => browsers.close());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const threadId = "persona";
  const pages = [{ threadId, tabId: "personal", runtime: "server", automationOwner: "" }];
  const closed: string[] = [];
  t.mock.method(browsers.chat.rpc, "request", (async (name: string, input: { tabId: string }) => {
    if (name === "preview.list") return { sessions: [...pages] };
    if (name === "orchestration.getThreadProjection")
      return { thread: { id: threadId, projectId: "p" }, runs: [{ status: "completed" }], runtimeRequests: [] };
    assert.equal(name, "preview.close");
    closed.push(input.tabId);
  }) as never);
  for (const open of [true, false]) {
    await browsers.callHost(threadId, "preview_open", { open, reuseExistingTab: false }, async () => {
      const tabId = open ? "shown" : "temporary";
      pages.push({ threadId, tabId, runtime: "server", automationOwner: "run" });
      return { structuredContent: { tabId } };
    });
  }
  assert.ok(browsers.cleanupThreads().has(threadId));
  browsers.workerActivity(threadId, "p", true);
  t.mock.timers.tick(12000);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(closed, ["temporary"]);
  assert.equal(browsers.cleanupThreads().size, 0);
});

test("standalone host closes an agent tab on a later turn and an explicitly requested tab across threads", async (t) => {
  const { browsers, store } = fixture(t);
  store.set("browser-host-task-owners", { [JSON.stringify(["worker", "second"])]: "worker" });
  const host = new DesktopBrowsers(store, browsers.chat);
  Object.assign(host.chat, { requireSession: () => ({ threadId: "coordinator" }) });
  const closed: unknown[] = [];
  const page = (threadId: string, tabId: string, agent: boolean) => ({
    threadId,
    tabId,
    runtime: "server",
    automationOwner: agent ? "original-run" : null,
    navStatus: { _tag: "Success", url: "https://example.com", title: "Preview" },
  });
  const pages = [
    page("coordinator", "first", true),
    page("worker", "second", true),
    page("coordinator", "personal", false),
  ];
  t.mock.method(host.chat.rpc, "request", (async (
    name: string,
    input: { threadId: string; tabId?: string },
  ) => {
    if (name === "preview.list")
      return { sessions: pages.filter((tab) => tab.threadId === input.threadId) };
    assert.equal(name, "preview.close");
    closed.push(input);
    return null;
  }) as never);
  const manage = (name: string, args: Record<string, unknown>) =>
    host.manage(null, "coordinator", name, args, () => {}, "new-run", "later-turn");
  await manage("preview_close", { tabId: "first" });
  await assert.rejects(manage("preview_close", { tabId: "personal" }), /agent-created/);
  const list = (await manage("preview_list", {})).structuredContent as {
    tabs: { tabRef: string; openedBy?: string }[];
  };
  const worker = list.tabs.find((tab) => tab.openedBy === "worker")!;
  await manage("preview_close", { tabRef: worker.tabRef, userAuthorized: true });
  assert.deepEqual(closed, [
    { threadId: "coordinator", tabId: "first" },
    { threadId: "worker", tabId: "second" },
  ]);
});

test("an iPhone request uses only the paired host's browser, never another connected desktop", (t) => {
  const { browsers, connect, response, store } = fixture(t);
  assert.equal(browsers.backgroundClientId(true), null, "a standalone host keeps its own profile");
  const mac = connect("mac");
  assert.equal(browsers.backgroundClientId(true), null, "a controller Mac is not the host");
  const host = browsers.register({ instanceId: randomUUID(), hosting: true }, {}, true);
  const stream = response();
  browsers.attachClient(host.clientId, {}, stream.res);
  assert.equal(browsers.backgroundClientId(true), host.clientId);
  stream.res.destroy();
  assert.equal(browsers.backgroundClientId(), mac.clientId, "web/PWA fallback is unchanged");
  assert.throws(() => browsers.backgroundClientId(true), /host computer's Tot browser is offline/);
  assert.throws(
    () => new DesktopBrowsers(store, browsers.chat).backgroundClientId(true),
    /host computer's Tot browser is offline/,
  );
  // Retry after the host reconnects selects it.
  browsers.attachClient(host.clientId, {}, response().res);
  assert.equal(browsers.backgroundClientId(true), host.clientId);
});

test("a supervised host with no saved browser waits for the hosting app's first connection", (t) => {
  const { browsers, store, response } = fixture(t);
  const cold = new DesktopBrowsers(store, browsers.chat, true);
  const mac = cold.register({ instanceId: randomUUID() }, {});
  cold.attachClient(mac.clientId, {}, response().res);
  assert.throws(() => cold.backgroundClientId(true), /host computer's Tot browser is offline/);
  assert.equal(cold.backgroundClientId(), mac.clientId, "web can still use a connected desktop");
  const host = cold.register({ instanceId: randomUUID(), hosting: true }, {}, true);
  cold.attachClient(host.clientId, {}, response().res);
  assert.equal(cold.backgroundClientId(true), host.clientId);
});
