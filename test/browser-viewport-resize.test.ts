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
