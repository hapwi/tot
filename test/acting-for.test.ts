import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { ActAs } from "../src/act-as.ts";
import { actingFor, bindActingFor } from "../src/acting-for.ts";
import { NativeMcp } from "../src/chat/native-mcp.ts";
import { PersonaCollaboration } from "../src/chat/persona-collaboration.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import type { ChatProjection } from "../src/chat/contracts.ts";
import { nativeProjection, nativeRun, nativeThread } from "./fixtures/native-projection.ts";

function tempStore(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-acting-for-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { store, directory };
}

test("each accepted helper slot names exactly one request and a stop ends it", (t) => {
  const { store } = tempStore(t);
  const run = { environmentId: "host", threadId: "worker", runId: "run-2" };
  bindActingFor(store, {
    originId: "follow-up",
    route: "worker",
    dispatch: "native-mcp:b",
    ...run,
  });
  assert.equal(actingFor(store, run)?.originId, "follow-up");
  // Another run, message or environment never borrows that request.
  assert.equal(actingFor(store, { ...run, runId: "run-1" }), null);
  assert.equal(actingFor(store, { environmentId: "host", threadId: "worker" }), null);
  assert.equal(actingFor(store, { ...run, environmentId: "other" }), null);
  // Records from earlier releases remain readable for their exact slot.
  store.set("worker-request-origin:worker:run-1", "original");
  assert.equal(actingFor(store, { ...run, runId: "run-1" })?.originId, "original");
  store.set("persona-request-origin:persona:message", "persona-request");
  assert.equal(
    actingFor(store, { environmentId: "host", threadId: "persona", messageId: "message" })
      ?.originId,
    "persona-request",
  );
  store.set("stop:follow-up", { requestedAt: "2026-11-20" } as never);
  assert.equal(actingFor(store, run)?.stopped, true, "a stop is reported, never silently dropped");
});

test("helpers share the requesting device's signed-in browser while each thread owns its tabs", async (t) => {
  const values = new Map<string, unknown>();
  const store = {
    all: () => [{ id: "original" }, { id: "follow-up" }],
    get: (key: string, fallback?: unknown) => values.get(key) ?? fallback ?? null,
    set: (key: string, value: unknown) => values.set(key, value),
  } as unknown as Store;
  const projection = nativeProjection();
  const thread = projection.thread.id;
  const worker = (workId: string, receipt: string) => {
    store.set(
      `workers:${workId}` as never,
      [
        {
          threadId: thread,
          projectId: projection.thread.projectId,
          environmentId: "tot-host",
          routingReceipt: receipt,
        },
      ] as never,
    );
    store.set(
      receipt as never,
      {
        phase: "accepted",
        environmentId: "tot-host",
        source: { workId },
        native: { commandId: receipt },
        accepted: { threadId: thread },
      } as never,
    );
  };
  // The original request came from the Mac; a scoped follow-up to the same worker came from Linux.
  worker("original", "native-mcp:original");
  worker("follow-up", "native-mcp:follow-up");
  store.set("work-client:original", { browserClientId: "mac-browser", nativePreview: true });
  store.set("work-client:follow-up", { browserClientId: "linux-browser", nativePreview: true });
  const chat = {
    store,
    engine: { workArea: { clientFor: () => null } },
    rpc: {
      runtime: () => ({ environmentId: "tot-host" }),
      request: async () => projection,
    },
  } as unknown as T3ChatCoordinator;
  const native = new NativeMcp(chat);
  t.mock.method(
    native,
    "tools",
    async () => [{ name: "preview_status" }, { name: "preview_open" }] as never,
  );
  const calls: { client: string; thread: string }[] = [];
  native.browsers = {
    call: async (client: string, owner: string) => {
      calls.push({ client, thread: owner });
      return { content: [] };
    },
  } as never;
  const status = (projectionValue: ChatProjection, runId?: string) =>
    native.projectBrowserCall(
      {},
      projectionValue,
      "tot_browser_status",
      {},
      () => {},
      async () => {},
      runId,
    );
  // Thread history alone is ambiguous between two computers, so it fails closed.
  await assert.rejects(status(projection), /no unambiguous accepted browser computer/);
  // The follow-up's accepted run uses the follow-up's computer.
  bindActingFor(store, {
    originId: "follow-up",
    route: "worker",
    environmentId: "tot-host",
    threadId: thread,
    runId: "run-2",
    dispatch: "native-mcp:follow-up",
    taskId: "original",
    projectId: projection.thread.projectId!,
  });
  await status(projection, "run-2");
  assert.deepEqual(calls.at(-1), { client: "linux-browser", thread });
  const projectChild = nativeProjection({
    thread: nativeThread("project-child", {
      projectId: projection.thread.projectId,
      lineage: { parentThreadId: thread, relationshipToParent: "subagent", rootThreadId: thread },
    }),
    runs: [nativeRun("child-run", "project-child", "running", { delegatedTaskId: "child-task" })],
  });
  const delegation = {
    id: "child-task",
    threadId: thread,
    childThreadId: "project-child",
    origin: "app_owned",
    runId: "run-2",
  } as ChatProjection["subagents"][number];
  projection.subagents.push({ ...delegation, threadId: "other-parent" });
  await assert.rejects(status(projectChild, "child-run"), /no unambiguous accepted browser computer/);
  projection.subagents.push(delegation);
  await status(projectChild, "child-run");
  assert.deepEqual(calls.at(-1), { client: "linux-browser", thread: "project-child" });
  // A private child acting for the original Mac request reaches the same Mac browser profile
  // under its own thread, so its tabs stay separate from the worker's.
  bindActingFor(store, {
    originId: "original",
    route: "child",
    environmentId: "tot-host",
    threadId: "child",
    dispatch: "chat-child-receipt:task",
  });
  const childRoute = await (
    native as unknown as {
      receiptRoute(id: string, parentId: string | null, assertCurrent: () => void): Promise<unknown>;
    }
  ).receiptRoute("child", null, () => {});
  assert.deepEqual(childRoute, { binding: "device", clientId: "mac-browser" });
  bindActingFor(store, {
    originId: "original",
    route: "worker",
    environmentId: "tot-host",
    threadId: "worker-two",
    runId: "run-3",
    dispatch: "native-mcp:original",
  });
  store.set(
    "workers:original" as never,
    [
      ...(store.get<object[]>("workers:original", []) ?? []),
      {
        threadId: "worker-two",
        projectId: projection.thread.projectId,
        environmentId: "tot-host",
        routingReceipt: "native-mcp:original",
      },
    ] as never,
  );
  const second = nativeProjection({
    thread: nativeThread("worker-two", { projectId: projection.thread.projectId }),
    runs: [nativeRun("run-3", "worker-two", "running")],
  });
  await status(second, "run-3");
  assert.deepEqual(calls.at(-1), { client: "mac-browser", thread: "worker-two" });
  // Stopping the follow-up never falls back to another request's computer.
  store.set("stop:follow-up", { requestedAt: "2026-11-20" } as never);
  await assert.rejects(status(projection, "run-2"), /accepted request stopped/);
  await assert.rejects(status(projectChild, "child-run"), /accepted request stopped/);
  assert.equal(calls.length, 3);
});

test("a persona acts for its accepted request without a browser binding and stops with it", async (t) => {
  const { store, directory } = tempStore(t);
  const actAs = new ActAs(directory, store);
  for (const id of ["lead", "calendar"])
    actAs.save({ id, name: id, description: `${id} job`, instructions: `${id} instructions` });
  actAs.bindThread("lead", "persona");
  const projection = nativeProjection({
    thread: nativeThread("persona", {
      projectId: "scratch",
      creationSource: "server",
      activeProviderThreadId: "provider",
    }),
    runs: [
      nativeRun("run", "persona", "running", {
        userMessageId: "request",
        providerThreadId: "provider",
        providerInstanceId: "fixture",
        modelSelection: { instanceId: "fixture", model: "fixture-model" },
      }),
    ],
    providerThreads: [
      { id: "provider", providerInstanceId: "fixture", providerSessionId: "provider-session" },
    ] as ChatProjection["providerThreads"],
  });
  bindActingFor(store, {
    originId: "tot-request",
    route: "persona",
    environmentId: "native",
    threadId: "persona",
    messageId: "request",
    dispatch: "act-as-pending:lead",
  });
  const chat = {
    store,
    actAs,
    requireSession: () => ({ id: "session", epoch: "epoch", environmentId: "native" }),
    rpc: { request: async () => projection },
    nativeMcp: {
      childScope: async () => projection,
      catalog: async () => [{ name: "delegate_task" }],
      client: () => ({
        rpc: async () => ({
          content: [],
          structuredContent: {
            taskId: "task",
            childThreadId: "helper",
            status: "completed",
            summary: "ok",
          },
        }),
      }),
    },
  };
  const collaboration = new PersonaCollaboration(chat as never);
  const claims = {
    environmentId: "native",
    threadId: "persona",
    providerInstanceId: "fixture",
    runtimeProviderSessionId: "provider-session",
  };
  await collaboration.call(
    claims,
    { action: "consult", id: "calendar", task: "Check this." },
    projection,
    () => {},
  );
  assert.equal(store.get<any[]>("persona-consultations:persona")?.[0]?.sourceWorkId, "tot-request");
  store.set("stop:tot-request", { requestedAt: "2026-11-20" } as never);
  await assert.rejects(
    collaboration.call(
      claims,
      { action: "consult", id: "calendar", task: "Again." },
      projection,
      () => {},
    ),
  );
});
