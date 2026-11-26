import test from "node:test";
import assert from "node:assert/strict";
import {
  WIDTH,
  initialWorkbench,
  workbenchMaxWidth,
  workbenchMinWidth,
  workbenchReducer,
} from "../web/src/lib/workbench.ts";

test("the work area can grow past half of a wide row", () => {
  assert.equal(workbenchMaxWidth(1896), 1327);
  assert.ok(workbenchMaxWidth(1896) > 1896 / 2);
  assert.equal(workbenchMaxWidth(2560), 1792);
});

test("the work area always leaves the conversation a usable width", () => {
  for (const row of [1024, 1100, 1200, 1440, 1896, 2560]) {
    assert.ok(row - workbenchMaxWidth(row) >= 360, `row ${row}`);
  }
  assert.equal(workbenchMaxWidth(1024), 664);
});

test("a cramped row never sets the cap below the work area minimum", () => {
  assert.equal(workbenchMaxWidth(600), WIDTH.min);
  assert.equal(workbenchMinWidth(600), WIDTH.min);
});

test("the work area stops at the same width as the conversation", () => {
  for (const row of [768, 1024, 1200, 1440, 1896, 2560])
    assert.equal(workbenchMinWidth(row), row - workbenchMaxWidth(row), `row ${row}`);
  assert.equal(workbenchMinWidth(1896), 569);
});

test("a wide saved width survives for larger rows", () => {
  const state = workbenchReducer(initialWorkbench, { type: "width", value: 1327 });
  assert.equal(state.width, 1327);
  assert.equal(workbenchReducer(state, { type: "width", value: 100 }).width, WIDTH.min);
});
