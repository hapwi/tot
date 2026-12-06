import test from "node:test";
import assert from "node:assert/strict";
import { macWindowButtonPosition, windowChrome } from "../desktop/window-chrome.ts";

test("only the macOS window drops its title bar", () => {
  assert.deepEqual(windowChrome("darwin"), {
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 24, y: 28 },
  });
  assert.deepEqual(windowChrome("linux"), {});
  assert.deepEqual(windowChrome("win32"), {});
  assert.deepEqual(macWindowButtonPosition(1.25), { x: 30, y: 37 });
});
