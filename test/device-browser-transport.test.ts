import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { DeviceBrowser } from "../desktop/device-browser.ts";

function fixture() {
  return new DeviceBrowser({ origin: "http://fixture", fetchHost: fetch,
    identityFile: "unused", label: "Fixture", create: async () => { throw Error("Unexpected new page"); },
    pages: () => [], closePage: async () => {}, changed: () => {}, });
}
test("a burst of CDP events drains in order without losing command replies", async (t) => {
  const bridge = fixture();
  const delivered: number[] = [];
  let finish!: () => void;
  const done = new Promise<void>(r => { finish = r; });
  t.mock.method(bridge, "post", async (input: any) => {
    await new Promise(r => setImmediate(r));
    for (const event of input.events as { index: number }[]) delivered.push(event.index);
    if (delivered.length === 1500) finish();
    return {};
  });
  for (let index=0;index<1500;index++) bridge.send({ type:"cdp", index, message: JSON.stringify({id:index,result:{}}) });
  await done;
  await new Promise(r => setImmediate(r));
  assert.deepEqual(delivered, Array.from({length:1500},(_,i)=>i));
  assert.equal(bridge.outboxBytes,0);
  assert.equal(bridge.error,undefined);
  bridge.stop();
});
test("an oversized browser stream reconnects its protocol without destroying the page", () => {
  const bridge = fixture();
  bridge.connection = new AbortController();
  let destroyed = false;
  const tab = { relay: {}, wc: { destroy: () => { destroyed=true; } } };
  bridge.attached.set("page", tab as never);
  bridge.send({type:"cdp", message:"x".repeat(16*1024*1024)});
  assert.equal(bridge.connection.signal.aborted,true);
  assert.equal(tab.relay,null);
  assert.equal(destroyed,false);
  assert.equal(bridge.outboxBytes,0);
});
test("closing an attached Electron page never reads destroyed native debugger objects", () => {
  const bridge = fixture();
  let destroyed = false;
  const debug = Object.assign(new EventEmitter(), {isAttached:()=>true,attach:()=>{}});
  const wc = Object.assign(new EventEmitter(), {isDestroyed:()=>destroyed,ipc:new EventEmitter()});
  Object.defineProperty(wc,"debugger", {get:()=>{if(destroyed)throw Error("Object has been destroyed");return debug;}});
  bridge.attach({id:"page",wc:wc as never},{threadId:"thread",tabId:"tab"});
  destroyed=true;
  assert.doesNotThrow(()=>wc.emit("destroyed"));
  assert.equal(bridge.attached.size,0);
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

test("native viewport snapshots resize copied pixels without CDP capture or viewport commands", async (t) => {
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
      resize: (options: unknown) => { sizes.push(options); return image; },
      toPNG: (options: unknown) => { assert.deepEqual(options, { scaleFactor: 1 }); return encoded; },
    };
    const debug = Object.assign(new EventEmitter(), {
      isAttached: () => true,
      attach() {},
      sendCommand: async (method: string) => { commands.push(method); return {}; },
    });
    const wc = Object.assign(new EventEmitter(), {
      debugger: debug, ipc: new EventEmitter(), isDestroyed: () => false,
      capturePage: async (rect: unknown, options: unknown) => {
        assert.equal(rect, undefined);
        assert.deepEqual(options, { stayHidden: true });
        captures++;
        return image;
      },
    });
    bridge.attach({ id: "page", wc: wc as never }, { threadId: "thread", tabId: "tab" });
    let reply!: (value: Record<string, unknown>) => void;
    const done = new Promise<Record<string, unknown>>((resolve) => { reply = resolve; });
    t.mock.method(bridge, "send", (value: any) => { reply(JSON.parse(value.message as string)); });
    bridge.relay(bridge.attached.get("page")!).receive(JSON.stringify({
      id: 11, sessionId: "t3-preview-page", method: "Page.captureScreenshot",
      params: { format: "png", fromSurface: false },
    }));
    assert.deepEqual(await done, { id: 11, sessionId: "t3-preview-page", result: { data: encoded.toString("base64") } });
    assert.equal(captures, 1);
    assert.deepEqual(commands, [], "no live compositor capture, resize or navigation");
    assert.deepEqual(sizes, width > 1280 ? [{ width: 1280 }] : [], "small screenshots are not upscaled");
    bridge.stop();
  }
});

test("a page creation rejection reports its real error without resetting the browser connection", async (t) => {
  const bridge = fixture();
  bridge.connection = new AbortController();
  const sent: Record<string, unknown>[] = [];
  t.mock.method(bridge, "send", (event: Record<string, unknown>) => { sent.push(event); });
  t.mock.method(bridge, "create", async () => { throw new Error("Protected browser storage is unavailable."); });
  await bridge.command({ type: "open", threadId: "thread", tabId: "tab", url: "http://127.0.0.1:4462" });
  assert.deepEqual(sent, [{ type: "error", threadId: "thread", tabId: "tab", message: "Protected browser storage is unavailable." }]);
  assert.equal(bridge.connection.signal.aborted, false);
  assert.equal(bridge.error, "Protected browser storage is unavailable.");
  bridge.stop();
});
