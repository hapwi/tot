import test from "node:test";
import assert from "node:assert/strict";
import {
  surfaces,
  visibleWorkbench,
  workAreaEntryVisible,
  type WorkbenchState,
} from "../web/src/lib/workbench.ts";

test("mobile hides Browser and Routines while desktop keeps Browser and project tools", () => {
  for (const mobile of [false, true]) {
    assert.equal(workAreaEntryVisible("routines", mobile), false);
    assert.equal(workAreaEntryVisible("project", mobile), true);
    assert.equal(workAreaEntryVisible("file", mobile), true);
    assert.equal(workAreaEntryVisible("browser", mobile), !mobile);
  }
});

test("responsive work-area filtering preserves saved browser tabs and project selections", () => {
  const browser = surfaces.browser("retained-tab");
  const project = surfaces.project("project", "changes");
  const state: WorkbenchState = {
    open: true,
    activeId: browser.id,
    surfaces: [surfaces.routines(), project, browser],
    recent: [browser.id, project.id],
    maximized: false,
    width: 500,
  };
  const mobile = visibleWorkbench(state, true);
  assert.deepEqual(mobile.surfaces, [project]);
  assert.equal(mobile.activeId, project.id);
  assert.equal(mobile.open, true);
  const desktop = visibleWorkbench(state, false);
  assert.deepEqual(desktop.surfaces, [project, browser]);
  assert.equal(desktop.activeId, browser.id);
  assert.equal(
    state.surfaces.length,
    3,
    "UI filtering never closes native tabs or rewrites saved data",
  );
  const onlyHidden = visibleWorkbench({ ...state, surfaces: [browser, surfaces.routines()] }, true);
  assert.equal(onlyHidden.open, false);
  assert.equal(onlyHidden.activeId, null);
});

test("a narrow Tot desktop window keeps its browser", (t) => {
  const scope = globalThis as unknown as { window?: { totDesktop?: unknown } };
  const previous = scope.window;
  scope.window = { totDesktop: {} };
  t.after(() => {
    scope.window = previous;
  });
  assert.equal(workAreaEntryVisible("browser", true), true);
  const browser = surfaces.browser("retained-tab");
  const state: WorkbenchState = {
    open: true,
    activeId: browser.id,
    surfaces: [browser],
    recent: [browser.id],
    maximized: false,
    width: 500,
  };
  assert.deepEqual(visibleWorkbench(state, true).surfaces, [browser]);
});
