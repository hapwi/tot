import test from "node:test";
import assert from "node:assert/strict";
import {
  resizeFreeformViewport,
  resizeBrowserViewportFromRail,
} from "../desktop/browser-viewport-resize.ts";
import { validViewport } from "../desktop/browser-viewport.ts";

test("viewport rails track centered edges and scaled pages in both directions", () => {
  const start = { width: 800, height: 600 },
    available = { width: 1200, height: 900 };
  assert.deepEqual(resizeBrowserViewportFromRail(start, { x: 50, y: 0 }, available, 1, "east"), {
    width: 900,
    height: 600,
  });
  assert.deepEqual(resizeBrowserViewportFromRail(start, { x: -50, y: 0 }, available, 1, "west"), {
    width: 900,
    height: 600,
  });
  assert.deepEqual(resizeBrowserViewportFromRail(start, { x: 25, y: 0 }, available, 0.5, "east"), {
    width: 900,
    height: 600,
  });
  const corner = resizeBrowserViewportFromRail(start, { x: 50, y: 25 }, available, 1, "southeast");
  assert.deepEqual(corner, { width: 900, height: 650 });
});

test("drag and keyboard resizing retain viewport limits and the optional aspect lock", () => {
  for (const delta of [
    { x: -10000, y: -10000 },
    { x: 10000, y: 10000 },
  ]) {
    const size = resizeFreeformViewport({ width: 800, height: 600 }, delta);
    assert.equal(validViewport(size.width, size.height), true);
    const locked = resizeFreeformViewport(
      { width: 800, height: 600 },
      delta,
      1,
      "southeast",
      4 / 3,
    );
    assert.equal(validViewport(locked.width, locked.height), true);
    assert.ok(Math.abs(locked.width / locked.height - 4 / 3) < 0.01);
  }
  assert.deepEqual(
    resizeFreeformViewport({ width: 800, height: 600 }, { x: 10, y: 0 }, 1, "east"),
    { width: 810, height: 600 },
  );
});

test("unchanged responsive viewports keep the live page's emulation and scroll state", async () => {
  const { applyBrowserViewport } = await import("../desktop/browser-viewport.ts");
  const calls: unknown[] = [];
  const wc = {
    enableDeviceEmulation: (value: unknown) => calls.push(value),
    disableDeviceEmulation: () => calls.push("native"),
  };
  const viewport = { width: 1280, height: 800 };
  const bounds = { width: 800, height: 500 };
  applyBrowserViewport(wc, viewport, bounds);
  applyBrowserViewport(wc, { ...viewport }, { ...bounds });
  assert.equal(calls.length, 1);
  applyBrowserViewport(wc, viewport, { width: 1000, height: 625 });
  assert.equal(calls.length, 2);
  applyBrowserViewport(wc, null, bounds);
  applyBrowserViewport(wc, null, bounds);
  assert.deepEqual(calls.at(-1), "native");
  assert.equal(calls.length, 3);
});

test("agent input is converted from CSS coordinates to the scaled native surface", async () => {
  const { applyBrowserViewport, browserInputParams } =
    await import("../desktop/browser-viewport.ts");
  const wc = { enableDeviceEmulation() {}, disableDeviceEmulation() {} };
  const mouse = { type: "mouseWheel", x: 800, y: 600, deltaX: 20, deltaY: 120 };
  applyBrowserViewport(wc, { width: 1280, height: 800 }, { width: 640, height: 400 });
  assert.deepEqual(browserInputParams(wc, "Input.dispatchMouseEvent", mouse), {
    type: "mouseWheel",
    x: 400,
    y: 300,
    deltaX: 10,
    deltaY: 60,
  });
  assert.deepEqual(mouse, { type: "mouseWheel", x: 800, y: 600, deltaX: 20, deltaY: 120 });
  assert.equal(browserInputParams(wc, "Runtime.evaluate", mouse), mouse);
  applyBrowserViewport(wc, null, { width: 640, height: 400 });
  assert.equal(browserInputParams(wc, "Input.dispatchMouseEvent", mouse), mouse);
});
