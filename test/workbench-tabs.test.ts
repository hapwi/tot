import test from "node:test";
import assert from "node:assert/strict";
import { initialWorkbench, surfaces, workbenchReducer } from "../web/src/lib/workbench.ts";
import type { WorkbenchState } from "../web/src/lib/workbench.ts";
import type { Agent } from "../web/src/lib/api.ts";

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
