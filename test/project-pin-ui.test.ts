import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { ProjectPinController, sortProjectBots } from "../web/src/lib/project-pin.ts";

test("sortProjectBots puts pinned projects first while preserving recency inside both groups", () => {
  const projects = [
    { id: "a", lastActivityAtMs: 100 }, // missing pinned => false
    { id: "b", lastActivityAtMs: 300, pinned: false },
    { id: "c", lastActivityAtMs: 50, pinned: true },
    { id: "d", lastActivityAtMs: 200, pinned: true },
    { id: "e", lastActivityAtMs: 250 },
  ];
  assert.deepEqual(
    sortProjectBots(projects).map((p) => p.id),
    ["d", "c", "b", "e", "a"],
  );

  // Local visit bumps recency within the unpinned group without jumping ahead of pinned projects
  const visits = new Map([["a", 500]]);
  assert.deepEqual(
    sortProjectBots(projects, visits).map((p) => p.id),
    ["d", "c", "a", "b", "e"],
  );
});

test("ProjectPinController protects against stale refresh races and rolls back failed writes", () => {
  const controller = new ProjectPinController();
  const staleEpoch = controller.onRefreshStarted();
  const seq = controller.beginWrite("alpha", true, false);

  // Stale refresh arriving while POST is in flight must keep optimistic pin
  const duringFlight = controller.applyCatalog(staleEpoch, [
    { id: "alpha", lastActivityAtMs: 100, pinned: false },
    { id: "beta", lastActivityAtMs: 200, pinned: false },
  ]);
  assert.deepEqual(
    duringFlight.map((p) => [p.id, p.pinned]),
    [
      ["alpha", true],
      ["beta", false],
    ],
  );

  // Commit POST, then deliver stale refresh from staleEpoch: must stay pinned
  assert.equal(controller.commitWrite("alpha", seq, true), true);
  const afterCommitStale = controller.applyCatalog(staleEpoch, [
    { id: "alpha", lastActivityAtMs: 100, pinned: false },
    { id: "beta", lastActivityAtMs: 200, pinned: false },
  ]);
  assert.deepEqual(
    afterCommitStale.map((p) => [p.id, p.pinned]),
    [
      ["alpha", true],
      ["beta", false],
    ],
  );

  // Fresh refresh started after commit settles cleanly
  const freshEpoch = controller.onRefreshStarted();
  const settled = controller.applyCatalog(freshEpoch, [
    { id: "alpha", lastActivityAtMs: 100, pinned: true },
    { id: "beta", lastActivityAtMs: 200, pinned: false },
  ]);
  assert.deepEqual(
    settled.map((p) => [p.id, p.pinned]),
    [
      ["alpha", true],
      ["beta", false],
    ],
  );

  // Superseded rapid toggle ignores older rollback
  const first = controller.beginWrite("alpha", false, true);
  const second = controller.beginWrite("alpha", true, false);
  assert.equal(controller.rollbackWrite("alpha", first).rolledBack, false);
  assert.deepEqual(controller.rollbackWrite("alpha", second), {
    rolledBack: true,
    serverPinned: true,
  });
});

test("web act-as setProjectPinned enforces chat:write scope, handles refresh race, and rolls back on error", async (t) => {
  let scopes: string[] = ["read", "chat:write"];
  const posts: Array<{ path: string; body: unknown }> = [];
  const pendingActAs: Array<(value: unknown) => void> = [];
  let nextPostHandler: (body: unknown) => Promise<unknown> = async () => ({
    ok: true,
    pinned: true,
  });

  const globals = globalThis as Record<string, unknown>;
  globals.__totPinUi = {
    getJson: async (path: string) => {
      assert.equal(path, "/api/act-as");
      return await new Promise((res) => {
        pendingActAs.push(res);
      });
    },
    post: async (path: string, body: unknown) => {
      posts.push({ path, body });
      return await nextPostHandler(body);
    },
    currentMachine: () => ({ id: "m1", scopes }),
    machineEpoch: () => 1,
    subscribeMachines: () => () => {},
  };

  const module = (source: string) =>
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "@/lib/api")
        return next(
          module("export const { getJson, post } = globalThis.__totPinUi;"),
          context,
        );
      if (specifier === "./machines")
        return next(
          module(
            "export const { currentMachine, machineEpoch, subscribeMachines } = globalThis.__totPinUi;",
          ),
          context,
        );
      if (specifier === "./persona-presentation")
        return next(
          module("export const personaStatus = () => ({ state: 'ready', label: 'Ready' });"),
          context,
        );
      if (specifier === "./persona-routing")
        return next(
          module(
            "export const addressesTot=()=>false;export const customizeRequest=()=>null;export const personaInvocation=()=>({type:'none'});export const actAsReply=()=>null;",
          ),
          context,
        );
      if (specifier === "./persona-setup")
        return next(module("export const actAsNote = () => '';"), context);
      if (specifier.startsWith("@/"))
        return next(pathToFileURL(resolve("web/src", `${specifier.slice(2)}.ts`)).href, context);
      if (specifier.startsWith("./") && context.parentURL?.includes("/web/src/lib/")) {
        const target = specifier.endsWith(".ts") ? specifier : `${specifier}.ts`;
        return next(new URL(target, context.parentURL).href, context);
      }
      return next(specifier, context);
    },
  });
  t.after(() => {
    hook.deregister();
    Reflect.deleteProperty(globals, "__totPinUi");
  });

  const actAs = await import(`../web/src/lib/act-as.ts?test=${Date.now()}`);

  // Initial load with two projects (alpha older, beta newer)
  const initialRefresh = actAs.refreshPersonas();
  pendingActAs.shift()!({
    personas: [],
    projectBots: [
      { id: "alpha", name: "Alpha", projectBot: true, lastActivityAtMs: 100 },
      { id: "beta", name: "Beta", projectBot: true, lastActivityAtMs: 200 },
    ],
  });
  await initialRefresh;

  // Start a stale refresh BEFORE pinning
  const staleRefresh = actAs.refreshPersonas();
  const finishStale = pendingActAs.shift()!;

  // Pin alpha
  const receipt = await actAs.setProjectPinned({ id: "alpha" }, true);
  assert.deepEqual(receipt, { ok: true, pinned: true });
  assert.deepEqual(posts[0], {
    path: "/api/projects/pin",
    body: { id: "alpha", pinned: true },
  });

  // Resolve the stale refresh with pinned:false -> must NOT clobber alpha's pin
  finishStale({
    personas: [],
    projectBots: [
      { id: "alpha", name: "Alpha", projectBot: true, lastActivityAtMs: 100, pinned: false },
      { id: "beta", name: "Beta", projectBot: true, lastActivityAtMs: 200, pinned: false },
    ],
  });
  // Wait a microtask and resolve the follow-up refresh triggered after commit
  await new Promise((r) => setImmediate(r));
  pendingActAs.shift()!({
    personas: [],
    projectBots: [
      { id: "alpha", name: "Alpha", projectBot: true, lastActivityAtMs: 100, pinned: true },
      { id: "beta", name: "Beta", projectBot: true, lastActivityAtMs: 200, pinned: false },
    ],
  });
  await staleRefresh;

  // Network error on unpin rolls back and rejects
  nextPostHandler = async () => {
    throw new Error("Host unavailable");
  };
  await assert.rejects(() => actAs.setProjectPinned({ id: "alpha" }, false), /Host unavailable/);

  // Read-only scope blocks writes without posting
  scopes = ["read"];
  assert.equal(actAs.canPinProjects(), false);
  const countBefore = posts.length;
  await assert.rejects(() => actAs.setProjectPinned({ id: "alpha" }, false), /Read-only/);
  assert.equal(posts.length, countBefore);
});

test("ChannelNavigation wires secondary click, keyboard menu, iPhone touch long-press, quiet pin icon, and retry UI", () => {
  const source = readFileSync(
    resolve("web/src/components/chat/channel-navigation.tsx"),
    "utf8",
  );
  assert.match(source, /onContextMenu=\{/);
  assert.match(source, /event\.key === "ContextMenu"/);
  assert.match(source, /event\.shiftKey && event\.key === "F10"/);
  assert.match(source, /onTouchStart=\{/);
  assert.match(source, /suppressClickRef\.current === bot\.id/);
  assert.match(source, /data-slot="project-pin-icon"/);
  assert.match(source, /data-slot="project-context-menu"/);
  assert.match(source, /data-slot="pin-error-banner"/);
  assert.match(source, /data-slot="retry-pin"/);
});
