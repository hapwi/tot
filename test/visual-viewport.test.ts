import test from "node:test";
import assert from "node:assert/strict";
import { visualViewportBounds } from "../web/src/lib/visual-viewport.ts";

test("keyboard pan does not subtract space already excluded from the visual height", () => {
  assert.deepEqual(visualViewportBounds(844, 844, 34), { top: 0, height: 844, keyboard: false });
  assert.deepEqual(visualViewportBounds(844, 500, 34), { top: 34, height: 500, keyboard: true });
  assert.deepEqual(visualViewportBounds(844, 500, 344), { top: 344, height: 500, keyboard: true });
  assert.deepEqual(visualViewportBounds(844, 844, 0), { top: 0, height: 844, keyboard: false });
});

test("mobile browser chrome and desktop retain their actual visual bounds", () => {
  assert.deepEqual(visualViewportBounds(844, 760, 0), { top: 0, height: 760, keyboard: false });
  assert.deepEqual(visualViewportBounds(844, 500, 0), { top: 0, height: 500, keyboard: true });
  assert.deepEqual(visualViewportBounds(900, 900, 0), { top: 0, height: 900, keyboard: false });
});

test("stale Safari pan cannot push the composer past the layout viewport", () => {
  for (const [height, pan] of [
    [500, 688],
    [620, 344],
    [844, 344],
    [500, -34],
  ]) {
    const bounds = visualViewportBounds(844, height, pan);
    assert.ok(bounds.top >= 0);
    assert.ok(bounds.top + bounds.height <= 844);
    assert.equal(bounds.height, height, "keyboard height must not be subtracted twice");
  }
});

test("repeated keyboard opening, panning and dismissal returns to the same frame", () => {
  for (let focus = 0; focus < 3; focus++) {
    assert.deepEqual(visualViewportBounds(844, 500, 0), { top: 0, height: 500, keyboard: true });
    assert.deepEqual(visualViewportBounds(844, 500, 344), {
      top: 344,
      height: 500,
      keyboard: true,
    });
    assert.deepEqual(visualViewportBounds(844, 844, 344), { top: 0, height: 844, keyboard: false });
    assert.deepEqual(visualViewportBounds(844, 844, 0), { top: 0, height: 844, keyboard: false });
  }
});
