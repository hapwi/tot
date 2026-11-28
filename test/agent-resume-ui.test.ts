import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { resumeProjectAgent } from "../web/src/lib/agent-resume.ts";
import type { Agent } from "../web/src/lib/api.ts";

const paused = {
  environmentId: "owned",
  threadId: "thread",
  runId: "cut",
  status: "interrupted",
  resumable: true,
} as Agent;

test("Play acknowledges the accepted run while inventory refresh is still stalled", async () => {
  let accepted = false,
    refreshed = false;
  const receipt = await resumeProjectAgent(paused, {
    send: async (input) => {
      assert.equal(input.runId, "cut");
      return { threadId: "thread", runId: "new", status: "starting" };
    },
    accepted: (_agent, value) => {
      accepted = value.runId === "new";
    },
    refresh: () => {
      refreshed = true;
      return new Promise(() => {});
    },
  });
  assert.equal(accepted, true);
  assert.equal(refreshed, true);
  assert.equal(receipt.status, "starting");
});

test("a rejected resume never publishes fake running activity", async () => {
  let published = false;
  await assert.rejects(
    resumeProjectAgent(paused, {
      send: async () => {
        throw Error("This thread moved on");
      },
      accepted: () => {
        published = true;
      },
      refresh: async () => {},
    }),
    /moved on/,
  );
  assert.equal(published, false);
});

test("the store retains its accepted run across a stale inventory response and accepts fresh status", async (t) => {
  let finishRead: (data: unknown) => void = () => {};
  const fixture = {
    getJson: () =>
      new Promise((resolve) => {
        finishRead = resolve;
      }),
    post: async () => ({ threadId: "thread", runId: "new", status: "starting" }),
  };
  Reflect.set(globalThis, "__totResumeUi", fixture);
  const module = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "@/lib/api")
        return next(
          module(
            "export const {getJson,post}=globalThis.__totResumeUi;export const isConnected=()=>true;export class ApiError extends Error{}",
          ),
          context,
        );
      if (specifier === "@/hooks/use-outgoing-messages")
        return next(
          module(
            "export class Outbox {entries=[];pending(){return []};prune(){}};export const outgoingEcho=()=>null",
          ),
          context,
        );
      if (specifier === "@/lib/machines")
        return next(
          module(
            "export const currentMachine=()=>null;export const canUseNativeClient=()=>false;export const subscribeChanges=()=>()=>{};export const machineStorageKey=k=>k",
          ),
          context,
        );
      if (specifier === "@/lib/native-bootstrap")
        return next(module("export const openNativeConversation=async()=>null"), context);
      if (specifier === "@/lib/act-as")
        return next(module("export const refreshPersonas=()=>{}"), context);
      if (specifier.startsWith("@/"))
        return next(pathToFileURL(resolve("web/src", `${specifier.slice(2)}.ts`)).href, context);
      return next(specifier, context);
    },
  });
  t.after(() => {
    hook.deregister();
    Reflect.deleteProperty(globalThis, "__totResumeUi");
  });
  const { TotStore } = await import("../web/src/state/tot-store.ts");
  const store = new TotStore();
  t.mock.method(store, "refresh", async () => {});
  const stale = store.loadAgents();
  const finishStale = finishRead;
  await store.resumeAgent(paused);
  assert.equal(store.getState().agents?.agents[0].runId, "new");
  assert.equal(store.getState().agents?.paused.length, 0);
  finishStale({ agents: [], paused: [paused], errors: [] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.getState().agents?.agents[0].runId, "new");
  finishRead({
    agents: [{ ...paused, runId: "new", status: "running", resumable: false }],
    paused: [],
    errors: [],
  });
  await stale;
  assert.equal(store.getState().agents?.agents[0].status, "running");
  assert.equal(store.getState().agents?.paused.length, 0);
});
