import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { DeviceBrowser } from "../desktop/device-browser.ts";

async function fixture(t: test.TestContext, options: { totOpened?: boolean } = {}) {
  const sent: string[] = [];
  const debuggerCommands: string[] = [];
  const during: Record<string, () => void> = {};
  const wc = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    ipc: new EventEmitter(),
    getURL: () => "https://example.com/",
    getTitle: () => "Example",
    getUserAgent: () => "test",
    debugger: Object.assign(new EventEmitter(), {
      isAttached: () => true,
      sendCommand: async (method: string) => {
        debuggerCommands.push(method);
        during[method]?.();
        return {};
      },
    }),
    send() {},
  });
  const page = { id: "agent-tab", wc: wc as never };
  let changes = 0;
  const closed: string[] = [];
  const device = new DeviceBrowser({
    origin: "http://fixture",
    fetchHost: fetch,
    identityFile: "unused",
    label: "Mac",
    create: async () => page,
    pages: () => (options.totOpened ? [] : [page]),
    closePage: async (id) => closed.push(id),
    changed: () => changes++,
  });
  t.after(() => device.stop());
  t.mock.method(device, "send", (event: Record<string, unknown>) => {
    if (event.type === "cdp") sent.push(String(event.message));
  });
  if (options.totOpened)
    await device.command({ type: "open", threadId: "thread", tabId: "tab", url: "about:blank" });
  else device.attach(page, { threadId: "thread", tabId: "tab" });
  const tab = device.attached.get(page.id)!;
  let id = 0;
  const cdp = async (method: string, params: Record<string, unknown> = {}) => {
    const requestId = ++id;
    device
      .relay(tab)
      .receive(JSON.stringify({ id: requestId, sessionId: "t3-preview-page", method, params }));
    for (let attempt = 0; attempt < 50; attempt++) {
      const reply = sent.map((line) => JSON.parse(line)).find((item) => item.id === requestId);
      if (reply) return reply as { result?: unknown; error?: { message: string } };
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error(`No reply to ${method}`);
  };
  const keyEvent = () => {
    let prevented = false;
    wc.emit(
      "before-input-event",
      { preventDefault: () => (prevented = true) },
      { type: "keyDown" },
    );
    return prevented;
  };
  const mouseEvent = (type = "mouseDown") => {
    let prevented = false;
    wc.emit("before-mouse-event", { preventDefault: () => (prevented = true) }, { type });
    return prevented;
  };
  return {
    device,
    page,
    tab,
    cdp,
    keyEvent,
    mouseEvent,
    closed,
    changes: () => changes,
    debuggerCommands,
    during,
  };
}

const input = (type = "mousePressed") => ({ type, x: 1, y: 1 });

test("duplicate remote opens coalesce and do not take back a user-controlled page", async (t) => {
  const { device, page } = await fixture(t);
  let finish: () => void = () => {};
  const started = Promise.withResolvers<void>();
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const opening = t.mock.method(device, "create", async () => {
    started.resolve();
    await pending;
    return { ...page, id: "new-agent-tab" };
  });
  const command = { type: "open", threadId: "worker", tabId: "retry-tab", url: "https://example.com/" };
  const first = device.command(command);
  await started.promise;
  const retry = device.command(command);
  assert.equal(opening.mock.callCount(), 1);
  finish();
  await Promise.all([first, retry]);
  assert.equal(device.controlOf("new-agent-tab"), "tot");
  assert.equal(device.takeOver("new-agent-tab"), true);
  await device.command(command);
  assert.equal(opening.mock.callCount(), 1);
  assert.equal(device.controlOf("new-agent-tab"), "you");
});

test("focusing an agent's automation target leaves native keyboard focus alone", async (t) => {
  const f = await fixture(t, { totOpened: true });
  assert.deepEqual((await f.cdp("Page.bringToFront")).result, {});
  assert.ok(!f.debuggerCommands.includes("Page.bringToFront"));
});

test("a tab Tot opens stays Tot's through idle time and reconnects until the user takes over", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const f = await fixture(t, { totOpened: true });
  assert.equal(f.device.controlOf(f.page.id), "tot", "Tot holds a tab it opened before acting");
  assert.equal((await f.cdp("Input.dispatchMouseEvent", input())).error, undefined);
  t.mock.timers.tick(60_000);
  assert.equal(f.device.controlOf(f.page.id), "tot", "thinking time does not release the tab");
  assert.equal(f.keyEvent(), true, "human typing stays held back while Tot is idle");
  assert.equal(f.mouseEvent(), true, "human clicks stay held back while Tot is idle");

  await f.device.command({ type: "release", threadId: "thread", tabId: "tab" });
  assert.equal(f.device.controlOf(f.page.id), "tot", "a runtime-pipe release keeps the hold");

  assert.equal(f.device.takeOver(f.page.id), true);
  assert.equal(f.device.controlOf(f.page.id), "you");
  assert.equal(f.keyEvent(), false);
  assert.equal(f.device.handBack(f.page.id), true);
  assert.equal(f.device.controlOf(f.page.id), "tot", "handing back restores Tot without a command");
  assert.equal((await f.cdp("Input.dispatchMouseEvent", input())).error, undefined, "Tot can act immediately after handback");
  t.mock.timers.tick(20_000);
  assert.equal(f.device.controlOf(f.page.id), "tot");

  await f.device.command({ type: "close", threadId: "thread", tabId: "tab" });
  assert.deepEqual(f.closed, [f.page.id], "Tot may close a tab it holds");
});

test("a user’s shared tab remains interactive until explicitly claimed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const f = await fixture(t);
  assert.equal(f.device.controlOf(f.page.id), null);
  for (const method of ["Page.enable", "Runtime.enable", "DOM.getDocument", "Page.getFrameTree"])
    assert.equal((await f.cdp(method)).error, undefined, method);
  assert.equal(f.device.controlOf(f.page.id), null, "reads and housekeeping never take the tab");
  assert.equal(f.changes(), 0);
  t.mock.timers.tick(200);
  assert.equal(f.keyEvent(), false, "the user keeps typing into their own tab");
  assert.equal(f.mouseEvent(), false);

  t.mock.timers.tick(2000);
  assert.equal((await f.cdp("Input.dispatchMouseEvent", input())).error, undefined);
  assert.equal(f.device.controlOf(f.page.id), null, "using an unclaimed tab does not reserve it");
});

test("an explicit preview reveals the bound desktop page and preserves its controller", async (t) => {
  const f = await fixture(t, { totOpened: true });
  const revealed: string[] = [];
  f.device.revealPage = (id) => { revealed.push(id); };
  const device = f.device as unknown as { manageTabs(command: unknown): Promise<unknown> };
  const reveal = (threadId: string) => device.manageTabs({ operation: "reveal",
    localTabId: f.page.id, binding: { threadId, tabId: "tab" } });
  assert.deepEqual(await reveal("unrelated"), { error: "changed" });
  assert.deepEqual(await reveal("thread"), { status: "revealed" });
  assert.deepEqual(revealed, [f.page.id]);
  assert.equal(f.device.controlOf(f.page.id), "tot");
});

test("claiming a user's tab holds it for Tot", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const f = await fixture(t);
  const claim = await (
    f.device as unknown as { manageTabs(command: unknown): Promise<unknown> }
  ).manageTabs({
    type: "manage-tabs",
    requestId: "r",
    operation: "claim",
    localTabId: f.page.id,
    expectedUrl: "https://example.com/",
    previous: { threadId: "thread", tabId: "tab" },
    target: { threadId: "worker", tabId: "worker-tab" },
  });
  assert.deepEqual(claim, { status: "claimed" });
  assert.equal(f.device.controlOf(f.page.id), "tot");
  t.mock.timers.tick(30_000);
  assert.equal(f.device.controlOf(f.page.id), "tot", "a claimed tab is held through idle time");
});

test("after takeover Tot may only read; every other command is refused before it reaches the page", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const f = await fixture(t, { totOpened: true });
  assert.equal(f.device.takeOver(f.page.id), true);
  for (const method of [
    "Input.dispatchMouseEvent",
    "Page.navigate",
    "Page.reload",
    "Runtime.evaluate",
    "DOM.setAttributeValue",
    "DOM.focus",
    "Emulation.setDeviceMetricsOverride",
    "Fetch.enable",
    "Target.closeTarget",
  ]) {
    const reply = await f.cdp(method, input());
    assert.match(reply.error?.message ?? "", /user took over/, method);
    assert.equal(f.debuggerCommands.includes(method), false, method);
  }
  assert.equal((await f.cdp("DOM.getDocument")).error, undefined, "reads still work");
  assert.equal(f.device.controlOf(f.page.id), "you");
  await f.device.command({ type: "close", threadId: "thread", tabId: "tab" });
  assert.deepEqual(f.closed, [f.page.id], "closing the exact tab does not require handback");
});

test("Tot's own synthetic input is never held back, even when it lands late", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const f = await fixture(t, { totOpened: true });
  let synthetic: boolean | undefined;
  f.during["Input.dispatchKeyEvent"] = () => {
    t.mock.timers.tick(500);
    synthetic = f.keyEvent();
  };
  assert.equal((await f.cdp("Input.dispatchKeyEvent", { type: "keyDown" })).error, undefined);
  assert.equal(synthetic, false, "the event during dispatch is Tot's own");
  t.mock.timers.tick(200);
  assert.equal(f.keyEvent(), true, "human typing afterwards is still held back");
});

test("releasing a reservation returns an open page to the user", async (t) => {
  const f = await fixture(t);
  f.device.attach(f.page, { threadId: "thread", tabId: "tab" }, true);
  assert.equal(f.device.controlOf(f.page.id), "tot");
  const release = {
    type: "release-control",
    threadId: "thread",
    tabId: "tab",
    releaseId: "release-1",
  };
  await f.device.command(release);
  assert.equal(f.device.controlOf(f.page.id), null);
  assert.equal(f.keyEvent(), false);
  assert.deepEqual(f.closed, []);
  f.device.takeOver(f.page.id);
  f.device.handBack(f.page.id);
  await f.device.command(release);
  assert.equal(
    f.device.controlOf(f.page.id),
    "tot",
    "a repeated release preserves a later handback",
  );
});
