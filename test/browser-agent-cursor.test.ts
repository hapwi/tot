import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { DeviceBrowser } from "../desktop/device-browser.ts";
import { previewStreamPointerPlacement } from "../web/src/lib/browser/server-browser-stream.ts";

test("agent cursor uses CSS viewport coordinates through letterboxing, scaling and resize", () => {
  const pointer = { phase: "click" as const, x: 500, y: 250, sequence: 9 };
  const viewport = { width: 1000, height: 500 };
  const frame = { width: 2000, height: 1000 };
  assert.deepEqual(
    previewStreamPointerPlacement(pointer, viewport, frame, { width: 600, height: 600 }),
    { phase: "click", sequence: 9, left: 300, top: 300 },
  );
  assert.deepEqual(
    previewStreamPointerPlacement({ ...pointer, x: 0, y: 0 }, viewport, frame, {
      width: 1000,
      height: 200,
    }),
    { phase: "click", sequence: 9, left: 300, top: 0 },
  );
  assert.equal(
    previewStreamPointerPlacement(pointer, viewport, { width: 0, height: 0 }, frame),
    null,
  );
});

test("desktop pointer feedback reaches only its live local tab and yields to human input", async () => {
  const bridge = new DeviceBrowser({
    origin: "http://fixture",
    fetchHost: fetch,
    identityFile: "unused",
    label: "Fixture",
    create: async () => {
      throw Error("No new tab");
    },
    pages: () => [],
    closePage: async () => {},
    changed() {},
  });
  const received: unknown[] = [];
  let attached = true;
  const wc = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    ipc: new EventEmitter(),
    debugger: Object.assign(new EventEmitter(), {
      isAttached: () => attached,
      attach: () => {
        attached = true;
      },
      detach: () => {
        attached = false;
      },
    }),
    send: (channel: string, point: unknown) => received.push({ channel, point }),
  });
  bridge.attach({ id: "local", wc: wc as never }, { threadId: "owner", tabId: "tab" });
  const point = { type: "pointer", threadId: "owner", tabId: "tab", phase: "move", x: 123, y: 45 };
  await bridge.command(point);
  assert.deepEqual(received, [
    { channel: "tot:browser-agent-pointer", point: { phase: "move", x: 123, y: 45 } },
  ]);
  for (const invalid of [
    { threadId: "other" },
    { tabId: "other" },
    { phase: "invented" },
    { x: NaN },
    { y: -1 },
  ])
    await bridge.command({ ...point, ...invalid });
  const stale = new AbortController();
  stale.abort();
  await bridge.command(point, stale);
  assert.equal(received.length, 1);
  wc.ipc.emit("tot:browser-human-input");
  assert.deepEqual(received.at(-1), { channel: "tot:browser-agent-pointer", point: null });
  await bridge.command(point);
  assert.equal(received.length, 2, "automation feedback stays hidden while the person interacts");
  await bridge.command({ ...point, type: "release" });
  assert.deepEqual(received.at(-1), { channel: "tot:browser-agent-pointer", point: null });
  bridge.makePrivate({ id: "local", wc: wc as never });
  assert.equal(attached, false);
  bridge.attach({ id: "local", wc: wc as never }, { threadId: "owner", tabId: "tab" });
  await bridge.share({ id: "local", wc: wc as never });
  assert.equal(attached, false, "a private page cannot be shared again");
  assert.equal(wc.isDestroyed(), false, "detaching automation keeps the live page");
  bridge.stop();
});
