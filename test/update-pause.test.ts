import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { updatePauseRuns } from "../src/chat/update-pause.ts";
import { hostUpdatePolicy } from "../src/host-update-policy.ts";
import { adoptRestartedRun } from "../src/chat/restart-ownership.ts";
import { HostUpdateBusyError } from "../src/shared/host-update.ts";
import { readHostUpdateDecision, recordHostUpdateDecision } from "../src/chat/update-decision.ts";
import type { ChatProjection, ChatRun } from "../src/chat/contracts.ts";
import type { ChatMethods } from "../src/shared/chat-contracts.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-update-pause-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const projection = {
    thread: {
      id: "thread",
      projectId: "project",
      archivedAt: null,
      deletedAt: null,
      settledOverride: null,
    },
    runs: [
      {
        id: "cut",
        threadId: "thread",
        userMessageId: "original",
        providerThreadId: "native",
        providerInstanceId: "codex",
        activeAttemptId: "attempt",
        status: "running",
        ordinal: 1,
      },
    ],
    providerThreads: [
      {
        id: "native",
        ownerNodeId: null,
        providerSessionId: "session",
        providerInstanceId: "codex",
        driver: "codex",
        status: "active",
        nativeThreadRef: { nativeId: "provider", strength: "strong", driver: "codex" },
      },
    ],
    providerSessions: [
      { id: "session", status: "ready", providerInstanceId: "codex", driver: "codex" },
    ],
    providerTurns: [{ providerThreadId: "native", runAttemptId: "attempt", status: "running" }],
    runtimeRequests: [],
    subagents: [],
  } as unknown as ChatProjection;
  const config = {
    environment: { environmentId: "owned", capabilities: { threadRestartContinuation: true } },
    settings: { continueThreadsAfterServerUpdate: true },
  } as unknown as ChatMethods["server.getConfig"]["output"];
  const work = {
    id: "request",
    project_id: "project",
    coordinator_id: "tot",
    request: "Original request",
    prompt: "",
    status: "running",
    run_id: "cut",
    created_at: "2026-11-01",
    updated_at: "2026-11-01",
  };
  store.put("work", work);
  store.set("workers:request", [
    {
      environmentId: "owned",
      threadId: "thread",
      runId: "cut",
      projectId: "project",
      status: "running",
    },
  ]);
  return { directory, store, projection, config };
}

test("controlled updates retain exact native runs and preserve disabled continuation, decisions and holds", (t) => {
  const f = fixture(t);
  assert.deepEqual(updatePauseRuns(f.store, [f.projection], f.config), [
    { threadId: "thread", runId: "cut" },
  ]);
  f.config.settings.continueThreadsAfterServerUpdate = false;
  assert.throws(() => updatePauseRuns(f.store, [f.projection], f.config), /disabled/);
  f.config.settings.continueThreadsAfterServerUpdate = true;
  f.config.settings.projectSettingsOverrides = {
    project: { continueThreadsAfterServerUpdate: false },
  } as never;
  assert.throws(() => updatePauseRuns(f.store, [f.projection], f.config), /disabled/);
  assert.deepEqual(hostUpdatePolicy(f.config), {
    available: true,
    enabled: true,
    pausedProjects: 1,
  });
  assert.equal(
    (
      f.config.settings.projectSettingsOverrides as Record<
        string,
        { continueThreadsAfterServerUpdate?: boolean }
      >
    ).project?.continueThreadsAfterServerUpdate,
    false,
  );
  f.config.settings.projectSettingsOverrides = {};
  f.projection.thread.settledOverride = "settled";
  assert.throws(() => updatePauseRuns(f.store, [f.projection], f.config), /thread to reach its hold/);
  const run = f.projection.runs[0];
  run.status = "interrupted";
  f.config.environment.capabilities.threadRestartContinuation = false;
  assert.deepEqual(updatePauseRuns(f.store, [f.projection], f.config), []);
  f.config.environment.capabilities.threadRestartContinuation = true;
  assert.equal(f.projection.thread.settledOverride, "settled");
  run.status = "running";
  f.projection.thread.settledOverride = null;
  f.store.set("stop:request", { completed: false } as never);
  assert.throws(() => updatePauseRuns(f.store, [f.projection], f.config), /held work/);
  const oldRun = { ...run, id: "old-explicit-stop", status: "cancelled" } as typeof run;
  f.projection.runs = [...f.projection.runs, oldRun];
  f.store.set("workers:request", f.store.get("workers:request", []).map(worker => ({
    ...worker, runId: oldRun.id,
  })));
  assert.deepEqual(updatePauseRuns(f.store, [f.projection], f.config), [{ threadId: "thread", runId: "cut" }]);
  assert.equal(f.store.get("stop:request")?.completed, false);
  run.restartContinuationOfRunId = oldRun.id;
  assert.throws(() => updatePauseRuns(f.store, [f.projection], f.config), /held work/);
  delete run.restartContinuationOfRunId;
  f.store.set("stop:request", null);
  f.projection.runtimeRequests.push({
    status: "pending",
    kind: "approval",
    responseCapability: { type: "response" },
  } as never);
  assert.throws(() => updatePauseRuns(f.store, [f.projection], f.config), /pending provider decision/);
  assert.equal(f.projection.runtimeRequests[0].status, "pending");
  f.projection.runtimeRequests = [{
    status: "pending",
    kind: "user_input",
    responseCapability: { type: "message" },
  } as never];
  assert.deepEqual(updatePauseRuns(f.store, [f.projection], f.config), [
    { threadId: "thread", runId: "cut" },
  ]);
  f.projection.providerThreads[0].nativeThreadRef = null;
  assert.throws(() => updatePauseRuns(f.store, [f.projection], f.config), /resumable/);
  run.status = "preparing";
  assert.throws(() => updatePauseRuns(f.store, [f.projection], f.config), /resumable/);
});

test("a cross-project update reveals only the exact pending decision to an authorized reviewer", async (t) => {
  const { directory, store, projection: main, config } = fixture(t);
  main.runtimeRequests = [{
    id: "older-message",
    kind: "user_input",
    status: "pending",
    responseCapability: { type: "message" },
  } as never];
  const bbp = structuredClone(main);
  main.providerTurns = [];
  Object.assign(bbp.thread, { id: "bbp-worker", projectId: "bbp", title: "Check the roster" });
  bbp.runtimeRequests = [{
    id: "bbp-live-question",
    kind: "user_input",
    status: "pending",
    responseCapability: { type: "live" },
    questions: ["private payload is not part of the update receipt"],
  } as never];
  let blocker: HostUpdateBusyError | undefined;
  assert.throws(() => updatePauseRuns(store, [main, bbp], config), (error) => {
    if (!(error instanceof HostUpdateBusyError)) return false;
    blocker = error;
    return true;
  });
  const decision = blocker?.decision;
  assert.ok(decision);
  assert.equal(decision.threadId, "bbp-worker");
  await recordHostUpdateDecision(directory, "attempt", decision);
  let reads = 0;
  const input = {
    dataDir: directory,
    attemptId: "attempt",
    canReview: true,
    environmentId: "owned",
    project: (id: string) => id === "bbp" ? { id: "bbp-bot", name: "BBP" } : undefined,
    projection: async (id: string) => {
      assert.equal(id, "bbp-worker");
      reads++;
      return bbp;
    },
  };
  assert.equal(await readHostUpdateDecision({ ...input, canReview: false }), null);
  assert.equal(await readHostUpdateDecision({ ...input, attemptId: "new-attempt" }), null);
  assert.equal(await readHostUpdateDecision({ ...input, environmentId: "another-host" }), null);
  assert.equal(await readHostUpdateDecision({ ...input, project: () => undefined }), null);
  assert.equal(reads, 0);
  assert.deepEqual(await readHostUpdateDecision(input), {
    environmentId: "owned",
    projectId: "bbp",
    projectTitle: "BBP",
    botId: "bbp-bot",
    threadId: "bbp-worker",
    threadTitle: "Check the roster",
    requestId: "bbp-live-question",
    kind: "user_input",
  });
  assert.equal(bbp.runtimeRequests[0].status, "pending");
  assert.throws(() => updatePauseRuns(store, [main, bbp], config), HostUpdateBusyError);
  bbp.runtimeRequests[0].status = "resolved";
  assert.equal(await readHostUpdateDecision(input), null);
});

test("native restart edges rebind one original request and worker once without dispatching or completing it", (t) => {
  const f = fixture(t),
    session = {
      id: "main",
      epoch: "epoch",
      backend: "tot-t3",
      environmentId: "owned",
      threadId: "thread",
      activeRunId: "cut",
      state: "running",
    } as never;
  f.store.set("work-source:request", {
    backend: "tot-t3",
    sessionId: "main",
    epoch: "epoch",
    environmentId: "owned",
    threadId: "thread",
    runId: "cut",
    messageId: "original",
  });
  f.store.set("provider-input:request", {
    id: "request",
    workId: "request",
    sessionId: "main",
    runId: "cut",
    messageId: "original",
    kind: "user",
    delivery: "start",
    phase: "accepted",
    createdAt: "2026-11-01",
  });
  f.store.set("chat-retained-request:request", {
    workId: "request",
    sessionId: "main",
    epoch: "epoch",
    threadId: "thread",
    runId: "cut",
    status: "pending",
  } as never);
  const run = {
    ...f.projection.runs[0],
    id: "continued",
    ordinal: 2,
    restartContinuationOfRunId: "cut",
    userMessageId: "message:restart-continuation:cut",
  };
  adoptRestartedRun(f.store, "owned", run, session);
  adoptRestartedRun(f.store, "owned", run, session);
  assert.equal(f.store.all("work").length, 1);
  assert.equal(f.store.all("work")[0].request, "Original request");
  assert.equal(f.store.all("work")[0].run_id, "continued");
  assert.equal(f.store.get("workers:request", [])[0].continuations?.length, 1);
  assert.equal(f.store.get("provider-input:request")?.restartSources?.[0].messageId, "original");
  assert.equal(f.store.get("chat-retained-request:request")?.status, "pending");
  assert.equal(f.store.get("chat-retained-request:request")?.runId, "continued");
  assert.equal(f.store.all("work")[0].result, null);
});

test("a saved background send with a lost acknowledgement follows its exact native continuation", (t) => {
  const { store, projection } = fixture(t);
  const session = {
    id: "main", epoch: "epoch", environmentId: "owned", threadId: "thread",
    backend: "tot-t3", state: "unverified", activeInputId: "notification",
  } as Parameters<typeof adoptRestartedRun>[3];
  const [work] = store.all("work");
  store.put("work", { ...work, run_id: null, status: "recovering" });
  store.set("work-source:request", {
    backend: "tot-t3", sessionId: "main", epoch: "epoch", environmentId: "owned", threadId: "thread",
  });
  store.set("chat-run:main:cut", { id: "cut", userMessageId: "original", status: "cancelled" });
  store.set("chat-message-work:main:original", "request");
  store.set("chat-message-input:main:original", "notification");
  store.set("provider-input:notification", {
    id: "notification", workId: "request", sessionId: "main", kind: "tool-result",
    phase: "uncertain", recovery: "observe-only", messageId: "original", createdAt: "2026-11-01",
  });
  const resumed = {
    ...projection.runs[0], id: "continued", restartContinuationOfRunId: "cut",
    userMessageId: "message:restart-continuation:cut",
  };
  adoptRestartedRun(store, "owned", resumed, session);
  assert.equal(store.all("work", "id=?", "request")[0].run_id, "continued");
  assert.equal(store.get("provider-input:notification")?.phase, "accepted");
  assert.equal(store.get("chat-message-input:main:message:restart-continuation:cut"), "notification");
});

test("unrelated runs, foreign environments and user stops never replace a paused owner", (t) => {
  const f = fixture(t),
    run = {
      ...f.projection.runs[0],
      id: "new",
      userMessageId: "message:restart-continuation:cut",
      restartContinuationOfRunId: "cut",
    } as ChatRun;
  adoptRestartedRun(f.store, "foreign", run);
  assert.equal(f.store.get("workers:request", [])[0].runId, "cut");
  adoptRestartedRun(f.store, "owned", { ...run, restartContinuationOfRunId: null });
  assert.equal(f.store.get("workers:request", [])[0].runId, "cut");
  f.store.set("stopped-run:cut", true);
  adoptRestartedRun(f.store, "owned", run);
  assert.equal(f.store.get("workers:request", [])[0].runId, "cut");
});

test("an interrupted installer leaves a durable, exact-target execution hold until commit or rollback", async (t) => {
  fixture(t);
  const { retainUpdateHold, releaseUpdateHold, updateHoldFile } =
    await import("../src/chat/update-hold.ts");
  const { existsSync } = await import("node:fs");
  const baseDir = join(tmpdir(), `tot-update-hold-${process.pid}`),
    target = { sourceCommit: "a".repeat(40), version: "0.5.1" };
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));
  await retainUpdateHold(baseDir, target);
  await retainUpdateHold(baseDir, target);
  assert.equal(existsSync(updateHoldFile(baseDir)), true);
  await assert.rejects(
    releaseUpdateHold(baseDir, { ...target, version: "0.5.2" }),
    /Another host update/,
  );
  assert.equal(existsSync(updateHoldFile(baseDir)), true);
  await releaseUpdateHold(baseDir, target);
  assert.equal(existsSync(updateHoldFile(baseDir)), false);
});
