import test from "node:test";
import assert from "node:assert/strict";
import { visualViewportBounds } from "../web/src/lib/visual-viewport.ts";

test("keyboard pan does not subtract space already excluded from the visual height", () => {
  assert.deepEqual(visualViewportBounds(844, 844, 34), { top: 34, height: 844, keyboard: false });
  assert.deepEqual(visualViewportBounds(844, 500, 34), { top: 34, height: 500, keyboard: true });
  assert.deepEqual(visualViewportBounds(844, 500, 344), { top: 344, height: 500, keyboard: true });
  assert.deepEqual(visualViewportBounds(844, 844, 0), { top: 0, height: 844, keyboard: false });
});

test("mobile browser chrome and desktop retain their actual visual bounds", () => {
  assert.deepEqual(visualViewportBounds(844, 760, 0), { top: 0, height: 760, keyboard: false });
  assert.deepEqual(visualViewportBounds(844, 500, 0), { top: 0, height: 500, keyboard: true });
  assert.deepEqual(visualViewportBounds(900, 900, 0), { top: 0, height: 900, keyboard: false });
});

test("standalone focus keeps the absolute shell at the visual page origin through document pan", () => {
  assert.deepEqual(visualViewportBounds(844, 500, 34, 200), { top: 234, height: 500, keyboard: true });
  assert.deepEqual(visualViewportBounds(844, 500, 0, 344), { top: 344, height: 500, keyboard: true });
  assert.deepEqual(visualViewportBounds(844, 500, 344, 0), { top: 344, height: 500, keyboard: true });
  assert.deepEqual(visualViewportBounds(844, 844, 0, 0), { top: 0, height: 844, keyboard: false });
});
