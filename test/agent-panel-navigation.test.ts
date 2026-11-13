import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { surfaces, workbenchReducer, initialWorkbench } from "../web/src/lib/workbench.ts";
import type { Agent } from "../web/src/lib/api.ts";

test("known agent selection opens independently of a slow resolver, retains exact identity and keeps the newest selection", async (t) => {
  let finish!: (value: unknown) => void;
  const requests: string[] = [];
  const fixture = {
    getJson: (path: string) => {
      requests.push(path);
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  };
  Reflect.set(globalThis, "__totAgentPanelFixture", fixture);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.endsWith("/web/src/lib/work-area-client.ts")) {
        if (specifier === "./api")
          return next(
            "data:text/javascript,export const getJson=globalThis.__totAgentPanelFixture.getJson;export const post=async()=>{}",
            context,
          );
        if (specifier === "./machines")
          return next(
            "data:text/javascript,export const machineEpoch=()=>0;export const apiFetch=async()=>{}",
            context,
          );
      }
      return next(specifier, context);
    },
  });
  t.after(() => {
    hook.deregister();
    Reflect.deleteProperty(globalThis, "__totAgentPanelFixture");
  });
  const { resolveLocalThread, createThreadNavigation } =
    await import("../web/src/lib/work-area-client.ts");
  const a = { threadId: "same-thread", environmentId: "A", runId: "run-A", title: "A" } as Agent;
  const b = { ...a, environmentId: "B", runId: "run-B", title: "B" };
  let oldSettled = false;
  const oldPath = resolveLocalThread(a.threadId, a.environmentId!).then((value) => {
    oldSettled = true;
    return value;
  });
  await Promise.resolve();
  assert.equal(
    oldSettled,
    false,
    "the original resolver path waits for the network before navigation",
  );
  const selected = await resolveLocalThread(a.threadId, a.environmentId!, a);
  assert.equal(selected.kind, "worker");
  if (selected.kind !== "worker") throw new Error("Wrong target");
  assert.equal(selected.agent, a);
  assert.equal(requests.length, 1, "the selected row adds no pre-navigation detail request");
  finish({ kind: "worker", threadId: a.threadId, agent: a });
  await oldPath;
  let state = initialWorkbench;
  const navigate = createThreadNavigation(
    (target) => {
      if (target.kind !== "worker") throw new Error("Wrong target");
      state = workbenchReducer(state, { type: "open", surface: surfaces.agent(target.agent) });
    },
    (error) => {
      throw error;
    },
  );
  navigate("old-thread", "A");
  navigate(a.threadId, a.environmentId!, a);
  assert.equal(state.activeId, surfaces.agent(a).id, "the known panel opens synchronously");
  navigate(b.threadId, b.environmentId, b);
  assert.equal(state.activeId, surfaces.agent(b).id);
  const chosen = state.surfaces.at(-1);
  assert.equal(chosen?.kind === "agent" && chosen.agent.runId, "run-B");
  finish({ kind: "worker", threadId: a.threadId, agent: a });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(
    state.activeId,
    surfaces.agent(b).id,
    "detail completion never changes the selected panel",
  );
  const mismatched = resolveLocalThread(a.threadId, "other", a);
  assert.match(requests.at(-1)!, /environmentId=other/);
  finish({ kind: "worker", threadId: "same-thread", agent: { ...a, environmentId: "other" } });
  await mismatched;
  const count = requests.length;
  const fromTask = createThreadNavigation(
    (target) => {
      state = workbenchReducer(state, {
        type: "open",
        surface: surfaces.agent((target as any).agent),
      });
    },
    (error) => {
      throw error;
    },
    (threadId, environmentId) =>
      threadId === a.threadId && (environmentId === undefined || environmentId === a.environmentId)
        ? a
        : undefined,
  );
  fromTask(a.threadId);
  assert.equal(requests.length, count, "already-loaded task metadata opens without an HTTP lookup");
  assert.equal(state.activeId, surfaces.agent(a).id);
});
