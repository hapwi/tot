import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";

test("a controlled update seals its exact pause after graceful shutdown and reuses it after reconstruction", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-pause-boundary-"));
  let store = new Store(directory),
    nativeState = "active",
    stops = 0,
    reads = 0,
    unreadTurns = 0,
    interrupted = false;
  const session = {
    id: "main",
    threadId: "thread",
    epoch: "epoch",
    environmentId: "owned",
    activeRunId: "run",
    state: "running",
  };
  store.set("coordinator-backend", "tot-t3");
  store.set("connection", { owner: "tot", environmentId: "owned" } as never);
  store.set("chat-current-session", "main");
  store.set("chat-session:main", session as never);
  const projection = {
    thread: { id: "thread", projectId: "project" },
    runs: [
      {
        id: "run",
        threadId: "thread",
        status: "running",
        providerThreadId: "native",
        providerInstanceId: "codex",
        activeAttemptId: "attempt",
      },
    ],
    providerThreads: [
      {
        id: "native",
        status: "active",
        ownerNodeId: null,
        providerInstanceId: "codex",
        driver: "codex",
        providerSessionId: "provider",
        nativeThreadRef: { nativeId: "exact", strength: "strong", driver: "codex" },
      },
    ],
    providerSessions: [
      { id: "provider", status: "ready", providerInstanceId: "codex", driver: "codex" },
    ],
    providerTurns: [{ runAttemptId: "attempt", providerThreadId: "native", status: "running" }],
    runtimeRequests: [] as object[],
  };
  const activeRun = projection.runs[0];
  let completeAfterFirstRead = false;
  let timedOut = 0;
  class Client {
    authorized() { return true; }
    async provisionAuthorization() {}
    async config() {
      if (timedOut > 0) {
        timedOut--;
        throw new DOMException("Recovering", "TimeoutError");
      }
      return {
        environment: { environmentId: "owned", capabilities: { threadRestartContinuation: true } },
        settings: { continueThreadsAfterServerUpdate: true },
      };
    }
    async shellSnapshot() {
      return { threads: [{ id: "thread", activeRunId: "run" }], archivedThreads: [] };
    }
    async request(method: string, input: { threadId: string }) {
      assert.equal(method, "orchestration.getThreadProjection");
      assert.equal(input.threadId, "thread");
      reads++;
      if (unreadTurns > 0) {
        unreadTurns--;
        return { ...projection, providerTurns: [] };
      }
      if (completeAfterFirstRead) {
        completeAfterFirstRead = false;
        const finishing = structuredClone(projection);
        projection.runs[0].status = "completed";
        return finishing;
      }
      return projection;
    }
    close() {}
  }
  const services = {
    serviceStatus: async (unit: string) =>
      unit === "tot-local.service" ? "inactive" : nativeState,
    serviceStop: async () => {
      stops++;
      nativeState = "failed";
    },
    serviceStoppedAfterInterrupt: async () => interrupted,
  };
  Reflect.set(globalThis, "__totControlledUpdate", { Client, services });
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.endsWith("/src/chat/runtime.ts")) {
        if (specifier.endsWith("/host-service.ts"))
          return next(
            "data:text/javascript,export const {serviceStatus,serviceStop,serviceStoppedAfterInterrupt}=globalThis.__totControlledUpdate.services; export const serviceFile=()=>''; export const serviceStart=()=>{}; export const serviceReload=()=>{}; export const launchAgent=()=>''; export const supervisorDirectory=()=>null; export const supervisorSpecText=()=>'';",
            context,
          );
        if (specifier === "./t3-client.ts")
          return next(
            "data:text/javascript,export const T3ChatClient=globalThis.__totControlledUpdate.Client",
            context,
          );
      }
      return next(specifier, context);
    },
  });
  t.after(() => {
    hook.deregister();
    Reflect.deleteProperty(globalThis, "__totControlledUpdate");
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { TotChatRuntime, observeProviderSessionUpdateWait } = await import("../src/chat/runtime.ts");
  timedOut = 3;
  assert.match((await observeProviderSessionUpdateWait(store, "owned"))!.message, /recovering/);
  assert.equal(timedOut, 0);
  assert.equal(stops, 0);
  const saved = { environmentId: "owned", sourceCommit: "source" } as Record<
    string,
    string
  > as never;
  let runtime = new TotChatRuntime(store, directory, "unused");
  store.set("provider-input:input", { sessionId: "main", phase: "uncertain" } as never);
  await assert.rejects(runtime.updateBoundary(saved, { pauseActive: true }), /confirm delivery/);
  store.set("provider-input:input", null);
  projection.runtimeRequests.push({
    status: "pending",
    kind: "approval",
    responseCapability: { type: "response" },
  });
  await assert.rejects(runtime.updateBoundary(saved, { pauseActive: true }), /provider decision/);
  assert.equal(stops, 0);
  projection.runtimeRequests = [];
  await assert.rejects(
    runtime.updateBoundary(saved, { pauseActive: true }),
    /did not confirm its update pause/,
  );
  interrupted = true;
  unreadTurns = 1;
  const receipt = (await runtime.updateBoundary(saved, { pauseActive: true })) as {
    phase?: string;
    runs?: unknown;
  };
  assert.equal(receipt.phase, "paused");
  assert.equal(stops, 2);
  assert.deepEqual(receipt.runs, [{ threadId: "thread", runId: "run" }]);
  assert.equal(unreadTurns, 0);
  const before = reads;
  store.close();
  store = new Store(directory);
  runtime = new TotChatRuntime(store, directory, "unused");
  assert.deepEqual(await runtime.updateBoundary(saved), receipt);
  assert.equal(
    reads,
    before,
    "a stopped backend must not be queried or restarted to validate its sealed pause",
  );
  assert.equal(stops, 2);
  await assert.rejects(
    runtime.updateBoundary({
      ...(saved as Record<string, string>),
      environmentId: "foreign",
    } as never),
    /exact Tot Chat source/,
  );

  store.set("chat-update-pause", null);
  store.set("chat-session:main", { ...session, state: "unverified", activeRunId: null, activeInputId: "routine" } as never);
  const routine = {
    id: "routine", workId: "routine-work", sessionId: "main", kind: "tool-result", phase: "uncertain",
    routineScope: { timeZone: "UTC", scheduledFor: "2026-12-03T00:00:00Z" },
    commandId: "routine-command", messageId: "routine",
    command: { type: "message.dispatch", threadId: "thread", commandId: "routine-command",
      messageId: "routine", dispatchMode: { type: "queue_after_active" } },
  };
  nativeState = "active";
  projection.runs.length = 0;
  store.set("provider-input:routine", { ...routine, messageId: "wrong-message" } as never);
  await assert.rejects(runtime.updateBoundary(saved, { pauseActive: true }), /confirm delivery/);
  store.set("provider-input:routine", routine as never);
  projection.runtimeRequests.push({ status: "pending", kind: "approval", responseCapability: { type: "response" } });
  await assert.rejects(runtime.updateBoundary(saved, { pauseActive: true }), /pending provider decision/);
  projection.runtimeRequests = [];
  const scheduledReceipt = await runtime.updateBoundary(saved, { pauseActive: true });
  assert.ok(scheduledReceipt && "phase" in scheduledReceipt);
  assert.equal(scheduledReceipt.phase, "paused");
  assert.equal(stops, 3);
  const retainedRoutine = { ...routine, recovery: "observe-only" };
  assert.deepEqual(store.get("provider-input:routine"), retainedRoutine);

  // Even after a later user turn completes and returns the session to idle with activeInputId=null,
  // an orphaned uncertain background receipt with no run must not block future host updates.
  store.set("chat-update-pause", null);
  store.set("chat-session:main", { ...session, state: "idle", activeRunId: null, activeInputId: null } as never);
  nativeState = "active";
  const idleOrphanReceipt = await runtime.updateBoundary(saved, { pauseActive: true });
  assert.ok(idleOrphanReceipt && "phase" in idleOrphanReceipt);
  assert.equal(idleOrphanReceipt.phase, "paused");
  assert.equal(stops, 4);
  assert.deepEqual(store.get("provider-input:routine"), retainedRoutine);

  store.set("chat-update-pause", null);
  nativeState = "active";
  projection.runs = [activeRun];
  projection.providerTurns[0].status = "completed";
  await assert.rejects(runtime.updateBoundary(saved, { pauseActive: true }), /resumable provider session/);
  assert.equal(stops, 4, "do not shut down while a completed provider turn is still being finalized");
  assert.equal(store.get("chat-update-pause"), null);
  completeAfterFirstRead = true;
  const finishedReceipt = await runtime.updateBoundary(saved, { pauseActive: true });
  assert.ok(finishedReceipt && "runs" in finishedReceipt);
  assert.deepEqual(finishedReceipt.runs, [], "do not continue a run that completed before shutdown");
  assert.equal(stops, 5);
});
