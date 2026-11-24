import test from "node:test";
import assert from "node:assert/strict";
import {
  initialWorkbench,
  surfaces,
  workbenchReducer,
  loadWorkbench,
  saveWorkbench,
} from "../web/src/lib/workbench.ts";
import type { WorkbenchState } from "../web/src/lib/workbench.ts";
import type { Agent } from "../web/src/lib/api.ts";

test("closing the last tab leaves an open work area in its current layout", () => {
  const tab = surfaces.browser("only");
  const opened = workbenchReducer(initialWorkbench, { type: "open", surface: tab });
  const expanded = workbenchReducer(opened, { type: "maximize", value: true });
  const empty = workbenchReducer(expanded, { type: "close", id: tab.id });
  assert.equal(empty.open, true);
  assert.equal(empty.maximized, true);
  assert.equal(empty.activeId, null);
  assert.deepEqual(empty.surfaces, []);
  const hidden = workbenchReducer(empty, { type: "hide" });
  assert.deepEqual(workbenchReducer(hidden, { type: "show" }), empty);
});

test("moving a browser tab keeps the selected tab and its recent order", () => {
  const tabs = ["first", "second", "third"].map((id) => surfaces.browser(id));
  const state = {
    ...initialWorkbench,
    surfaces: tabs,
    activeId: tabs[1]!.id,
    recent: [tabs[1]!.id],
  };
  const moved = workbenchReducer(state, {
    type: "move",
    id: tabs[0]!.id,
    target: tabs[2]!.id,
    after: true,
  });
  assert.deepEqual(moved.surfaces, [tabs[1], tabs[2], tabs[0]]);
  assert.equal(moved.activeId, state.activeId);
  assert.equal(moved.recent, state.recent);
  assert.equal(
    workbenchReducer(moved, {
      type: "move",
      id: tabs[0]!.id,
      target: "browser:closed-tab",
      after: false,
    }),
    moved,
  );
});

test("agent tabs reuse canonical environment/thread identity across entry points and runs", () => {
  const agent = { threadId: "same-thread", title: "Worker", runId: "first" } as Agent;
  const legacy = surfaces.agent(agent);
  let state: WorkbenchState = {
    ...initialWorkbench,
    surfaces: [legacy],
    recent: [legacy.id],
    activeId: legacy.id,
    open: true,
  };
  const open = (next: Agent) =>
    (state = workbenchReducer(state, {
      type: "open",
      surface: surfaces.agent(next),
      primaryEnvironmentId: "primary",
    }));
  open({ ...agent, environmentId: "primary", runId: "second" });
  open(agent);
  assert.equal(state.surfaces.length, 1);
  assert.equal(state.activeId, "agent:primary:same-thread");
  open({ ...agent, threadId: "different-thread", environmentId: "primary" });
  open({ ...agent, environmentId: "other-host" });
  assert.equal(state.surfaces.length, 3, "different agents/environments remain separate");
  state = workbenchReducer(state, { type: "open", surface: surfaces.browser("first", true) });
  state = workbenchReducer(state, { type: "open", surface: surfaces.browser("second", true) });
  assert.equal(state.surfaces.filter((surface) => surface.kind === "browser").length, 2);
});

test("app startup ignores saved open surfaces and retains only work-area width", (t) => {
  let saved = JSON.stringify({
    width: 850,
    open: true,
    activeId: "browser:dead",
    surfaces: [surfaces.browser("dead"), surfaces.project("project")],
    maximized: true,
  });
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => saved,
      setItem: (_key: string, value: string) => {
        saved = value;
      },
    },
  });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  assert.deepEqual(loadWorkbench("work-area"), { ...initialWorkbench, width: 850 });
  saveWorkbench("work-area", {
    ...initialWorkbench,
    width: 950,
    open: true,
    activeId: "launcher",
    surfaces: [surfaces.launcher()],
  });
  assert.deepEqual(JSON.parse(saved), { width: 950 });
  assert.deepEqual(loadWorkbench("work-area"), { ...initialWorkbench, width: 950 });
});
