import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  initialWindowState,
  readWindowState,
  rememberWindowState,
} from "../desktop/window-state.ts";

const primary = { x: 0, y: 25, width: 1280, height: 775 };
const saved = { x: 120, y: 90, width: 900, height: 650, maximized: false, fullscreen: false };

test("normal desktop position and size survive reopening; first launch fits the work area", () => {
  assert.deepEqual(initialWindowState(saved, [primary], primary), saved);
  assert.deepEqual(initialWindowState(null, [primary], primary), {
    ...primary,
    maximized: false,
    fullscreen: false,
  });
  const external = { x: -1920, y: 0, width: 1920, height: 1080 };
  const onExternal = { ...saved, x: -1700 };
  assert.deepEqual(initialWindowState(onExternal, [primary, external], primary), onExternal);
  const recovered = initialWindowState(onExternal, [primary], primary);
  assert.equal(recovered.x, 0);
  assert.equal(recovered.width, saved.width);
});

test("oversized or partially hidden restored windows stay reachable", () => {
  assert.deepEqual(
    initialWindowState(
      { ...saved, x: 1250, y: 790, width: 1800, height: 1200 },
      [primary],
      primary,
    ),
    { ...primary, maximized: false, fullscreen: false },
  );
});

test("window state rejects corrupt and nonfinite geometry", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-window-state-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "state.json");
  for (const value of [
    "broken",
    JSON.stringify({ ...saved, width: -1 }),
    JSON.stringify({ ...saved, x: null }),
    JSON.stringify({ ...saved, maximized: "yes" }),
  ]) {
    writeFileSync(file, value);
    assert.equal(readWindowState(file), null);
  }
});

test("close flushes normal bounds rather than maximized or minimized display bounds", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-window-state-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "state.json");
  const window = new EventEmitter() as EventEmitter & Record<string, any>;
  let maximized = false,
    fullscreen = false,
    minimized = false,
    shown = false;
  Object.assign(window, {
    isDestroyed: () => false,
    isMaximized: () => maximized,
    isFullScreen: () => fullscreen,
    isMinimized: () => minimized,
    getNormalBounds: () => ({ x: 120, y: 90, width: 900, height: 650 }),
    getBounds: () => ({ x: 150, y: 100, width: 950, height: 680 }),
    maximize: () => {
      maximized = true;
    },
    setFullScreen: (value: boolean) => {
      fullscreen = value;
    },
    show: () => {
      shown = true;
    },
  });
  const show = rememberWindowState(window as never, file, { ...saved, maximized: true });
  assert.equal(shown, false);
  show(); // A painted local progress view can show the shell before the host document is ready.
  assert.equal(shown, true);
  maximized = false;
  window.emit("ready-to-show");
  assert.equal(shown, true);
  assert.equal(maximized, false, "loading the host does not restore window state a second time");
  maximized = true;
  window.emit("resize");
  window.emit("close");
  assert.deepEqual(readWindowState(file), { ...saved, maximized: true });
  minimized = true;
  window.emit("close");
  assert.deepEqual(readWindowState(file), { ...saved, maximized: true });
  minimized = false;
  fullscreen = true;
  window.emit("close");
  const state = readWindowState(file)!;
  assert.deepEqual(state, { ...saved, maximized: true, fullscreen: true });
  window.emit("closed");
  const restored = initialWindowState(state, [primary], primary);
  assert.equal(restored.fullscreen, true);
  assert.equal(restored.maximized, true);
});
