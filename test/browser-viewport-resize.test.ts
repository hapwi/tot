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
    debugger: {
      on() {},
      isAttached: () => true,
      attach() {},
      sendCommand: async (method: string, value?: unknown) =>
        calls.push(method === "Emulation.clearDeviceMetricsOverride" ? "native" : value),
    },
  };
  const viewport = { width: 1280, height: 800 };
  const bounds = { width: 800, height: 500 };
  await applyBrowserViewport(wc, viewport, bounds);
  await applyBrowserViewport(wc, { ...viewport }, { ...bounds });
  assert.equal(calls.length, 1);
  await applyBrowserViewport(wc, viewport, { width: 1000, height: 625 });
  assert.equal(calls.length, 2);
  await applyBrowserViewport(wc, null, bounds);
  await applyBrowserViewport(wc, null, bounds);
  assert.deepEqual(calls.at(-1), "native");
  assert.equal(calls.length, 3);
});

test("Mac emulates the requested dimensions without resizing the fitted native view", async () => {
  const { applyBrowserViewport } = await import("../desktop/browser-viewport.ts");
  const calls: Record<string, unknown>[] = [];
  const contents = () => ({
    debugger: {
      on() {},
      isAttached: () => true,
      attach() {},
      sendCommand: async (_method: string, params: Record<string, unknown> = {}) => calls.push(params),
    },
  });
  const viewport = { width: 1440, height: 900 };
  const bounds = { width: 888, height: 555 };
  await applyBrowserViewport(contents(), viewport, bounds, "darwin");
  await applyBrowserViewport(contents(), viewport, bounds, "linux");
  const metrics = calls[0];
  assert.deepEqual(calls[0], { ...calls[1], dontSetVisibleSize: true });
  assert.equal(metrics.width, 1440);
  assert.equal(metrics.height, 900);
  assert.equal(metrics.scale, 555 / 900);
});

test("agent input is converted from CSS coordinates to the scaled native surface", async () => {
  const { applyBrowserViewport, browserInputParams } =
    await import("../desktop/browser-viewport.ts");
  const wc = {
    debugger: { on() {}, isAttached: () => true, attach() {}, sendCommand: async () => ({}) },
  };
  const mouse = { type: "mouseWheel", x: 800, y: 600, deltaX: 20, deltaY: 120 };
  await applyBrowserViewport(wc, { width: 1280, height: 800 }, { width: 640, height: 400 });
  assert.deepEqual(browserInputParams(wc, "Input.dispatchMouseEvent", mouse), {
    type: "mouseWheel",
    x: 400,
    y: 300,
    deltaX: 10,
    deltaY: 60,
  });
  assert.deepEqual(mouse, { type: "mouseWheel", x: 800, y: 600, deltaX: 20, deltaY: 120 });
  assert.equal(browserInputParams(wc, "Runtime.evaluate", mouse), mouse);
  await applyBrowserViewport(wc, null, { width: 640, height: 400 });
  assert.equal(browserInputParams(wc, "Input.dispatchMouseEvent", mouse), mouse);
});

test("concurrent viewport changes coalesce before input observes the final scale", async () => {
  const { applyBrowserViewport, waitForBrowserViewport, browserInputParams } =
    await import("../desktop/browser-viewport.ts");
  const calls: Record<string, unknown>[] = [];
  const wc = {
    debugger: {
      on() {},
      isAttached: () => true,
      attach() {},
      sendCommand: async (_method: string, params?: Record<string, unknown>) => {
        if (params) calls.push(params);
      },
    },
  };
  const pending = [640, 800, 960].map((width) =>
    applyBrowserViewport(wc, { width: 1280, height: 800 }, { width, height: (width * 800) / 1280 }),
  );
  await waitForBrowserViewport(wc);
  await Promise.all(pending);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].scale, 0.75);
  assert.deepEqual(browserInputParams(wc, "Input.dispatchMouseEvent", { x: 800, y: 400 }), {
    x: 600,
    y: 300,
  });
});
