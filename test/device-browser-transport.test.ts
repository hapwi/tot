import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { DeviceBrowser } from "../desktop/device-browser.ts";

function fixture() {
  return new DeviceBrowser({
    origin: "http://fixture",
    fetchHost: fetch,
    identityFile: "unused",
    label: "Fixture",
    create: async () => {
      throw Error("Unexpected new page");
    },
    pages: () => [],
    closePage: async () => {},
    changed: () => {},
  });
}
test("a burst of CDP events drains in order without losing command replies", async (t) => {
  const bridge = fixture();
  const delivered: number[] = [];
  let finish!: () => void;
  const done = new Promise<void>((r) => {
    finish = r;
  });
  t.mock.method(bridge, "post", async (input: any) => {
    await new Promise((r) => setImmediate(r));
    for (const event of input.events as { index: number }[]) delivered.push(event.index);
    if (delivered.length === 1500) finish();
    return {};
  });
  for (let index = 0; index < 1500; index++)
    bridge.send({ type: "cdp", index, message: JSON.stringify({ id: index, result: {} }) });
  await done;
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(
    delivered,
    Array.from({ length: 1500 }, (_, i) => i),
  );
  assert.equal(bridge.outboxBytes, 0);
  assert.equal(bridge.error, undefined);
  bridge.stop();
});
test("an oversized browser stream reconnects its protocol without destroying the page", () => {
  const bridge = fixture();
  bridge.connection = new AbortController();
  let destroyed = false;
  const tab = {
    relay: {},
    wc: {
      destroy: () => {
        destroyed = true;
      },
    },
  };
  bridge.attached.set("page", tab as never);
  bridge.send({ type: "cdp", message: "x".repeat(16 * 1024 * 1024) });
  assert.equal(bridge.connection.signal.aborted, true);
  assert.equal(tab.relay, null);
  assert.equal(destroyed, false);
  assert.equal(bridge.outboxBytes, 0);
});
test("closing an attached Electron page never reads destroyed native debugger objects", () => {
  const bridge = fixture();
  let destroyed = false;
  const debug = Object.assign(new EventEmitter(), { isAttached: () => true, attach: () => {} });
  const wc = Object.assign(new EventEmitter(), {
    isDestroyed: () => destroyed,
    ipc: new EventEmitter(),
  });
  Object.defineProperty(wc, "debugger", {
    get: () => {
      if (destroyed) throw Error("Object has been destroyed");
      return debug;
    },
  });
  bridge.attach({ id: "page", wc: wc as never }, { threadId: "thread", tabId: "tab" });
  destroyed = true;
  assert.doesNotThrow(() => wc.emit("destroyed"));
  assert.equal(bridge.attached.size, 0);
  bridge.stop();
});

test("late CDP replies never cross into a new connection generation", async (t) => {
  for (const generation of ["device", "runtime"]) {
    const bridge = fixture();
    t.mock.method(bridge, "post", async () => ({}));
    bridge.connection = new AbortController();
    let finish!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const debug = Object.assign(new EventEmitter(), {
      isAttached: () => true,
      attach() {},
      sendCommand: () => pending,
    });
    const wc = Object.assign(new EventEmitter(), {
      debugger: debug,
      ipc: new EventEmitter(),
      isDestroyed: () => false,
      send() {},
      getURL: () => "https://fixture.invalid",
      getTitle: () => "Fixture",
      getUserAgent: () => "Fixture",
    });
    bridge.attach({ id: "page", wc: wc as never }, { threadId: "thread", tabId: "tab" });
    const replies: unknown[] = [];
    t.mock.method(bridge, "send", (value: any) => {
      replies.push(value);
    });
    bridge
      .relay(bridge.attached.get("page")!)
      .receive(JSON.stringify({ id: 7, method: "Target.getTargets" }));
    if (generation === "device") {
      bridge.connection.abort();
      bridge.connection = new AbortController();
    } else {
      await bridge.command({ type: "release", threadId: "thread", tabId: "tab" });
    }
    finish({ targetInfo: { targetId: "native" } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(replies, []);
    bridge.stop();
  }
});

test("native viewport snapshots retain pixel coordinates without resizing the live page", async (t) => {
  for (const width of [900, 2400]) {
    const bridge = fixture();
    t.mock.method(bridge, "post", async () => ({}));
    bridge.connection = new AbortController();
    const commands: string[] = [];
    const sizes: unknown[] = [];
    const encoded = Buffer.from(`captured-${width}`);
    let captures = 0;
    const image = {
      isEmpty: () => false,
      getSize: () => ({ width, height: 800 }),
      resize: (options: unknown) => {
        sizes.push(options);
        return image;
      },
      toPNG: (options: unknown) => {
        assert.deepEqual(options, { scaleFactor: 1 });
        return encoded;
      },
    };
    const debug = Object.assign(new EventEmitter(), {
      isAttached: () => true,
      attach() {},
      sendCommand: async (method: string) => {
        commands.push(method);
        return {};
      },
    });
    const wc = Object.assign(new EventEmitter(), {
      debugger: debug,
      ipc: new EventEmitter(),
      isDestroyed: () => false,
      capturePage: async (rect: unknown, options: unknown) => {
        assert.equal(rect, undefined);
        assert.deepEqual(options, { stayHidden: true });
        captures++;
        return image;
      },
    });
    bridge.attach({ id: "page", wc: wc as never }, { threadId: "thread", tabId: "tab" });
    let reply!: (value: Record<string, unknown>) => void;
    const done = new Promise<Record<string, unknown>>((resolve) => {
      reply = resolve;
    });
    t.mock.method(bridge, "send", (value: any) => {
      reply(JSON.parse(value.message as string));
    });
    bridge.relay(bridge.attached.get("page")!).receive(
      JSON.stringify({
        id: 11,
        sessionId: "t3-preview-page",
        method: "Page.captureScreenshot",
        params: { format: "png", fromSurface: false },
      }),
    );
    assert.deepEqual(await done, {
      id: 11,
      sessionId: "t3-preview-page",
      result: { data: encoded.toString("base64") },
    });
    assert.equal(captures, 1);
    assert.deepEqual(
      commands,
      ["Emulation.setFocusEmulationEnabled"],
      "DOM focus never activates the OS window or resizes the page",
    );
    assert.deepEqual(sizes, [], "native pixels keep their page coordinates at every viewport size");
    bridge.stop();
  }
});

test("a page creation rejection reports its real error without resetting the browser connection", async (t) => {
  const bridge = fixture();
  bridge.connection = new AbortController();
  const sent: Record<string, unknown>[] = [];
  t.mock.method(bridge, "send", (event: Record<string, unknown>) => {
    sent.push(event);
  });
  t.mock.method(bridge, "create", async () => {
    throw new Error("Protected browser storage is unavailable.");
  });
  await bridge.command({
    type: "open",
    threadId: "thread",
    tabId: "tab",
    url: "http://127.0.0.1:4462",
  });
  assert.deepEqual(sent, [
    {
      type: "error",
      threadId: "thread",
      tabId: "tab",
      message: "Protected browser storage is unavailable.",
    },
  ]);
  assert.equal(bridge.connection.signal.aborted, false);
  assert.equal(bridge.error, "Protected browser storage is unavailable.");
  bridge.stop();
});

test("human input stays immediate during automation, interrupts its result and delays fresh actions without takeover", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10000 });
  const bridge = fixture();
  bridge.connection = new AbortController();
  let finish!: (value: unknown) => void;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  const nativeCalls: string[] = [];
  const debug = Object.assign(new EventEmitter(), {
    isAttached: () => true,
    attach() {},
    sendCommand: async (method: string) => {
      if (method === "Emulation.setFocusEmulationEnabled") return {};
      nativeCalls.push(method);
      return nativeCalls.length === 1 ? pending : { result: "fresh" };
    },
  });
  const wc = Object.assign(new EventEmitter(), {
    debugger: debug,
    ipc: new EventEmitter(),
    isDestroyed: () => false,
    send() {},
  });
  const replies: { id: number; error?: { message: string }; result?: unknown }[] = [];
  t.mock.method(bridge, "send", (event: Record<string, unknown>) => {
    if (event.type === "cdp") replies.push(JSON.parse(String(event.message)));
  });
  bridge.attach({ id: "page", wc: wc as never }, { threadId: "persona", tabId: "tab" });
  const relay = bridge.relay(bridge.attached.get("page")!);
  const call = (id: number) =>
    relay.receive(
      JSON.stringify({
        id,
        sessionId: "t3-preview-page",
        method: "Runtime.evaluate",
        params: { expression: "readPage()" },
      }),
    );
  call(1);
  await new Promise((resolve) => setImmediate(resolve));
  let prevented = false;
  wc.emit("before-input-event", {
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, false, "automation never blocks local human input");
  finish({ result: "stale observation" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(replies.find((reply) => reply.id === 1)?.error?.message ?? "", /user interacted/);
  call(2);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    replies.find((reply) => reply.id === 2),
    undefined,
    "fresh observation yields while the human is still typing",
  );
  assert.equal(nativeCalls.length, 1, "interrupted actions are not replayed");
  t.mock.timers.tick(1501);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(replies.find((reply) => reply.id === 2)!.error, undefined);
  call(3);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(replies.find((reply) => reply.id === 3)!.error, undefined);
  assert.equal(nativeCalls.length, 3);
  bridge.stop();
});

test("local close honors beforeunload, changed pages and current human input", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10000 });
  const bridge = fixture();
  bridge.connection = new AbortController();
  const debug = Object.assign(new EventEmitter(), { isAttached: () => true, attach() {} });
  let closes = 0;
  const wc = Object.assign(new EventEmitter(), {
    debugger: debug,
    ipc: new EventEmitter(),
    isDestroyed: () => false,
    send() {},
    getURL: () => "https://example.com",
    close: (options: unknown) => {
      assert.deepEqual(options, { waitForBeforeUnload: true });
      closes++;
      queueMicrotask(() => wc.emit("will-prevent-unload"));
    },
  });
  const page = { id: "page", wc: wc as never };
  t.mock.method(bridge, "pages", () => [page]);
  const replies: { result: { error: string } }[] = [];
  t.mock.method(bridge, "send", (reply: unknown) => {
    replies.push(reply as never);
  });
  t.mock.method(bridge, "closePage", async () => {
    throw Error("A protected page must remain open");
  });
  bridge.attach(page, { threadId: "persona", tabId: "tab" });
  const close = (
    expectedUrl = "https://example.com",
    expectedOwner?: { threadId: string; tabId: string },
  ) =>
    bridge.command({
      type: "manage-tabs",
      operation: "close",
      localTabId: "page",
      expectedUrl,
      expectedOwner,
      requestId: "request",
    });
  await close("https://example.com", { threadId: "different-owner", tabId: "tab" });
  assert.equal(replies.at(-1)!.result.error, "changed");
  assert.equal(closes, 0, "routine cleanup cannot close a page after an ownership transfer");
  await close("https://changed.example");
  assert.equal(replies.at(-1)!.result.error, "changed");
  wc.emit("before-input-event");
  await close();
  assert.equal(replies.at(-1)!.result.error, "busy");
  assert.equal(closes, 0);
  t.mock.timers.tick(1501);
  await close();
  assert.equal(replies.at(-1)!.result.error, "protected");
  assert.equal(closes, 1);
  assert.equal(bridge.attached.has("page"), true);
  bridge.attached.get("page")!.agentAt = Date.now();
  await close();
  assert.equal(replies.at(-1)!.result.error, "busy");
  await close("https://example.com", { threadId: "persona", tabId: "tab" });
  assert.equal(
    replies.at(-1)!.result.error,
    "protected",
    "the owning agent can finish cleanup after its own completed input, retaining beforeunload protection",
  );
  assert.equal(closes, 2);
  bridge.stop();
});

test("queued agent input is marked at native dispatch and is not mistaken for human input", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10000 });
  const bridge = fixture();
  bridge.connection = new AbortController();
  const debug = Object.assign(new EventEmitter(), {
    isAttached: () => true,
    attach() {},
    sendCommand: async (method: string) => {
      if (method.startsWith("Input.")) wc.emit("before-input-event", {});
      return {};
    },
  });
  const wc = Object.assign(new EventEmitter(), {
    debugger: debug,
    ipc: new EventEmitter(),
    isDestroyed: () => false,
    send() {},
  });
  bridge.attach({ id: "page", wc: wc as never }, { threadId: "thread", tabId: "tab" });
  const tab = bridge.attached.get("page")!;
  t.mock.method(tab.focus, "run", async (task: () => Promise<unknown>) => {
    t.mock.timers.tick(300);
    return task();
  });
  let reply!: (value: any) => void;
  const done = new Promise<any>((resolve) => {
    reply = resolve;
  });
  t.mock.method(bridge, "send", (event: any) => {
    if (event.type === "cdp") reply(JSON.parse(event.message));
  });
  bridge
    .relay(tab)
    .receive(
      JSON.stringify({
        id: 1,
        sessionId: "t3-preview-page",
        method: "Input.dispatchMouseEvent",
        params: { type: "mousePressed", button: "left", x: 20, y: 20 },
      }),
    );
  assert.equal((await done).error, undefined);
  assert.equal(tab.humanRevision, 0);
  t.mock.timers.tick(500);
  wc.emit("before-input-event", {});
  assert.equal(tab.humanRevision, 1, "subsequent real user input immediately retains priority");
  bridge.stop();
});

test(
  "the device loop survives UI refresh failures and reconnects to the same host client",
  { timeout: 15000 },
  async (t) => {
    const { browserHost } = await import("./fixtures/desktop-browser-host.ts");
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const host = await browserHost();
    const directory = await mkdtemp(join(tmpdir(), "tot-device-"));
    let refreshes = 0;
    const bridge = new DeviceBrowser({
      origin: host.origin,
      fetchHost: fetch,
      identityFile: join(directory, "id"),
      label: "Linux",
      hosting: true,
      create: async () => {
        throw Error("Unexpected new page");
      },
      pages: () => [],
      closePage: async () => {},
      changed: () => {
        refreshes++;
        throw Error("Object has been destroyed");
      },
    });
    t.after(async () => {
      bridge.stop();
      await host.kill();
      await rm(directory, { recursive: true, force: true });
    });
    void bridge.start();
    const connected = async () => {
      const deadline = Date.now() + 5000;
      for (;;) {
        const id = host.browsers.store.get<string>("desktop-browser-host-client");
        const response = id ? host.browsers.clients.get(id)?.response : undefined;
        if (response && !response.destroyed) return { id, response };
        assert(Date.now() < deadline, "device did not connect");
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    const first = await connected();
    first.response.destroy();
    const second = await connected();
    assert.equal(second.id, first.id, "same computer, same host client");
    assert.notEqual(second.response, first.response);
    assert(refreshes >= 2);
  },
);
